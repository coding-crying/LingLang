// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type { AudioFrame } from '@livekit/rtc-node';
import { QwenLanguageMismatch } from '../stt/qwen3-asr-client.js';

export type IndependentSttSegmentOptions = {
  speechRmsFloor?: number;
  endSilenceMs?: number;
  preRollMs?: number;
  postRollMs?: number;
  minSpeechMs?: number;
  minDurationSec?: number;
  maxDurationSec?: number;
};

export type IndependentSttCanonicalTurn = {
  text: string;
  itemId: string;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  latencySec: null;
  audio: { audioId: string; durationSec: number; rms?: number; peak?: number };
  reason: string;
  source: 'qwen3-asr-openrouter';
  context?: unknown;
};

export type IndependentSttRejection = {
  itemId?: string;
  audioId?: string;
  startedAt?: number;
  endedAt?: number;
  durationSec?: number;
  stage: 'segment' | 'audio' | 'stt' | 'queue' | 'shutdown';
  reason:
    | 'too-short'
    | 'register-failed'
    | 'audio-uri-missing'
    | 'queue-full'
    | 'duplicate-audio'
    | 'queue-expired'
    | 'scope-retired'
    | 'empty-transcript'
    | 'language-mismatch'
    | 'timeout'
    | 'error'
    | 'closed';
  detail?: string;

};

type AudioRegistration = {
  audioId: string;
  durationSec: number;
  audioUri?: string;
};

type FrameEntry = { frame: AudioFrame; t: number; rms: number; peak: number };
type Segment = {
  context: unknown;
  languageCode: string;
  frames: AudioFrame[];
  startedAt: number;
  endedAt: number;
  durationSec: number;
  rms: number;
  peak: number;
  reason: string;
};
type QueueItem = Segment & Required<AudioRegistration> & { queuedAt: number };

export class RealtimeIndependentStt {
  private readonly speechRmsFloor: number;
  private readonly endSilenceMs: number;
  private readonly preRollMs: number;
  private readonly postRollMs: number;
  private readonly minSpeechMs: number;
  private readonly minDurationSec: number;
  private readonly maxDurationSec: number;
  private readonly maxQueued: number;
  private readonly maxQueueAgeMs: number;
  private readonly maxEvidenceAgeMs: number;
  private readonly getAudioUri?: (audioId: string) => string | null | undefined;
  private readonly queue: QueueItem[] = [];
  private readonly preRoll: FrameEntry[] = [];
  private preRollContext: unknown;
  private active: FrameEntry[] = [];
  private activeStartedAt = 0;
  private activeContext: unknown;
  private activeLanguageCode?: string;
  private lastFrameAt = 0;
  private lastSpeechAt = 0;
  private speechMs = 0;
  private processing = false;
  private closed = false;
  private stopped = false;
  private closePromise?: Promise<void>;
  private requestController?: AbortController;
  private currentItem?: QueueItem;
  private stopWorker!: () => void;
  private readonly stoppedPromise = new Promise<void>((resolve) => { this.stopWorker = resolve; });
  private noFrameTimer: NodeJS.Timeout | null = null;
  private drainWaiters: Array<() => void> = [];
  private seenAudioIds = new Set<string>();
  private sttTimeoutMs: number;

  constructor(
    private readonly opts: {
      languageCode: string;
      getLanguageCode?: () => string;
      captureContext?: (phase: 'pre-roll' | 'speech') => unknown;
      isContextCurrent?: (context: unknown) => boolean;
      // Shutdown classification only; ownership may survive session liveness.
      isContextOwned?: (context: unknown) => boolean;
      registerAudio: (frames: AudioFrame[]) => AudioRegistration | null;
      transcribe: (audioUri: string, languageCode: string, signal: AbortSignal) => Promise<string | null>;
      onTranscript: (turn: IndependentSttCanonicalTurn) => void | Promise<void>;
      onReject?: (rejection: IndependentSttRejection, context?: unknown) => void | Promise<void>;
      trace?: (event: string, detail?: string) => void;
      getAudioUri?: (audioId: string) => string | null | undefined;
      maxQueued?: number;
      sttTimeoutMs?: number;
      maxQueueAgeMs?: number;
      maxEvidenceAgeMs?: number;
      segment?: IndependentSttSegmentOptions;
    },
  ) {
    const segment = opts.segment ?? {};
    this.speechRmsFloor = segment.speechRmsFloor ?? 0.02;
    this.endSilenceMs = segment.endSilenceMs ?? 650;
    this.preRollMs = segment.preRollMs ?? 220;
    this.postRollMs = segment.postRollMs ?? 220;
    this.minSpeechMs = segment.minSpeechMs ?? 180;
    this.minDurationSec = segment.minDurationSec ?? 0.3;
    this.maxDurationSec = segment.maxDurationSec ?? 25;
    // One request at a time, two waiting turns, no retries. Prefer fresh evidence
    // to replaying a long historical backlog after provider trouble.
    this.maxQueued = Math.max(1, Math.floor(opts.maxQueued ?? 2));
    this.sttTimeoutMs = opts.sttTimeoutMs ?? 8_000;
    this.maxQueueAgeMs = opts.maxQueueAgeMs ?? 5_000;
    this.maxEvidenceAgeMs = opts.maxEvidenceAgeMs ?? 10_000;
    this.getAudioUri = opts.getAudioUri;
  }

  get pendingCount(): number {
    if (this.stopped) return 0;
    return this.queue.length + (this.processing ? 1 : 0);
  }

  setSttTimeoutMsForTest(ms: number): void {
    this.sttTimeoutMs = ms;
  }

  pushFrame(frame: AudioFrame, t = Date.now()): void {
    if (this.closed) return;
    // A language/owner boundary cannot share pre-roll or a partial segment.
    if (this.activeContext !== undefined && !this.isContextCurrent(this.activeContext)) {
      this.cancelNoFrameFlush();
      this.active = [];
      this.preRoll.length = 0;
      this.speechMs = 0;
      this.activeStartedAt = 0;
      this.lastSpeechAt = 0;
      this.activeContext = undefined;
      this.activeLanguageCode = undefined;
    }
    // Quiet frames need ownership even before the first speech segment exists.
    // This snapshot only fences pre-roll; evidence is still captured at speech.
    if (this.preRoll.length > 0 && !this.isContextCurrent(this.preRollContext)) {
      this.preRoll.length = 0;
    }
    if (this.preRoll.length === 0) this.preRollContext = this.opts.captureContext?.('pre-roll');
    if (this.currentItem && !this.isContextCurrent(this.currentItem.context)) {
      this.requestController?.abort(new DOMException('STT scope retired', 'AbortError'));
    }
    const stats = frameStats(frame);
    const entry = { frame, t, rms: stats.rms, peak: stats.peak };
    this.lastFrameAt = t;
    this.preRoll.push(entry);
    const preCutoff = t - this.preRollMs;
    while (this.preRoll.length > 0 && (this.preRoll[0]?.t ?? t) < preCutoff) this.preRoll.shift();

    const speaking = entry.rms >= this.speechRmsFloor;
    if (speaking && this.active.length === 0) {
      this.activeContext = this.opts.captureContext?.('speech');
      this.activeLanguageCode = this.opts.getLanguageCode?.() ?? this.opts.languageCode;
      this.active = this.preRoll.slice();
      this.activeStartedAt = this.active[0]?.t ?? t;
      this.lastSpeechAt = t;
      this.speechMs = frameDurationMs(frame);
      this.scheduleNoFrameFlush();
      return;
    }

    if (this.active.length === 0) return;
    this.active.push(entry);
    if (speaking) {
      this.speechMs += frameDurationMs(frame);
      this.lastSpeechAt = t;
    }

    if ((t - this.activeStartedAt) / 1000 >= this.maxDurationSec) {
      this.finishActive('max-duration', t);
    } else if (this.lastSpeechAt > 0 && t - this.lastSpeechAt >= this.endSilenceMs) {
      this.finishActive('silence', Math.min(t, this.lastSpeechAt + this.postRollMs));
    } else {
      this.scheduleNoFrameFlush();
    }
  }

  async drain(): Promise<void> {
    this.finishStalledActive(Date.now());
    this.finishReadySilence();
    if (this.pendingCount === 0) return;
    await new Promise<void>((resolve) => this.drainWaiters.push(resolve));
  }

  close(reason = 'closed', options: { drainMs?: number } = {}): Promise<void> {
    return this.closePromise ??= this.finishClose(reason, options.drainMs ?? 5000);
  }

  private async finishClose(reason: string, drainMs: number): Promise<void> {
    this.closed = true;
    this.cancelNoFrameFlush();
    if (this.active.length > 0) this.finishActive(reason, this.lastFrameAt || Date.now());
    let timer: NodeJS.Timeout | undefined;
    try {
      if (drainMs > 0 && this.pendingCount > 0) {
        await Promise.race([
          this.drain(),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, drainMs); }),
        ]);
      }
    } finally {
      if (timer) clearTimeout(timer);
      const skipped = this.queue.splice(0);
      if (this.currentItem) skipped.unshift(this.currentItem);
      for (const item of skipped) {
        void this.rejectItem(item, 'shutdown', this.isContextOwned(item.context) ? 'closed' : 'scope-retired', reason);
      }
      this.stopped = true;
      this.requestController?.abort(new DOMException('STT closed', 'AbortError'));
      this.stopWorker();
      this.preRoll.length = 0;
      this.preRollContext = undefined;
      this.activeContext = undefined;
      this.notifyDrainIfIdle();
    }
  }

  flushActive(reason = 'manual-flush'): boolean {
    if (this.closed || this.active.length === 0) return false;
    this.finishActive(reason, this.lastFrameAt || Date.now());
    return true;
  }

  private finishReadySilence(): void {
    if (this.active.length === 0 || this.lastSpeechAt === 0) return;
    if (this.lastFrameAt - this.lastSpeechAt >= this.endSilenceMs) {
      this.finishActive('silence', Math.min(this.lastFrameAt, this.lastSpeechAt + this.postRollMs));
    }
  }

  private finishStalledActive(now: number): void {
    if (this.active.length === 0 || this.lastFrameAt === 0) return;
    if (now - this.lastFrameAt >= this.endSilenceMs) this.finishActive('frame-timeout', this.lastFrameAt);
  }

  private finishActive(reason: string, endedAt: number): void {
    this.cancelNoFrameFlush();
    const context = this.activeContext;
    const languageCode = this.activeLanguageCode ?? this.opts.languageCode;
    const frames = this.active.filter((entry) => entry.t <= endedAt);
    const startedAt = this.activeStartedAt || frames[0]?.t || endedAt;
    this.active = [];
    this.activeStartedAt = 0;
    this.lastSpeechAt = 0;
    const durationSec = frames.reduce((sum, entry) => sum + frameDurationMs(entry.frame), 0) / 1000;
    const stats = aggregateStats(frames);
    if (!this.isContextCurrent(context)) {
      this.speechMs = 0;
      const closingOwned = this.closed && this.isContextOwned(context);
      void this.reject({
        stage: closingOwned ? 'shutdown' : 'segment',
        reason: closingOwned ? 'closed' : 'scope-retired',
        startedAt, endedAt, durationSec,
        detail: closingOwned ? reason : undefined,
      }, context);
      return;
    }
    if (this.speechMs < this.minSpeechMs || durationSec < this.minDurationSec) {
      void this.reject({
        stage: 'segment',
        reason: 'too-short',
        startedAt,
        endedAt,
        durationSec,
        detail: `speechMs=${Math.round(this.speechMs)} durationSec=${durationSec.toFixed(2)}`,
      }, context);
      this.speechMs = 0;
      return;
    }
    this.speechMs = 0;
    this.enqueue({
      context, languageCode,
      frames: frames.map((entry) => entry.frame),
      startedAt,
      endedAt,
      durationSec,
      rms: stats.rms,
      peak: stats.peak,
      reason,
    });
  }

  private scheduleNoFrameFlush(): void {
    this.cancelNoFrameFlush();
    if (this.active.length === 0 || this.closed) return;
    this.noFrameTimer = setTimeout(() => {
      this.noFrameTimer = null;
      if (this.closed) return;
      this.finishStalledActive(Date.now());
    }, this.endSilenceMs + 20);
    this.noFrameTimer.unref();
  }

  private cancelNoFrameFlush(): void {
    if (!this.noFrameTimer) return;
    clearTimeout(this.noFrameTimer);
    this.noFrameTimer = null;
  }

  private enqueue(segment: Segment): void {
    if (this.stopped) return;
    // Expire before overflow so the newest turn is not blocked by obsolete work.
    while (this.queue[0] && (!this.isContextCurrent(this.queue[0].context)
      || Date.now() - this.queue[0].queuedAt >= this.maxQueueAgeMs)) {
      const stale = this.queue.shift()!;
      void this.rejectItem(stale, 'queue', this.isContextCurrent(stale.context) ? 'queue-expired' : 'scope-retired');
    }
    const registration = this.opts.registerAudio(segment.frames);
    if (!registration?.audioId) {
      void this.reject({
        stage: 'audio',
        reason: 'register-failed',
        startedAt: segment.startedAt,
        endedAt: segment.endedAt,
        durationSec: segment.durationSec,
      }, segment.context);
      return;
    }
    if (this.seenAudioIds.has(registration.audioId)) {
      void this.reject({
        stage: 'queue',
        reason: 'duplicate-audio',
        audioId: registration.audioId,
        startedAt: segment.startedAt,
        endedAt: segment.endedAt,
        durationSec: segment.durationSec,
      }, segment.context);
      return;
    }
    const audioUri = registration.audioUri ?? this.getAudioUri?.(registration.audioId);
    if (!audioUri) {
      void this.reject({
        stage: 'audio',
        reason: 'audio-uri-missing',
        audioId: registration.audioId,
        startedAt: segment.startedAt,
        endedAt: segment.endedAt,
        durationSec: registration.durationSec || segment.durationSec,
      }, segment.context);
      return;
    }
    if (this.queue.length >= this.maxQueued) {
      void this.rejectItem(this.queue.shift()!, 'queue', 'queue-full', 'superseded by newer audio');
    }
    this.seenAudioIds.add(registration.audioId);
    if (this.seenAudioIds.size > 256) this.seenAudioIds.delete(this.seenAudioIds.values().next().value!);
    this.queue.push({
      ...segment,
      audioId: registration.audioId,
      durationSec: registration.durationSec || segment.durationSec,
      audioUri,
      queuedAt: Date.now(),
    });
    this.opts.trace?.(
      'rt.independent_stt.queued',
      `audio=${registration.audioId} dur=${(registration.durationSec || segment.durationSec).toFixed(2)}s queue=${this.queue.length}`,
    );
    void this.process();
  }

  private async process(): Promise<void> {
    if (this.processing || this.stopped) return;
    this.processing = true;
    try {
      for (;;) {
        if (this.stopped) return;
        const item = this.queue.shift();
        if (!item) return;
        if (!this.isContextCurrent(item.context)) {
          await this.rejectItem(item, 'queue', 'scope-retired');
          continue;
        }
        const itemId = `qwen-${item.audioId}`;
        const t0 = Date.now();
        const age = t0 - item.queuedAt;
        if (age >= this.maxQueueAgeMs || age >= this.maxEvidenceAgeMs) {
          await this.rejectItem(item, 'queue', 'queue-expired', `age=${age}ms`);
          continue;
        }
        this.currentItem = item;
        const controller = new AbortController();
        this.requestController = controller;
        const remainingMs = this.maxEvidenceAgeMs - age;
        const evidenceDeadline = remainingMs <= this.sttTimeoutMs;
        const deadlineMs = Math.min(this.sttTimeoutMs, remainingMs);
        const timer = setTimeout(() => controller.abort(new DOMException(
          `${deadlineMs}ms`, evidenceDeadline ? 'EvidenceExpiredError' : 'TimeoutError',
        )), deadlineMs);
        const request = Promise.resolve().then(() => {
          controller.signal.throwIfAborted();
          if (!this.isContextCurrent(item.context)) throw new DOMException('STT scope retired', 'AbortError');
          return this.opts.transcribe(item.audioUri, item.languageCode, controller.signal);
        });
        let text: string | null = null;
        try {
          text = await withAbort(request, controller.signal);
        } catch (error) {
          if (this.stopped) return;
          const failure = controller.signal.aborted ? controller.signal.reason : error;
          const name = failure instanceof Error ? failure.name : '';
          const reason = !this.isContextCurrent(item.context) ? 'scope-retired'
            : name === 'TimeoutError' ? 'timeout'
            : name === 'EvidenceExpiredError' || Date.now() - item.queuedAt >= this.maxEvidenceAgeMs ? 'queue-expired'
            : failure instanceof QwenLanguageMismatch ? 'language-mismatch' : 'error';

          // The decision is terminal even if an aborted request ignores cancellation.
          // Keep processing locked in finally, but don't reject this item again on close.
          this.currentItem = undefined;
          await this.rejectItem(item, 'stt', reason);
          continue;
        } finally {
          clearTimeout(timer);
          // Never overlap underlying calls, even if an adapter ignores abort.
          // Such an adapter stalls evidence until it settles or the session closes.
          if (controller.signal.aborted) await Promise.race([request.catch(() => {}), this.stoppedPromise]);
          this.requestController = undefined;
          this.currentItem = undefined;
        }
        if (this.stopped) return;
        if (!this.isContextCurrent(item.context)) {
          await this.rejectItem(item, 'stt', 'scope-retired');
          continue;
        }
        if (Date.now() - item.queuedAt >= this.maxEvidenceAgeMs) {
          await this.rejectItem(item, 'stt', 'queue-expired');
          continue;
        }
        const trimmed = text?.trim() ?? '';
        if (!trimmed) {
          await this.reject({
            stage: 'stt',
            reason: 'empty-transcript',
            itemId,
            audioId: item.audioId,
            startedAt: item.startedAt,
            endedAt: item.endedAt,
            durationSec: item.durationSec,
            detail: `${Date.now() - t0}ms`,
          }, item.context);
          continue;
        }
        this.opts.trace?.(
          'rt.independent_stt.final',
          `audio=${item.audioId} ms=${Date.now() - t0}`,
        );
        try {
          await this.opts.onTranscript({
            context: item.context,
            text: trimmed,
            itemId,
            startedAt: item.startedAt,
            endedAt: item.endedAt,
            durationSec: Number(item.durationSec.toFixed(2)),
            latencySec: null,
            audio: {
              audioId: item.audioId,
              durationSec: item.durationSec,
              rms: item.rms,
              peak: item.peak,
            },
            reason: item.reason,
            source: 'qwen3-asr-openrouter',
          });
        } catch {
          if (!this.stopped) this.opts.trace?.('rt.independent_stt.callback_error', 'transcript');
        }
      }
    } finally {
      this.processing = false;
      this.notifyDrainIfIdle();
    }
  }

  private isContextCurrent(context: unknown): boolean {
    return this.opts.isContextCurrent?.(context) ?? true;
  }

  private isContextOwned(context: unknown): boolean {
    return this.opts.isContextOwned?.(context) ?? this.isContextCurrent(context);
  }

  private async reject(rejection: IndependentSttRejection, context: unknown): Promise<void> {
    if (this.stopped) return;
    this.opts.trace?.(
      'rt.independent_stt.rejected',
      `${rejection.stage}:${rejection.reason}`,
    );
    try {
      await this.opts.onReject?.(rejection, context);
    } catch {
      if (!this.stopped) this.opts.trace?.('rt.independent_stt.callback_error', 'rejection');
    }
  }

  private rejectItem(item: QueueItem, stage: IndependentSttRejection['stage'], reason: IndependentSttRejection['reason'], detail?: string): Promise<void> {
    return this.reject({ stage, reason, detail, itemId: `qwen-${item.audioId}`, audioId: item.audioId,
      startedAt: item.startedAt, endedAt: item.endedAt, durationSec: item.durationSec }, item.context);
  }

  private notifyDrainIfIdle(): void {
    if (this.pendingCount > 0) return;
    const waiters = this.drainWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }
}

function frameDurationMs(frame: AudioFrame): number {
  return (frame.samplesPerChannel / frame.sampleRate) * 1000;
}

function frameStats(frame: AudioFrame): { rms: number; peak: number } {
  const data = frame.data;
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] ?? 0) / 32768;
    sumSq += v * v;
    const abs = Math.abs(v);
    if (abs > peak) peak = abs;
  }
  return { rms: Math.sqrt(sumSq / Math.max(1, data.length)), peak };
}

function aggregateStats(frames: FrameEntry[]): { rms: number; peak: number } {
  let weightedSumSq = 0;
  let samples = 0;
  let peak = 0;
  for (const entry of frames) {
    weightedSumSq += entry.rms * entry.rms * entry.frame.data.length;
    samples += entry.frame.data.length;
    if (entry.peak > peak) peak = entry.peak;
  }
  return { rms: Math.sqrt(weightedSumSq / Math.max(1, samples)), peak };
}

async function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: () => void = () => {};
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

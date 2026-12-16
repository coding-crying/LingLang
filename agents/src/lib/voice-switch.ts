/**
 * Change the voice of a running Gemini Live call.
 *
 * Gemini Live takes the voice in the setup message. The plugin's own
 * updateOptions({ voice }) reconnects, but it reconnects with the session
 * resumption handle, and a resumed session keeps the voice it started with
 * (probed 2026-12-11 on gemini-3.8-live, 2 of 2: same pitch after the
 * "switch"). Reconnecting WITHOUT the handle gives the new voice; the plugin
 * then replays its chat history as text, so the conversation carries on. What
 * is lost is the model's memory of how earlier turns sounded.
 *
 * The handle is pinned to undefined for the length of the reconnect because
 * the old connection can still deliver a fresh handle between the request and
 * the close.
 */
export interface VoiceSwitchSession {
  options: { voice?: string };
  sessionResumptionHandle?: string;
  connectionEpoch: number;
  activeSession?: unknown;
  updateOptions(options: { voice: string }): void;
}

export type VoiceSwitchResult =
  | { ok: true; changed: boolean; ms: number }
  | { ok: false; reason: 'unsupported' | 'timeout' };

export function canSwitchVoice(rt: unknown): rt is VoiceSwitchSession {
  const s = rt as Partial<VoiceSwitchSession> | null | undefined;
  return !!s && typeof s.updateOptions === 'function' && typeof s.connectionEpoch === 'number' && !!s.options;
}

export async function switchRealtimeVoice(
  rt: unknown,
  voice: string,
  opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<VoiceSwitchResult> {
  if (!canSwitchVoice(rt)) return { ok: false, reason: 'unsupported' };
  if (rt.options.voice === voice) return { ok: true, changed: false, ms: 0 };
  const startedAt = Date.now();
  const previous = rt.options.voice;
  const epoch = rt.connectionEpoch;
  const before = rt.activeSession;
  Object.defineProperty(rt, 'sessionResumptionHandle', { configurable: true, enumerable: true, get: () => undefined, set: () => undefined });
  try {
    rt.updateOptions({ voice });
    const deadline = startedAt + (opts.timeoutMs ?? 8000);
    while (Date.now() < deadline) {
      if (rt.connectionEpoch > epoch && rt.activeSession && rt.activeSession !== before) {
        return { ok: true, changed: true, ms: Date.now() - startedAt };
      }
      await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? 25));
    }
    // Leave the option as it was so a later reconnect does not surprise the learner.
    if (previous) rt.options.voice = previous;
    return { ok: false, reason: 'timeout' };
  } finally {
    Object.defineProperty(rt, 'sessionResumptionHandle', { configurable: true, enumerable: true, writable: true, value: undefined });
  }
}
/** Live voice switching is opt-in per deployment (LINGLANG_LIVE_VOICE_SWITCH=1). */
export function liveVoiceSwitchEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LINGLANG_LIVE_VOICE_SWITCH === '1';
}

/** Said to the tutor once the new voice is connected, so the learner hears it without having to speak first. */
export const VOICE_SWITCH_CUE =
  '[system: your voice has just changed, as they asked. Say one short line so they can hear it, then carry on where you left off.]';

/**
 * When to reconnect. The request comes from inside a tool call, and the old
 * connection still has to receive the tool result and speak its short
 * confirmation; reconnecting earlier would drop both. So: wait for the tool
 * to finish, wait for the reply that follows it to finish playing, then
 * switch. If no reply comes, switch anyway after a few seconds of quiet.
 */
export class LiveVoiceSwitch {
  private pending: string | null = null;
  private stage: 'idle' | 'requested' | 'armed' | 'speaking' | 'switching' = 'idle';
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly deps: {
      session(): unknown;
      isClosed(): boolean;
      isBusy(): boolean;
      /** Runs once the new voice is connected. */
      afterSwitch(voice: string): void | Promise<void>;
      trace(event: string, detail?: string): void;
      fallbackMs?: number;
      timeoutMs?: number;
    },
  ) {}

  /** Called by the settings tool. False means this session cannot switch live. */
  request(voice: string): boolean {
    if (this.deps.isClosed() || !canSwitchVoice(this.deps.session())) return false;
    this.pending = voice;
    this.deps.trace('voice.switch.requested', voice);
    if (this.stage === 'switching') return true;
    this.stage = 'requested';
    this.clearTimer();
    this.timer = setTimeout(() => {
      if (this.stage === 'idle' || this.stage === 'switching') return;
      if (this.deps.isBusy()) this.stage = 'speaking';
      else void this.run('quiet');
    }, this.deps.fallbackMs ?? 8000);
    return true;
  }

  onToolsExecuted(): void {
    if (this.stage === 'requested') this.stage = 'armed';
  }

  onAgentState(state: string): void {
    if (this.stage === 'armed' && state === 'speaking') this.stage = 'speaking';
    else if (this.stage === 'speaking' && (state === 'listening' || state === 'idle')) void this.run('reply_done');
  }

  dispose(): void {
    this.clearTimer();
    this.pending = null;
    this.stage = 'idle';
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async run(why: string): Promise<void> {
    const voice = this.pending;
    if (!voice || this.stage === 'switching') return;
    this.pending = null;
    this.stage = 'switching';
    this.clearTimer();
    try {
      if (this.deps.isClosed()) return;
      const result = await switchRealtimeVoice(this.deps.session(), voice, { timeoutMs: this.deps.timeoutMs });
      this.deps.trace('voice.switch', JSON.stringify({ voice, why, ...result }));
      if (result.ok && result.changed && !this.deps.isClosed()) await this.deps.afterSwitch(voice);
    } catch (error) {
      this.deps.trace('voice.switch.failed', String(error).slice(0, 160));
    } finally {
      this.stage = 'idle';
      // They asked for another voice while this one was connecting.
      if (this.pending && !this.deps.isClosed()) {
        if (this.deps.isBusy()) this.stage = 'speaking';
        else void this.run('queued');
      }
    }
  }
}

/**
 * Qwen3-ASR transcription client — replaces Gemma-self-transcription as the
 * STT pass feeding GemmaAudioSTT's transcript anchor (see
 * configureTranscription in tutor-event-driven.ts).
 *
 * 2026-07-12: live A/B against real dumped clips showed Gemma (both FP8 and
 * QAT) drops out of ASR mode into assistant-refusal prose under noisy/hard
 * audio ("I'm sorry, but I cannot fulfill this request...") — a failure
 * mode a dedicated ASR model structurally can't have, since it has no
 * assistant persona to fall into. Confirmed empirically: Qwen3-ASR-0.6B
 * produced clean, plausible Russian on all 3 clips that made Gemma refuse
 * outright. On clips Gemma already handled fine it's a mixed bag (not
 * strictly better on every word), but eliminating refusals outright is the
 * bigger win — refusals were corrupting real turns (a refusal string
 * spliced into a legitimate segment's text, then read aloud by TTS).
 *
 * This does NOT replace Gemma's own audio-native understanding for the
 * conversational reply — GemmaAudioLLM still receives the raw current-turn
 * audio for pronunciation/tone nuance (see gemma-audio-llm.ts's "anchored"
 * audio payload). This only replaces the transcription-only pass that
 * anchors the conversation, feeds the processor grading pass, and shows up
 * in the frontend chat.
 */

import { independentSpeechSupported } from '../config/language-catalog.js';
import { setTimeout as delay } from 'node:timers/promises';

const DEFAULT_QWEN3_ASR_URL = 'https://openrouter.ai/api/v1/audio/transcriptions';
const DEFAULT_QWEN3_ASR_MODEL = 'qwen/qwen3-asr-1.7b';

/** Async evidence deadline, independently configurable from the live reply path. */
export function getQwen3ASRTimeoutMs(raw: string | undefined): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 1_000
    ? Math.min(Math.round(parsed), 60_000)
    : 10_000;
}

function dataUriToBase64(dataUri: string): string {
  const commaIdx = dataUri.indexOf(',');
  return commaIdx >= 0 ? dataUri.slice(commaIdx + 1) : dataUri;
}

function dataUriFormat(dataUri: string): 'mp3' | 'wav' {
  const header = dataUri.slice(0, Math.max(0, dataUri.indexOf(',')));
  return /audio\/mpeg|audio\/mp3/i.test(header) ? 'mp3' : 'wav';
}

export type Qwen3ASROptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Independent evidence needs failure diagnostics; legacy callers retain null-on-error. */
  throwOnError?: boolean;
  /** Recogniser model for this call; defaults to QWEN3_ASR_MODEL. The after-call review re-hears with a larger one. */
  model?: string;
  /**
   * The learner's native language. When given, a transcript the recognizer
   * labels as some third language is rejected as unreliable rather than
   * graded (e.g. "hmm, apartment" detected as Dutch "appartement").
   */
  nativeLangCode?: string;
};

export class Qwen3ASRError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'Qwen3ASRError';
  }
}

export class QwenLanguageMismatch extends Qwen3ASRError {
  constructor(detected: string, target: string, native: string) {
    super('language-mismatch', `Recognizer heard ${detected}, neither ${target} nor ${native}`);
  }
}

// Qwen3-ASR reports the detected language as either an ISO code or an English
// name ("pt", "portuguese", "dutch"). Names cover the recognizer's own list.
const QWEN_LANGUAGE_NAMES: Record<string, string> = {
  chinese: 'zh', mandarin: 'zh', cantonese: 'yue', english: 'en', arabic: 'ar', german: 'de',
  french: 'fr', spanish: 'es', portuguese: 'pt', indonesian: 'id', italian: 'it', korean: 'ko',
  russian: 'ru', thai: 'th', vietnamese: 'vi', japanese: 'ja', turkish: 'tr', hindi: 'hi',
  malay: 'ms', dutch: 'nl', swedish: 'sv', danish: 'da', finnish: 'fi', polish: 'pl',
  czech: 'cs', filipino: 'fil', tagalog: 'fil', persian: 'fa', greek: 'el', romanian: 'ro',
  hungarian: 'hu', macedonian: 'mk', ukrainian: 'uk', hebrew: 'he', norwegian: 'no',
};

/** Language family key: base ISO code, with Chinese varieties and Tagalog/Filipino merged. */
function languageFamily(code: string): string {
  const base = code.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  if (base === 'yue' || base === 'cmn') return 'zh';
  if (base === 'tl') return 'fil';
  return base;
}

/** Normalize a recognizer language label; undefined when it is absent or unrecognized. */
export function qwenDetectedLanguage(label: unknown): string | undefined {
  if (typeof label !== 'string') return undefined;
  const raw = label.trim().toLowerCase();
  if (!raw || raw === 'none' || raw === 'unknown') return undefined;
  const named = QWEN_LANGUAGE_NAMES[raw];
  if (named) return languageFamily(named);
  return /^[a-z]{2,3}([-_][a-z0-9]+)?$/.test(raw) ? languageFamily(raw) : undefined;
}

/**
 * True when the detected language is clearly neither the target nor the native
 * language. Unknown labels and an unknown native language never reject.
 */
export function isForeignToCall(
  detected: string | undefined,
  targetLangCode: string,
  nativeLangCode: string | undefined,
): boolean {
  if (!detected || !targetLangCode || !nativeLangCode) return false;
  return detected !== languageFamily(targetLangCode) && detected !== languageFamily(nativeLangCode);
}

/** Transcribe independently; a transient credit reservation gets one retry within the same deadline. */
export async function transcribeAudioWithQwen3ASR(
  audioUri: string,
  targetLangCode: string,
  options: Qwen3ASROptions = {},
): Promise<string | null> {
  const controller = new AbortController();
  const abort = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) abort();
  const timeoutMs = options.timeoutMs === undefined
    ? getQwen3ASRTimeoutMs(process.env.QWEN3_ASR_TIMEOUT_MS)
    : Math.max(1, Math.min(60_000, options.timeoutMs));
  const timer = setTimeout(
    () => controller.abort(new DOMException('Qwen3-ASR deadline exceeded', 'TimeoutError')),
    timeoutMs,
  );
  try {
    controller.signal.throwIfAborted();
    if (targetLangCode && !independentSpeechSupported(targetLangCode)) {
      throw new Qwen3ASRError('unsupported-language', `No documented recognition coverage for ${targetLangCode}`);
    }
    const apiKey = process.env.CONVERSATION_LLM_KEY || '';
    if (!apiKey) {
      throw new Qwen3ASRError('missing-key', 'Missing CONVERSATION_LLM_KEY');
    }
    // Never send `language`: Qwen3-ASR treats it as the OUTPUT language and
    // translates anything else into it. Live 2026-11-21 (pt call): English
    // "I don't know what the fuck you're saying" came back as "eu não sei o
    // que o f*** você está dizendo", and near-silence as "tá"; the processor
    // then graded those as the learner's Portuguese. Auto-detect returns what
    // was actually said; verbose_json adds the detected language for the
    // third-language guard below.
    const body: {
      model: string;
      input_audio: { data: string; format: 'mp3' | 'wav' };
      response_format: 'verbose_json';
    } = {
      model: options.model || process.env.QWEN3_ASR_MODEL || DEFAULT_QWEN3_ASR_MODEL,
      input_audio: { data: dataUriToBase64(audioUri), format: dataUriFormat(audioUri) },
      response_format: 'verbose_json',
    };

    let res!: Response;
    for (let attempt = 0; attempt < 2; attempt++) {
      controller.signal.throwIfAborted();
      res = await fetch(process.env.QWEN3_ASR_URL || DEFAULT_QWEN3_ASR_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      });
      if (res.ok) break;
      // OpenRouter distinguishes temporary reservations from an exhausted
      // balance. Never log the raw provider body or retry a true billing denial.
      let reservation = false;
      if (res.status === 402) {
        const detail = (await res.text()).slice(0, 16_384);
        reservation = /current in-flight requests/i.test(detail);
      }
      controller.signal.throwIfAborted();
      if (reservation && attempt === 0) {
        await delay(250, undefined, { signal: controller.signal });
        continue;
      }
      throw new Qwen3ASRError(reservation ? 'credit-reservation' : 'http',
        `Transcription failed: HTTP ${res.status}${reservation ? ' (in-flight credit reservation)' : ''}`);
    }
    let data: { text?: unknown; language?: unknown };
    try {
      data = await res.json() as { text?: unknown; language?: unknown };
      if (!data || typeof data.text !== 'string') throw new Error('Missing text');
    } catch {
      controller.signal.throwIfAborted();
      throw new Qwen3ASRError('invalid-response', 'Invalid transcription response');
    }
    controller.signal.throwIfAborted();
    const text = (data.text as string).trim();
    if (!text) return null;
    const detected = qwenDetectedLanguage(data.language);
    if (detected && options.nativeLangCode && isForeignToCall(detected, targetLangCode, options.nativeLangCode)) {
      throw new QwenLanguageMismatch(detected, targetLangCode, options.nativeLangCode);
    }
    return text;
  } catch (error) {
    const failure = controller.signal.aborted ? controller.signal.reason
      : error instanceof Qwen3ASRError ? error
        : new Qwen3ASRError('network', 'Transcription transport failed');
    if (options.throwOnError) throw failure;
    console.error(`[Qwen3ASR] Transcription error: ${failure instanceof Error ? failure.message : 'aborted'}`);
    return null;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}

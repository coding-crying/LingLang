/**
 * Provider failure DETECTION for the background analysis roles (processor,
 * planner). Deliberately not a router: nothing here picks another provider,
 * model, key or tier. Fallback/product routing stays in analysis-endpoint.ts
 * and the BYO resolution in tutor-event-driven.ts.
 *
 * 2026-11-13 incident: a live French session lost all processor grading and
 * planner guidance from 15:20 on. Logs only said "402"/"planner_http_402"; the
 * body (never read) was OpenRouter's account-level
 * `{"code":402,"metadata":{"limit_source":"openrouter_credits"}}`. This module
 * reads a bounded, redacted body so the cause is visible, and lets callers
 * pause a credential that is known to be out of credit instead of re-sending
 * every turn (each attempt adds latency and log noise, and the planner burned
 * its retry budget on a non-retryable condition).
 */
import { createHash } from 'node:crypto';

export type ProviderFailureKind =
  | 'billing_exhausted' // account has no credit (OpenRouter limit_source=openrouter_credits, bare 402)
  | 'key_limit' // the key's own spend cap was hit
  | 'auth' // 401 / invalid credential
  | 'rate_limited' // 429, incl. upstream shared pools
  | 'upstream_unavailable' // 5xx
  | 'bad_request' // 400/404/413/422 — request shape or model id
  | 'http_error';

export interface ProviderRoute {
  url: string;
  model: string;
  /** Used only to derive a non-reversible scope id; never stored on a failure. */
  key?: string;
  source?: string;
}

export interface ProviderFailure {
  kind: ProviderFailureKind;
  status: number;
  retryable: boolean;
  host: string;
  model: string;
  source?: string;
  code?: string;
  limitSource?: string;
  /** Redacted, single-line, ≤200 chars. */
  detail: string;
  /** True when the request was not sent because the route is paused. */
  suppressed?: boolean;
  pausedUntil?: number;
}

const MAX_BODY_BYTES = 8_192;
const MAX_DETAIL = 200;
const MAX_PAUSE_MS = 30 * 60_000;
const NON_RETRYABLE: ReadonlySet<ProviderFailureKind> = new Set(['billing_exhausted', 'key_limit', 'auth']);

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'unparseable-url';
  }
}

function redact(text: string, key?: string): string {
  let out = text;
  if (key && key.length >= 8) out = out.split(key).join('<redacted-key>');
  return out
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '<redacted-key>')
    .replace(/Bearer\s+\S+/gi, 'Bearer <redacted>')
    .replace(/\buser_[A-Za-z0-9]+/g, 'user_<redacted>')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function kindFor(status: number, limitSource: string | undefined, message: string): ProviderFailureKind {
  const ls = (limitSource || '').toLowerCase();
  const msg = message.toLowerCase();
  if (ls === 'key_limit' || /key limit/.test(msg)) return 'key_limit';
  if (status === 402) return 'billing_exhausted';
  if (status === 401) return 'auth';
  if (status === 403) return /credit|billing|payment/.test(msg) ? 'billing_exhausted' : 'auth';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'upstream_unavailable';
  if ([400, 404, 413, 422].includes(status)) return 'bad_request';
  return 'http_error';
}

/** Pure classification of a non-2xx response from an OpenAI-compatible endpoint. */
export function classifyProviderFailure(
  status: number,
  bodyText: string,
  route: ProviderRoute,
): ProviderFailure {
  let message = '';
  let code: string | undefined;
  let limitSource: string | undefined;
  try {
    const parsed = JSON.parse(bodyText) as any;
    const err = parsed?.error ?? parsed;
    if (typeof err?.message === 'string') message = err.message;
    else if (typeof err === 'string') message = err;
    if (err?.code !== undefined && err?.code !== null) code = String(err.code).slice(0, 40);
    const ls = err?.metadata?.limit_source;
    if (typeof ls === 'string') limitSource = ls.slice(0, 60);
  } catch {
    message = bodyText.replace(/<[^>]*>/g, ' ');
  }
  const kind = kindFor(status, limitSource, message);
  const detail = redact(message, route.key).slice(0, MAX_DETAIL);
  return {
    kind,
    status,
    retryable: !NON_RETRYABLE.has(kind),
    host: hostOf(route.url),
    model: route.model,
    ...(route.source ? { source: route.source } : {}),
    ...(code ? { code } : {}),
    ...(limitSource ? { limitSource: redact(limitSource, route.key) } : {}),
    detail,
  };
}

/** Read at most MAX_BODY_BYTES of a failed response; never throws. */
export async function readProviderFailure(
  response: Response,
  route: ProviderRoute,
  signal?: AbortSignal,
): Promise<ProviderFailure> {
  let text = '';
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const stop = () => void reader?.cancel().catch(() => {});
  try {
    reader = response.body?.getReader();
    if (reader) {
      signal?.addEventListener('abort', stop, { once: true });
      const decoder = new TextDecoder();
      let received = 0;
      for (let i = 0; i < 1024 && received < MAX_BODY_BYTES && !signal?.aborted; i++) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        text += decoder.decode(value.subarray(0, MAX_BODY_BYTES - received), { stream: true });
        received += value.byteLength;
      }
    }
  } catch {
    // Body unreadable (reset/aborted): classify from status alone.
  } finally {
    signal?.removeEventListener('abort', stop);
    stop();
  }
  return classifyProviderFailure(response.status, text.slice(0, MAX_BODY_BYTES), route);
}

/** One-line log form. Contains no key, account id, or prompt content. */
export function formatProviderFailure(f: ProviderFailure): string {
  const parts = [
    `status=${f.status}`,
    `kind=${f.kind}`,
    `host=${f.host}`,
    `model=${f.model}`,
    f.source ? `source=${f.source}` : '',
    f.limitSource ? `limit_source=${f.limitSource}` : '',
    f.code ? `code=${f.code}` : '',
    `retryable=${f.retryable}`,
    f.suppressed ? 'suppressed=true' : '',
    f.pausedUntil ? `paused_until=${new Date(f.pausedUntil).toISOString()}` : '',
    f.detail ? `detail=${JSON.stringify(f.detail)}` : '',
  ];
  return parts.filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------
// Route pause (per process). Scope = host + model-independent credential
// fingerprint, so an operator account running dry never blocks a learner's
// own BYO key, a local endpoint, or another host. Billing is per account, so
// the pause intentionally spans models on the same credential.
// ---------------------------------------------------------------------------

const pauses = new Map<string, { until: number; failure: ProviderFailure }>();

function scopeOf(route: ProviderRoute): string {
  const fp = route.key ? createHash('sha256').update(route.key).digest('hex').slice(0, 16) : 'no-key';
  return `${hostOf(route.url)}|${fp}`;
}

export function defaultProviderPauseMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.LINGLANG_PROVIDER_BILLING_PAUSE_MS ?? 120_000);
  return Number.isFinite(raw) ? Math.max(0, Math.min(MAX_PAUSE_MS, raw)) : 120_000;
}

/** Record a failure; only non-retryable account/credential failures pause the route. */
export function recordProviderFailure(
  route: ProviderRoute,
  failure: ProviderFailure,
  now: number = Date.now(),
  pauseMs: number = defaultProviderPauseMs(),
): void {
  if (failure.retryable || failure.suppressed) return;
  const ms = Math.max(0, Math.min(MAX_PAUSE_MS, pauseMs));
  if (ms === 0) return;
  pauses.set(scopeOf(route), { until: now + ms, failure });
}

/** If the route is paused, the failure to report instead of sending; else null. */
export function providerPauseFor(route: ProviderRoute, now: number = Date.now()): ProviderFailure | null {
  const scope = scopeOf(route);
  const p = pauses.get(scope);
  if (!p) return null;
  if (now >= p.until) {
    pauses.delete(scope);
    return null;
  }
  return { ...p.failure, model: route.model, ...(route.source ? { source: route.source } : {}), suppressed: true, pausedUntil: p.until };
}

export function resetProviderPausesForTest(): void {
  pauses.clear();
}

/** Error carrying a typed failure. Message keeps the legacy `<role>_http_<status>` prefix. */
export class ProviderRequestError extends Error {
  readonly failure: ProviderFailure;
  constructor(role: string, failure: ProviderFailure) {
    super(
      failure.suppressed
        ? `${role}_provider_paused ${failure.kind} (last ${role}_http_${failure.status})`
        : `${role}_http_${failure.status} ${failure.kind}`,
    );
    this.name = 'ProviderRequestError';
    this.failure = failure;
  }
}

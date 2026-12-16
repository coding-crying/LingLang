import { createHmac } from 'node:crypto';

/**
 * Allowlisted, content-free telemetry events. Anything not declared here is
 * dropped: unknown event names, unknown properties, free-text strings, and
 * numbers outside the declared range never reach storage.
 *
 * Prototype: pure functions only; not wired to any route, table or build.
 * See ~/.hermes/profiles/linglang/EVALS-TELEMETRY-PLAN.md.
 */
type Spec =
  | { t: 'enum'; values: readonly string[] }
  | { t: 'int'; min: number; max: number };

const e = (...values: string[]): Spec => ({ t: 'enum', values });
const int = (min: number, max: number): Spec => ({ t: 'int', min, max });
const MS = int(0, 600_000);
const MODE = e('cloud', 'local', 'realtime');

export const EVENTS = {
  signup_view: { step: e('form', 'notice', 'done') },
  signup_error: { kind: e('self', 'demo_claim'), code: e('validation', 'ack_required', 'notice_changed', 'taken', 'server') },
  retention_notice_ack: { surface: e('signup', 'banner', 'settings') },
  call_start_attempt: { mode: MODE },
  call_connect_stage: { stage: e('microphone', 'token', 'room', 'tutor', 'ready', 'failed'), ms: MS },
  call_started: { mode: MODE, ms_to_ready: MS },
  call_ended: { reason: e('user', 'timeout', 'drop', 'error'), duration_s: int(0, 14_400), spoken_s: int(0, 14_400), turns: int(0, 5_000) },
  turn_latency: { mode: MODE, stt_ms: MS, llm_first_ms: MS, tts_first_ms: MS, total_ms: MS },
  error: { where: e('stt', 'llm', 'tts', 'livekit', 'ui'), code: e('timeout', 'network', 'auth', 'provider', 'unknown') },
  pwa_launch: { display_mode: e('standalone', 'browser'), platform: e('ios', 'android', 'desktop') },
  pwa_update_prompted: {},
  pwa_update_applied: {},
} as const satisfies Record<string, Record<string, Spec>>;

export type EventName = keyof typeof EVENTS;

export interface StoredEvent {
  name: EventName;
  ts: number;
  uid: string | null;
  build: string | null;
  props: Record<string, string | number>;
}

/** Keyed hash so events carry no username/email and can be deleted with the account. */
export function pseudonymousUid(userId: string, secret: string): string {
  if (!secret) throw new Error('telemetry secret is required');
  return createHmac('sha256', secret).update(`telemetry:${userId}`).digest('hex').slice(0, 24);
}

const BUILD = /^[A-Za-z0-9_-]{4,40}$/;

/** Returns the sanitized event, or null if the name is not allowlisted. Never throws on bad input. */
export function sanitizeEvent(
  raw: unknown,
  ctx: { uid: string | null; now: number },
): StoredEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || !Object.prototype.hasOwnProperty.call(EVENTS, r.name)) return null;
  const name = r.name as EventName;
  const spec = EVENTS[name] as Record<string, Spec>;
  const input = r.props && typeof r.props === 'object' && !Array.isArray(r.props)
    ? (r.props as Record<string, unknown>) : {};
  const props: Record<string, string | number> = {};
  for (const [key, rule] of Object.entries(spec)) {
    const v = input[key];
    if (rule.t === 'enum' && typeof v === 'string' && rule.values.includes(v)) props[key] = v;
    else if (rule.t === 'int' && typeof v === 'number' && Number.isFinite(v)) {
      props[key] = Math.min(rule.max, Math.max(rule.min, Math.round(v)));
    }
  }
  const build = typeof r.build === 'string' && BUILD.test(r.build) ? r.build : null;
  return { name, ts: ctx.now, uid: ctx.uid, build, props };
}

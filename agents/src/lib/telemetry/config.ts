/**
 * Telemetry switch. Same rule as LINGLANG_RETENTION_NOTICE: a bad value throws
 * instead of quietly falling back, because a typo must not silently turn a
 * privacy behaviour on or off. Default is OFF; the hosted unit enables it.
 *
 *   LINGLANG_TELEMETRY  off (default) | on
 */
export function telemetryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const mode = (env.LINGLANG_TELEMETRY ?? 'off').trim().toLowerCase();
  if (mode !== 'on' && mode !== 'off') throw new Error('LINGLANG_TELEMETRY must be on or off');
  return mode === 'on';
}

/**
 * How events are keyed to people.
 *
 *   LINGLANG_TELEMETRY_ID  hashed (default) | none
 *
 * `hashed` (Will's decision, 2026-11-25): a keyed hash of the user id, so cohorts (D1/D7)
 * work and the account's events can be deleted with it; needs LINGLANG_TELEMETRY_SECRET,
 * and telemetry refuses to start without one. `none`: events carry no user key at all
 * (anonymous counters), kept as an option for self-hosted builds.
 * Either way no username, email or content is ever stored.
 */
export type TelemetryIdMode = 'none' | 'hashed';

export function telemetryIdMode(env: NodeJS.ProcessEnv = process.env): TelemetryIdMode {
  const mode = (env.LINGLANG_TELEMETRY_ID ?? 'hashed').trim().toLowerCase();
  if (mode !== 'none' && mode !== 'hashed') throw new Error('LINGLANG_TELEMETRY_ID must be none or hashed');
  if (mode === 'hashed' && telemetryEnabled(env) && !(env.LINGLANG_TELEMETRY_SECRET ?? '').trim()) {
    throw new Error('LINGLANG_TELEMETRY_ID=hashed needs LINGLANG_TELEMETRY_SECRET');
  }
  return mode;
}

/** Days raw events are kept before purge. */
export function telemetryRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.LINGLANG_TELEMETRY_RETENTION_DAYS ?? '180').trim();
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('LINGLANG_TELEMETRY_RETENTION_DAYS must be a whole number of days');
  return days;
}

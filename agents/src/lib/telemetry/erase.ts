import { pseudonymousUid } from './events.js';
import type { TelemetryIdMode } from './config.js';
import type { TelemetryStore } from './store.js';

/**
 * Account deletion hook: removes every telemetry event keyed to this person.
 *
 * telemetry_events deliberately has no foreign key to users (events must never
 * point at an account), so deleting the user row does NOT cascade here; anything
 * that deletes an account has to call this first. It runs whether or not
 * LINGLANG_TELEMETRY is currently on, because events written while it was on
 * outlive the switch. In `none` mode events carry no key, so there is nothing
 * to find and the result is 0.
 *
 * It needs the same LINGLANG_TELEMETRY_SECRET the events were written with.
 * Rotating the secret orphans older events (they age out at the retention limit
 * but can no longer be matched to an account), so rotate only with that in mind.
 *
 * Throws if erasure fails, so the caller can stop before deleting the account
 * instead of silently leaving data behind.
 */
export async function eraseUserTelemetry(
  userId: string,
  opts: { idMode: TelemetryIdMode; secret?: string; store: TelemetryStore },
): Promise<number> {
  if (!userId) throw new Error('userId is required');
  if (opts.idMode === 'none') return 0;
  if (!opts.secret?.trim()) throw new Error('LINGLANG_TELEMETRY_SECRET is required to erase hashed telemetry');
  return opts.store.deleteByUid(pseudonymousUid(userId, opts.secret));
}

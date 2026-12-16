import { type SQL, sql } from 'drizzle-orm';

/**
 * Self-serve account deletion.
 *
 * Order matters and is the privacy promise: password check, then telemetry
 * erasure (telemetry_events has no FK to users, so nothing cascades there),
 * then one transaction that removes every row the person owns. If telemetry
 * erasure fails nothing else is touched, so the account is never deleted while
 * keyed telemetry is left behind. If the row deletion fails after telemetry was
 * erased, the account is intact and the person can simply retry.
 */

type Rows = readonly Record<string, unknown>[];
export interface AccountTx { execute(query: SQL): PromiseLike<Rows>; }
export interface AccountDb { transaction<T>(fn: (tx: AccountTx) => Promise<T>): Promise<T>; }

export interface DeleteAccountDeps {
  db: AccountDb;
  verifyPassword(password: string, stored: string): Promise<boolean>;
  eraseTelemetry(userId: string): Promise<number>;
  now?: () => number;
}

export type DeleteAccountResult =
  | { ok: true }
  | { ok: false; status: 400 | 401 | 403 | 404 | 429 | 500; code: string; error: string };

const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const failures = new Map<string, { count: number; until: number }>();

/** Test hook: the limiter is per-process state. */
export function resetAccountDeleteLimiter(): void { failures.clear(); }

/**
 * Child rows that block deleting the user (plain foreign keys, no cascade), in
 * dependency order, then the user row. Everything else cascades from `users`.
 * account-delete.integration.test.ts fails if a new table keyed to a user is
 * left behind, so adding a table without extending this list is caught.
 */
export async function removeUserRows(tx: AccountTx, userId: string): Promise<void> {
  const owned = sql`SELECT id FROM content_sources WHERE owner_id = ${userId}`;
  const ownedChunks = sql`SELECT id FROM content_chunks WHERE source_id IN (${owned})`;
  await tx.execute(sql`DELETE FROM error_observations WHERE user_id = ${userId}`);
  await tx.execute(sql`DELETE FROM utterances WHERE user_id = ${userId}`);
  await tx.execute(sql`DELETE FROM user_notes WHERE user_id = ${userId}`);
  // Other people's progress/profile rows on this person's own uploads go with the uploads.
  await tx.execute(sql`DELETE FROM user_content_progress WHERE user_id = ${userId} OR chunk_id IN (${ownedChunks})`);
  await tx.execute(sql`DELETE FROM user_source_profiles WHERE user_id = ${userId} OR source_id IN (${owned})`);
  await tx.execute(sql`DELETE FROM content_chunks WHERE source_id IN (${owned})`);
  await tx.execute(sql`DELETE FROM content_sources WHERE owner_id = ${userId}`);
  for (const table of [
    'user_vocabulary', 'review_logs', 'user_language_levels', 'user_onboarding', 'user_persona',
    'user_style', 'active_goals', 'session_summaries', 'dashboard_sessions', 'grading_decisions',
  ]) {
    await tx.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE user_id = ${userId}`);
  }
  await tx.execute(sql`DELETE FROM users WHERE id = ${userId}`);
}

export async function deleteAccount(
  input: { userId: string; password: unknown },
  deps: DeleteAccountDeps,
): Promise<DeleteAccountResult> {
  const now = (deps.now ?? Date.now)();
  const { userId } = input;
  if (typeof input.password !== 'string' || !input.password) {
    return { ok: false, status: 400, code: 'PASSWORD_REQUIRED', error: 'Enter your password to delete your account.' };
  }
  const entry = failures.get(userId);
  if (entry && entry.until > now && entry.count >= MAX_FAILURES) {
    return { ok: false, status: 429, code: 'TOO_MANY_ATTEMPTS', error: 'Too many wrong passwords. Try again in 15 minutes.' };
  }
  // Reserve the attempt synchronously, before any await, so concurrent requests cannot all
  // pass the check above and guess in parallel. Only a correct password gives the slot back.
  const slot = entry && entry.until > now ? entry : { count: 0, until: now + WINDOW_MS };
  slot.count += 1;
  failures.set(userId, slot);

  const found = await deps.db.transaction(async (tx) => await tx.execute(sql`SELECT password_hash FROM users WHERE id = ${userId}`));
  const row = found[0];
  if (!row) return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Account not found.' };
  const stored = typeof row.password_hash === 'string' ? row.password_hash : '';
  if (!stored) {
    return { ok: false, status: 403, code: 'NO_PASSWORD', error: 'This account has no password yet. Create one first, or contact the operator to delete it.' };
  }
  if (!(await deps.verifyPassword(input.password, stored))) {
    return { ok: false, status: 401, code: 'WRONG_PASSWORD', error: 'That password is not right.' };
  }
  failures.delete(userId);

  try {
    await deps.eraseTelemetry(userId);
  } catch {
    return { ok: false, status: 500, code: 'TELEMETRY_ERASE_FAILED', error: 'Could not remove your usage data, so nothing was deleted. Please try again.' };
  }
  try {
    await deps.db.transaction((tx) => removeUserRows(tx, userId));
  } catch {
    return { ok: false, status: 500, code: 'DELETE_FAILED', error: 'Could not delete your account. Nothing was lost; please try again.' };
  }
  return { ok: true };
}

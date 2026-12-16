import { sql, type SQL } from 'drizzle-orm';
import { CallError, type CallRow, type CallStore } from './livekit-call-lifecycle.js';
interface Transaction { execute(query: SQL): PromiseLike<readonly Record<string, unknown>[]>; }
type RunTransaction = <T>(fn: (tx: Transaction) => Promise<T>) => Promise<T>;
/** Advisory transaction locks also cover rows not created yet (End-before-Start).
 * Reserve at most two DB transactions per server: nested preference/provider
 * helpers still need the shared pool. Reject overflow, never deadlock the pool.
 */
export function postgresCallStore(transaction: RunTransaction): CallStore {
  let reserved = 0;
  return { async withLock(userId, callId, fn) {
    if (reserved >= 2) throw new CallError(503, 'Voice service is busy. Please retry.');
    reserved++;
    try {
      return await transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '10s'`);
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['livekit-call', userId, callId])}, 0))`);
        return fn({
          async get() {
            const rows = await tx.execute(sql`SELECT mode, ended FROM livekit_calls WHERE user_id=${userId} AND call_id=${callId}::uuid`);
            return rows[0] ? {mode: rows[0].mode, ended: rows[0].ended} as CallRow : undefined;
          },
          async put(row) {
            await tx.execute(sql`INSERT INTO livekit_calls(user_id,call_id,mode,ended,ended_at)
              VALUES(${userId},${callId}::uuid,${row.mode},${row.ended},CASE WHEN ${row.ended} THEN now() ELSE NULL END)
              ON CONFLICT(user_id,call_id) DO UPDATE SET ended=EXCLUDED.ended,
              ended_at=COALESCE(livekit_calls.ended_at,EXCLUDED.ended_at)`);
          },
        });
      });
    } finally { reserved--; }
  } };
}

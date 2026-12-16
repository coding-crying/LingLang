export type CallMode = 'local' | 'cloud';
export type CallRow = { mode: CallMode; ended: boolean };
export interface LockedCall {
  get(): Promise<CallRow | undefined>;
  put(row: CallRow): Promise<void>;
}
export interface CallStore {
  withLock<T>(userId: string, callId: string, fn: (call: LockedCall) => Promise<T>): Promise<T>;
}
export class CallError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export const isLivekitNotFound = (error: unknown): boolean => !!error && typeof error === 'object' &&
  (('status' in error && error.status === 404) || ('code' in error && error.code === 'not_found'));
export const validCallId = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export function callRoom(userId: string, callId: string, mode: CallMode) {
  if (!validCallId(callId)) throw new CallError(400, 'A new call ID is required. Reload the app and try again.');
  if (mode !== 'local' && mode !== 'cloud') throw new CallError(400, 'Invalid voice mode');
  return `linglang-${userId}-${callId}-${mode}`;
}
/** Explicit call identity, not a browser connection or deterministic account room.
 * The store serializes start/end across processes. End tombstones survive restarts
 * and are committed BEFORE external cleanup; cleanup can be retried safely.
 */
export class LivekitCallLifecycle {
  constructor(private readonly store: CallStore) {}
  start<T>(userId: string, callId: string, mode: CallMode, createOrResume: (room: string, previouslyStarted: boolean) => Promise<T>): Promise<T> {
    const room = callRoom(userId, callId, mode);
    return this.store.withLock(userId, callId, async (call) => {
      const row = await call.get();
      if (row?.ended) throw new CallError(410, 'This call has ended. Start a new conversation.');
      if (row && row.mode !== mode) throw new CallError(409, 'The call mode cannot change on reconnect.');
      if (!row) await call.put({ mode, ended: false });
      return createOrResume(room, !!row);
    });
  }
  end(userId: string, callId: string, mode: CallMode): Promise<string> {
    const room = callRoom(userId, callId, mode);
    return this.store.withLock(userId, callId, async (call) => {
      const row = await call.get();
      if (row && row.mode !== mode) throw new CallError(409, 'The call mode cannot change.');
      await call.put({ mode, ended: true });
      return room;
    });
  }
}

import { useEffect, useState } from 'react';

/** Daily conversation target; the server's dailyTargetSeconds wins when present. */
export const DAILY_TALK_TARGET_SECONDS = 5 * 60;

/** Today as the server sees it, in the learner's zone, across devices. */
export interface ServerToday {
  day: string;
  /** Finished calls that ended today. */
  seconds: number;
  talked: boolean;
}

interface DailyRecord {
  day: string;
  /** Talk time counted on this device today (covers the gap before the
   *  server has the call that just ended). */
  seconds: number;
}

/** What to show: finished calls from the server plus the call in progress,
 *  never less than this device has counted itself. */
export function todaySeconds(server: ServerToday | null, live: number, device: number): number {
  return Math.max(device, (server ? server.seconds : 0) + live);
}

export function localDay(now = new Date()): string {
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${m}-${d}`;
}

const storageKey = (userId: string) => `ll.dailyTalk.v1.${userId}`;

function fresh(): DailyRecord {
  return { day: localDay(), seconds: 0 };
}

function read(userId: string): DailyRecord {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    const value = raw ? (JSON.parse(raw) as DailyRecord) : null;
    if (value && value.day === localDay() && Number.isFinite(value.seconds)) return value;
  } catch {
    /* storage blocked or corrupt: start today from zero */
  }
  return fresh();
}

function write(userId: string, value: DailyRecord) {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(value));
  } catch {
    /* best effort */
  }
}

/**
 * Today's conversation time for one learner, and whether today already
 * counts toward the streak. `active` is true only while the tutor is
 * connected and ready.
 */
export function useDailyTalk(userId: string, active: boolean, server: ServerToday | null, target?: number) {
  const [record, setRecord] = useState<DailyRecord>(() => read(userId));
  const [live, setLive] = useState(0);
  useEffect(() => setRecord(read(userId)), [userId]);

  useEffect(() => {
    if (!active) return;
    setLive(0);
    setCarry({ seconds: 0, serverSeconds: -1 });
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      // Background tabs tick slowly; a long gap (sleep) is not conversation.
      const delta = Math.min(65, Math.max(0, (now - last) / 1000));
      last = now;
      setLive((s) => s + delta);
      setRecord((prev) => {
        const base = prev.day === localDay() ? prev : fresh();
        const next = { ...base, seconds: base.seconds + delta };
        write(userId, next);
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [active, userId]);

  // After End, the call just finished stays added until the server's figure
  // moves (it records the call a few seconds later).
  const [carry, setCarry] = useState({ seconds: 0, serverSeconds: -1 });
  const serverSeconds = server ? server.seconds : 0;
  useEffect(() => {
    if (active || live === 0) return;
    setCarry({ seconds: live, serverSeconds });
    setLive(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on End
  }, [active]);
  const pending = carry.serverSeconds === serverSeconds ? carry.seconds : 0;

  const device = record.day === localDay() ? record.seconds : 0;
  const sameDay = server !== null && server.day === localDay() ? server : null;
  const seconds = todaySeconds(sameDay, active ? live : pending, device);
  return {
    seconds,
    target: target && target > 0 ? target : DAILY_TALK_TARGET_SECONDS,
    talkedToday: Boolean(sameDay?.talked),
  };
}

/** The summary endpoint, asked for the learner's own day. */
export function summaryUrl(userId: string): string {
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? ''; } catch { /* server zone */ }
  return `/api/users/${userId}/summary${tz ? `?tz=${encodeURIComponent(tz)}` : ''}`;
}

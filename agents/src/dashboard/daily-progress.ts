// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * Daily progress for the summary endpoint: the streak and today's minutes,
 * in the learner's own time zone and across all their devices.
 *
 * A day counts toward the streak when the learner talked: a finished call
 * (session_summaries, written for calls of a minute or more), anything they
 * said in a call (conversation_events, role learner), or a graded word
 * (review_logs, the streak's only source before 2026-12-08, kept so no
 * existing streak drops).
 *
 * Today's minutes are finished calls that ended today. The call in progress
 * is added by the client, which is the only place that knows about it.
 */
import { sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { streakFromDays } from './stats.js';

/** The daily conversation goal, in seconds. */
export const DAILY_TARGET_SECONDS = 5 * 60;
/** Enough history for any streak a learner could have; bounds the query. */
const MAX_DAYS = 400;

export interface DailyProgress {
  streak: number;
  today: {
    /** YYYY-MM-DD in the learner's time zone. */
    day: string;
    /** Seconds of finished calls that ended today. */
    seconds: number;
    /** They talked today, so today already counts toward the streak. */
    talked: boolean;
  };
  dailyTargetSeconds: number;
}

const SERVER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** An IANA zone name the runtime knows, else the server's own zone. */
export function resolveTimeZone(value: unknown): string {
  if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+)*$/.test(value)) {
    return SERVER_ZONE;
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value;
  } catch {
    return SERVER_ZONE;
  }
}

function rows(result: unknown): Record<string, unknown>[] {
  const value = result as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
  return Array.isArray(value) ? value : (value.rows ?? []);
}

export async function readDailyProgress(userId: string, timeZone: string): Promise<DailyProgress> {
  const tz = resolveTimeZone(timeZone);
  const [dayRows, todayRows] = await Promise.all([
    db.execute(sql`
      SELECT to_char(day, 'YYYY-MM-DD') AS day FROM (
        SELECT (ended_at AT TIME ZONE ${tz})::date AS day FROM session_summaries WHERE user_id = ${userId}
        UNION
        SELECT (occurred_at AT TIME ZONE ${tz})::date FROM conversation_events WHERE user_id = ${userId} AND role = 'learner'
        UNION
        SELECT (review_date AT TIME ZONE ${tz})::date FROM review_logs WHERE user_id = ${userId}
      ) d
      ORDER BY day DESC LIMIT ${MAX_DAYS}`),
    db.execute(sql`
      SELECT to_char((now() AT TIME ZONE ${tz})::date, 'YYYY-MM-DD') AS today,
        coalesce((
          SELECT sum(extract(epoch FROM ended_at - started_at)) FROM session_summaries
          WHERE user_id = ${userId} AND (ended_at AT TIME ZONE ${tz})::date = (now() AT TIME ZONE ${tz})::date
        ), 0)::float8 AS seconds`),
  ]);
  const days = rows(dayRows).map((r) => String(r.day));
  const [t] = rows(todayRows);
  const today = String(t?.today);
  return {
    streak: streakFromDays(days, today),
    today: { day: today, seconds: Math.max(0, Math.round(Number(t?.seconds ?? 0))), talked: days[0] === today },
    dailyTargetSeconds: DAILY_TARGET_SECONDS,
  };
}

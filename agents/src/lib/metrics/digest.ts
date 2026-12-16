import type postgres from 'postgres';

/**
 * Content-free product digest, read-only. North star: minutes spoken per week
 * (today: minutes in call, from session_summaries; learner-speech minutes join
 * once calls report them). Secondary: signups, active users, D1/D7 return.
 *
 * Reads aggregates only: no transcripts, words or usernames leave this module.
 * Run through scripts/weekly-digest.ts. Never writes.
 */
export interface DigestOptions {
  /** Start of the report window's last week is `now`; `weeks` back from there. */
  now?: Date;
  weeks?: number;
  /** IANA zone that defines a "day" and a "week" (Monday start). */
  timeZone?: string;
  /** Account ids to leave out of every number (the owner, test accounts). */
  excludeUserIds?: string[];
}

export interface WeekRow {
  week: string; // YYYY-MM-DD, Monday
  callMinutes: number;
  calls: number;
  activeUsers: number;
  signups: number;
  rejectedShare: number | null; // rejected learner transcripts / all learner transcripts
  learnerTranscripts: number;
}

export interface Cohort { n: number; d1: number; d7: number; within7: number }

export interface ReviewHealth {
  endedCallsWithSpeech7d: number;
  reviewed7d: number;
  failedMarkers: number;
  oldestUnreviewedDays: number | null;
  heardShares: { turns: number; unusable: number; single: number; agreed: number; reheard: number; reconciled: number } | null;
}

export interface QueueHealth { learnersActive14d: number; dueNow: number; overdueOver7d: number; p50DuePerLearner: number; p90DuePerLearner: number }

export interface Digest {
  generatedAt: string;
  timeZone: string;
  weeks: WeekRow[];
  cohort: Cohort;
  review: ReviewHealth | null;
  queue: QueueHealth;
}

const n = (v: unknown): number => Number(v ?? 0);

export async function buildDigest(sql: postgres.Sql, opts: DigestOptions = {}): Promise<Digest> {
  const now = opts.now ?? new Date();
  const weeks = Math.min(Math.max(opts.weeks ?? 8, 1), 52);
  const tz = opts.timeZone ?? 'America/Los_Angeles';
  const exclude = opts.excludeUserIds ?? [];
  const nowIso = now.toISOString();

  // One definition of "a real person" for every query: no anonymous demo visitors, no excluded accounts.
  const real = sql`u.id NOT LIKE 'demo-%' AND NOT (u.id = ANY(${exclude}::text[]))`;

  const weekRows = await sql<{ week: string; call_minutes: string; calls: string; active: string; signups: string }[]>`
    WITH weeks AS (
      SELECT to_char(w, 'YYYY-MM-DD') AS week, w AS start, w + interval '7 days' AS stop
      FROM generate_series(
        date_trunc('week', ${nowIso}::timestamptz AT TIME ZONE ${tz}) - make_interval(weeks => ${weeks - 1}),
        date_trunc('week', ${nowIso}::timestamptz AT TIME ZONE ${tz}), interval '7 days') AS w),
    calls AS (
      SELECT s.user_id, s.started_at AT TIME ZONE ${tz} AS at, s.duration_minutes AS minutes
      FROM session_summaries s JOIN users u ON u.id = s.user_id WHERE ${real}),
    joined AS (
      SELECT u.id, u.created_at AT TIME ZONE ${tz} AS at FROM users u
      WHERE ${real} AND u.username IS NOT NULL AND u.password_hash IS NOT NULL)
    SELECT w.week,
      coalesce((SELECT sum(minutes) FROM calls c WHERE c.at >= w.start AND c.at < w.stop), 0) AS call_minutes,
      (SELECT count(*) FROM calls c WHERE c.at >= w.start AND c.at < w.stop) AS calls,
      (SELECT count(DISTINCT user_id) FROM calls c WHERE c.at >= w.start AND c.at < w.stop) AS active,
      (SELECT count(*) FROM joined j WHERE j.at >= w.start AND j.at < w.stop) AS signups
    FROM weeks w ORDER BY w.start`;

  const transcript = await sql<{ week: string; accepted: string; rejected: string }[]>`
    SELECT to_char(date_trunc('week', e.occurred_at AT TIME ZONE ${tz}), 'YYYY-MM-DD') AS week,
      count(*) FILTER (WHERE e.status = 'final') AS accepted,
      count(*) FILTER (WHERE e.status = 'rejected') AS rejected
    FROM conversation_events e JOIN users u ON u.id = e.user_id
    WHERE e.role = 'learner' AND ${real} GROUP BY 1`;
  const byWeek = new Map(transcript.map((r) => [r.week, r]));

  const [cohortRow] = await sql<{ n: string; d1: string; d7: string; within7: string }[]>`
    WITH cohort AS (
      SELECT u.id, (u.created_at AT TIME ZONE ${tz})::date AS day FROM users u
      WHERE ${real} AND u.username IS NOT NULL AND u.password_hash IS NOT NULL
        AND (u.created_at AT TIME ZONE ${tz})::date <= ((${nowIso}::timestamptz AT TIME ZONE ${tz})::date - 7)
        AND (u.created_at AT TIME ZONE ${tz})::date >= ((${nowIso}::timestamptz AT TIME ZONE ${tz})::date - 7 - 7 * ${weeks})),
    days AS (SELECT DISTINCT user_id, (started_at AT TIME ZONE ${tz})::date AS day FROM session_summaries)
    SELECT count(*) AS n,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM days d WHERE d.user_id = c.id AND d.day = c.day + 1)) AS d1,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM days d WHERE d.user_id = c.id AND d.day = c.day + 7)) AS d7,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM days d WHERE d.user_id = c.id AND d.day > c.day AND d.day <= c.day + 7)) AS within7
    FROM cohort c`;

  const review = await reviewHealth(sql, nowIso, real, exclude);

  const [queueRow] = await sql<{ learners: string; due: string; overdue: string; p50: string; p90: string }[]>`
    WITH active AS (
      SELECT DISTINCT s.user_id FROM session_summaries s JOIN users u ON u.id = s.user_id
      WHERE ${real} AND s.started_at > ${nowIso}::timestamptz - interval '14 days'),
    due AS (
      SELECT v.user_id, count(*) FILTER (WHERE v.due <= ${nowIso}::timestamptz AND v.state <> 0) AS due_now,
        count(*) FILTER (WHERE v.due <= ${nowIso}::timestamptz - interval '7 days' AND v.state <> 0) AS overdue
      FROM user_vocabulary v WHERE v.user_id IN (SELECT user_id FROM active) GROUP BY v.user_id)
    SELECT (SELECT count(*) FROM active) AS learners, coalesce(sum(due_now), 0) AS due, coalesce(sum(overdue), 0) AS overdue,
      coalesce(percentile_disc(0.5) WITHIN GROUP (ORDER BY due_now), 0) AS p50,
      coalesce(percentile_disc(0.9) WITHIN GROUP (ORDER BY due_now), 0) AS p90
    FROM due`;

  return {
    generatedAt: nowIso,
    timeZone: tz,
    weeks: weekRows.map((r) => {
      const t = byWeek.get(r.week);
      const total = n(t?.accepted) + n(t?.rejected);
      return {
        week: r.week, callMinutes: n(r.call_minutes), calls: n(r.calls), activeUsers: n(r.active), signups: n(r.signups),
        learnerTranscripts: total, rejectedShare: total ? n(t?.rejected) / total : null,
      };
    }),
    cohort: { n: n(cohortRow?.n), d1: n(cohortRow?.d1), d7: n(cohortRow?.d7), within7: n(cohortRow?.within7) },
    review,
    queue: { learnersActive14d: n(queueRow?.learners), dueNow: n(queueRow?.due), overdueOver7d: n(queueRow?.overdue), p50DuePerLearner: n(queueRow?.p50), p90DuePerLearner: n(queueRow?.p90) },
  };
}

async function reviewHealth(sql: postgres.Sql, nowIso: string, real: postgres.PendingQuery<postgres.Row[]>, exclude: string[]): Promise<ReviewHealth | null> {
  // The after-call review tables arrive with migration 0029; older databases have none.
  const [exists] = await sql<{ t: string | null }[]>`SELECT to_regclass('public.call_reviews')::text AS t`;
  if (!exists?.t) return null;
  const [h] = await sql<{ calls: string; reviewed: string; oldest: string | null }[]>`
    WITH speech AS (
      SELECT e.user_id, e.session_id, max(e.occurred_at) AS last FROM conversation_events e JOIN users u ON u.id = e.user_id
      WHERE e.role = 'learner' AND ${real} GROUP BY 1, 2
      HAVING max(e.occurred_at) < ${nowIso}::timestamptz - interval '30 minutes'),
    state AS (
      SELECT s.*, EXISTS (SELECT 1 FROM call_reviews r WHERE r.user_id = s.user_id AND r.session_id = s.session_id AND r.status <> 'error') AS reviewed
      FROM speech s)
    SELECT count(*) FILTER (WHERE last > ${nowIso}::timestamptz - interval '7 days') AS calls,
      count(*) FILTER (WHERE last > ${nowIso}::timestamptz - interval '7 days' AND reviewed) AS reviewed,
      extract(epoch FROM (${nowIso}::timestamptz - min(last) FILTER (WHERE NOT reviewed))) / 86400 AS oldest
    FROM state`;
  const [f] = await sql<{ failed: string }[]>`SELECT count(*) AS failed FROM call_reviews WHERE status = 'error'`;
  const [d] = await sql<{ turns: string; unusable: string; single: string; agreed: string; reheard: string; reconciled: string }[]>`
    SELECT coalesce(sum((digest->>'learnerTurns')::int), 0) AS turns,
      coalesce(sum((digest->'heard'->>'unusable')::int), 0) AS unusable, coalesce(sum((digest->'heard'->>'single')::int), 0) AS single,
      coalesce(sum((digest->'heard'->>'agreed')::int), 0) AS agreed, coalesce(sum((digest->'heard'->>'reheard')::int), 0) AS reheard,
      coalesce(sum((digest->'heard'->>'reconciled')::int), 0) AS reconciled
    FROM call_reviews r WHERE r.status <> 'error' AND NOT (r.user_id = ANY(${exclude}::text[])) AND r.user_id NOT LIKE 'demo-%'`;
  return {
    endedCallsWithSpeech7d: n(h?.calls), reviewed7d: n(h?.reviewed), failedMarkers: n(f?.failed),
    oldestUnreviewedDays: h?.oldest == null ? null : Math.round(Number(h.oldest) * 10) / 10,
    heardShares: d && n(d.turns) > 0
      ? { turns: n(d.turns), unusable: n(d.unusable), single: n(d.single), agreed: n(d.agreed), reheard: n(d.reheard), reconciled: n(d.reconciled) } : null,
  };
}

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');

/** Plain-text digest, safe to paste: counts and shares only. */
export function formatDigest(d: Digest): string {
  const lines: string[] = [`LingLang weekly digest (${d.timeZone}, generated ${d.generatedAt.slice(0, 16)}Z)`, ''];
  lines.push('North star: minutes in call per week (learner-speech minutes once calls report them)');
  lines.push('week        min  calls  active  signups  transcripts  rejected');
  for (const w of d.weeks) {
    lines.push(`${w.week}  ${String(w.callMinutes).padStart(4)}  ${String(w.calls).padStart(5)}  ${String(w.activeUsers).padStart(6)}  ${String(w.signups).padStart(7)}  ${String(w.learnerTranscripts).padStart(11)}  ${w.rejectedShare == null ? '    n/a' : pct(w.rejectedShare * 100, 100).padStart(8)}`);
  }
  const { cohort: c } = d;
  lines.push('', `Return (signed up 7+ days ago, n=${c.n}): D1 ${c.d1}/${c.n} (${pct(c.d1, c.n)}), D7 ${c.d7}/${c.n} (${pct(c.d7, c.n)}), any return within 7 days ${c.within7}/${c.n} (${pct(c.within7, c.n)})`);
  if (c.n < 20) lines.push(`  (small cohort: read as counts, not rates)`);
  if (d.review) {
    const r = d.review;
    lines.push('', `After-call review, last 7 days: ${r.reviewed7d}/${r.endedCallsWithSpeech7d} ended calls reviewed; ${r.failedMarkers} calls parked after a failure; oldest unreviewed call ${r.oldestUnreviewedDays ?? 'none'} days`);
    if (r.heardShares) {
      const h = r.heardShares;
      lines.push(`  how learner turns were heard (${h.turns} turns): unusable ${pct(h.unusable, h.turns)}, single source ${pct(h.single, h.turns)}, agreed ${pct(h.agreed, h.turns)}, re-heard ${pct(h.reheard, h.turns)}, reconciled ${pct(h.reconciled, h.turns)}`);
    }
  }
  const q = d.queue;
  lines.push('', `Review queue, ${q.learnersActive14d} learners active in 14 days: ${q.dueNow} words due now, ${q.overdueOver7d} overdue by a week; per learner p50 ${q.p50DuePerLearner}, p90 ${q.p90DuePerLearner}`);
  return lines.join('\n');
}

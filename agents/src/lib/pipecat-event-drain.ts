/**
 * Pipecat voice-turn drain: pipecat_events (durable inbox) -> processor -> SRS.
 *
 * PipecatEventInbox only records final turns. This worker is what turns them
 * into learning: each accepted learner turn is graded once by the same
 * runProcessor() the LiveKit tutor uses (text branch, transcript as the
 * known anchor), with the preceding tutor turn as context.
 *
 * Wiring only. Scoring maths (weights, decay, thresholds, FSRS) is untouched
 * and lives entirely inside runProcessor/updateSRSFromAnalysis.
 *
 * State machine per row (processing_status):
 *   pending ──claim──► claimed ──start──► processing ──► done
 *      ▲                  │                    │──► pending (retryable, attempts < max)
 *      └──lease expiry────┘                    └──► failed
 *   tutor rows: pending ──claim──► context (tutor text is context, never graded)
 *
 * Crash semantics (bad SRS data is worse than none):
 *   - `claimed` rows never reached the processor, so an expired lease returns
 *     them to `pending`.
 *   - `processing` rows may or may not have written SRS rows. An expired
 *     lease marks them `failed` ("interrupted") instead of re-grading them,
 *     so a crash can never double-apply a review.
 * Dedup: the (session_id, event_id) primary key is the identity; every state
 * transition is guarded on the expected prior state and claim owner, so two
 * drains (or a duplicate inbox delivery) cannot grade the same row twice.
 */
import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';

type Execute = (query: SQL) => PromiseLike<readonly Record<string, unknown>[]>;

export interface DrainTurn {
  sessionId: string;
  eventId: string;
  userId: string;
  language: string;
  text: string;
  attempts: number;
  /** Text of the most recent tutor turn in the same session before this one. */
  tutorContext: string | null;
}

/** What the drain needs back from a processor call. */
export interface DrainProcessorOutcome {
  /** false = analysis produced nothing, so no SRS write happened (safe to retry). */
  analyzed: boolean;
  srsUpdates: number;
  /** true when the SRS write itself failed part-way (never retried). */
  partialWrite: boolean;
  errors: string[];
}

export type DrainProcessor = (turn: DrainTurn) => Promise<DrainProcessorOutcome>;

export interface DrainOptions {
  batchSize?: number;
  maxAttempts?: number;
  /** A claim older than this is considered abandoned by a dead worker. */
  leaseSeconds?: number;
  /** Delay before a retryable failure becomes eligible again. */
  retryDelaySeconds?: number;
  workerId?: string;
}

export interface DrainBatchResult {
  claimed: number;
  done: number;
  retried: number;
  failed: number;
  context: number;
  recovered: { requeued: number; interrupted: number };
}

/** Idempotent columns the drain needs on top of pipecat-session-schema.sql. */
export const DRAIN_SCHEMA_SQL = `
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS last_error text;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS claimed_by text;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS processed_at timestamptz;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS srs_updates integer;
CREATE INDEX IF NOT EXISTS pipecat_events_inflight ON pipecat_events(claimed_at)
  WHERE processing_status IN ('claimed','processing');
`;

export class PipecatEventDrain {
  readonly workerId: string;
  private batchSize: number;
  private maxAttempts: number;
  private leaseSeconds: number;
  private retryDelaySeconds: number;

  constructor(
    private execute: Execute,
    private processor: DrainProcessor,
    opts: DrainOptions = {},
  ) {
    this.workerId = opts.workerId ?? `drain-${process.pid}-${randomUUID().slice(0, 8)}`;
    this.batchSize = opts.batchSize ?? 8;
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.leaseSeconds = opts.leaseSeconds ?? 300;
    this.retryDelaySeconds = opts.retryDelaySeconds ?? 30;
  }

  /** Return abandoned claims to the queue; fail abandoned in-flight grading. */
  async recover(): Promise<{ requeued: number; interrupted: number }> {
    const lease = this.leaseSeconds;
    const requeued = await this.execute(sql`UPDATE pipecat_events
      SET processing_status='pending', claimed_by=NULL, claimed_at=NULL
      WHERE processing_status='claimed' AND claimed_at < NOW() - make_interval(secs => ${lease})
      RETURNING event_id`);
    const interrupted = await this.execute(sql`UPDATE pipecat_events
      SET processing_status='failed', processed_at=NOW(),
          last_error='interrupted while grading; not retried to avoid double-applying a review'
      WHERE processing_status='processing' AND claimed_at < NOW() - make_interval(secs => ${lease})
      RETURNING event_id`);
    return { requeued: requeued.length, interrupted: interrupted.length };
  }

  /** Claim one batch atomically. Tutor rows become `context` immediately. */
  private async claim(): Promise<Record<string, unknown>[]> {
    const rows = await this.execute(sql`WITH picked AS (
        SELECT session_id, event_id FROM pipecat_events
        WHERE processing_status='pending' AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
        ORDER BY accepted_at, event_id
        LIMIT ${this.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE pipecat_events e
      SET processing_status = CASE WHEN e.payload->>'role'='learner' THEN 'claimed' ELSE 'context' END,
          claimed_by=${this.workerId}, claimed_at=NOW(),
          processed_at = CASE WHEN e.payload->>'role'='learner' THEN NULL ELSE NOW() END
      FROM picked
      WHERE e.session_id=picked.session_id AND e.event_id=picked.event_id
      RETURNING e.session_id, e.event_id, e.user_id, e.language, e.payload, e.attempts,
                e.accepted_at, e.processing_status`);
    return [...rows].sort(
      (a, b) =>
        new Date(String(a.accepted_at)).getTime() - new Date(String(b.accepted_at)).getTime(),
    );
  }

  private async tutorContext(sessionId: string, eventId: string): Promise<string | null> {
    // Most recent tutor turn before this learner turn. Ordered by the worker's
    // own occurredAt (same clock as the learner event), accepted_at as tiebreak.
    const rows = await this.execute(sql`SELECT t.payload->>'text' AS text
      FROM pipecat_events t, pipecat_events l
      WHERE l.session_id=${sessionId} AND l.event_id=${eventId}
        AND t.session_id=l.session_id AND t.payload->>'role'='tutor'
        AND ((t.payload->>'occurredAt')::timestamptz, t.accepted_at)
            < ((l.payload->>'occurredAt')::timestamptz, l.accepted_at)
      ORDER BY (t.payload->>'occurredAt')::timestamptz DESC, t.accepted_at DESC
      LIMIT 1`);
    const text = rows[0]?.text;
    return typeof text === 'string' && text.trim() ? text : null;
  }

  private async finish(
    row: Record<string, unknown>,
    status: 'done' | 'failed' | 'pending',
    error: string | null,
    srsUpdates: number | null,
  ): Promise<void> {
    const retry = status === 'pending';
    await this.execute(sql`UPDATE pipecat_events SET
        processing_status=${status},
        last_error=${error},
        srs_updates=${srsUpdates},
        processed_at = ${retry ? null : sql`NOW()`},
        next_attempt_at = ${retry ? sql`NOW() + make_interval(secs => ${this.retryDelaySeconds})` : null},
        claimed_by = ${retry ? null : this.workerId},
        claimed_at = ${retry ? null : sql`claimed_at`}
      WHERE session_id=${String(row.session_id)} AND event_id=${String(row.event_id)}
        AND processing_status='processing' AND claimed_by=${this.workerId}`);
  }

  /** Recover, claim one batch, grade every learner row in it. */
  async runOnce(): Promise<DrainBatchResult> {
    const recovered = await this.recover();
    const rows = await this.claim();
    const result: DrainBatchResult = {
      claimed: rows.length,
      done: 0,
      retried: 0,
      failed: 0,
      context: 0,
      recovered,
    };
    for (const row of rows) {
      if (row.processing_status === 'context') {
        result.context++;
        continue;
      }
      const sessionId = String(row.session_id);
      const eventId = String(row.event_id);
      // Guarded start: only the claim owner moves claimed -> processing.
      const started = await this.execute(sql`UPDATE pipecat_events
        SET processing_status='processing', attempts=attempts+1, claimed_at=NOW()
        WHERE session_id=${sessionId} AND event_id=${eventId}
          AND processing_status='claimed' AND claimed_by=${this.workerId}
        RETURNING attempts`);
      if (!started[0]) continue;
      const attempts = Number(started[0].attempts);
      const payload = (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload) as {
        text?: unknown;
      };
      const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
      if (!text) {
        await this.finish(row, 'failed', 'empty learner text', null);
        result.failed++;
        continue;
      }
      let outcome: DrainProcessorOutcome;
      try {
        outcome = await this.processor({
          sessionId,
          eventId,
          userId: String(row.user_id),
          language: String(row.language),
          text,
          attempts,
          tutorContext: await this.tutorContext(sessionId, eventId),
        });
      } catch (err) {
        // runProcessor catches its own SRS-write errors, so a throw means the
        // analysis never completed: no SRS write, retry is safe.
        outcome = { analyzed: false, srsUpdates: 0, partialWrite: false, errors: [String(err)] };
      }
      const error = outcome.errors.length ? outcome.errors.join('; ').slice(0, 2000) : null;
      if (outcome.partialWrite) {
        await this.finish(row, 'failed', error ?? 'partial SRS write', outcome.srsUpdates);
        result.failed++;
      } else if (outcome.analyzed) {
        await this.finish(row, 'done', error, outcome.srsUpdates);
        result.done++;
      } else if (attempts < this.maxAttempts) {
        await this.finish(row, 'pending', error ?? 'analysis failed', null);
        result.retried++;
      } else {
        await this.finish(row, 'failed', error ?? 'analysis failed', null);
        result.failed++;
      }
    }
    return result;
  }
}

/** Interval loop around runOnce; one batch at a time, never overlapping. */
export function startPipecatEventDrain(
  drain: PipecatEventDrain,
  opts: { intervalMs?: number; log?: (msg: string) => void } = {},
): { stop: () => Promise<void>; kick: () => void } {
  const intervalMs = opts.intervalMs ?? 2000;
  const log = opts.log ?? ((m: string) => console.log(m));
  let stopped = false;
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  const tick = () => {
    if (stopped || running) return;
    running = (async () => {
      try {
        // Drain until a batch comes back empty, then wait for the next tick.
        for (;;) {
          const r = await drain.runOnce();
          if (r.claimed || r.recovered.requeued || r.recovered.interrupted) {
            log(
              `[PipecatDrain] claimed=${r.claimed} done=${r.done} retried=${r.retried} failed=${r.failed} context=${r.context} requeued=${r.recovered.requeued} interrupted=${r.recovered.interrupted}`,
            );
          }
          if (!r.claimed || stopped) break;
        }
      } catch (err) {
        log(`[PipecatDrain] batch error: ${String(err).slice(0, 300)}`);
      } finally {
        running = null;
      }
    })();
  };
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return {
    kick: tick,
    stop: async () => {
      stopped = true;
      if (timer) clearInterval(timer);
      await running;
    },
  };
}

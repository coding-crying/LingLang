// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * Postgres reads and writes for the after-call review (drizzle/0029).
 * Takes a `postgres` handle so tests can pass a transaction.
 */
import type postgres from 'postgres';
import { contrastProblem, isContrast, REVIEW_CONTRACT_VERSION } from './contract.js';
import type { SessionDigest } from './digest.js';
import type { ObservationRow, PatternKnowledge, WordKnowledge } from './project.js';
import type { CallTurn, RawEvent } from './types.js';

export type ReviewStatus = 'ok' | 'partial' | 'empty' | 'error';

export interface LoadedCall {
  previousReviewId?: string | null;
  userId: string;
  sessionId: string;
  language: string;
  /** Archived events of this session in other languages, left out of the review. */
  otherLanguageEvents: number;
  nativeLanguage: string;
  events: RawEvent[];
}

/** A failed review is not retried for this long. */
export const RETRY_AFTER_HOURS = 6;

export class ReviewStore {
  constructor(private readonly sql: postgres.Sql | postgres.TransactionSql, private readonly betaOnly = false) {}

  /**
   * The one call named by `sessionIdLike`: an exact archived session id, else the one id that
   * contains it as a fragment. `userId` pins the owner when the same id was archived for two
   * users. Null when nothing matches, or the match is ambiguous between sessions.
   *
   * A call that switched language mid-way is one call, not several: it is reviewed in the
   * language the learner spoke most (latest on a tie) and `otherLanguageEvents` says how much
   * was left out. (Before 2026-11-24 such calls matched two or three rows and were rejected as
   * ambiguous, and, retried forever, starved the backlog.)
   */
  async loadCall(sessionIdLike: string, userIdFilter: string | null = null): Promise<LoadedCall | null> {
    const fragment = `%${sessionIdLike.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    let sessions = await this.sql<{ user_id: string; session_id: string }[]>`
      SELECT DISTINCT user_id, session_id FROM conversation_events
      WHERE session_id = ${sessionIdLike} AND (${userIdFilter}::text IS NULL OR user_id = ${userIdFilter}) LIMIT 2`;
    if (this.betaOnly) {
      if (!userIdFilter || sessions.length !== 1) return null;
      const bad = await this.sql`SELECT 1 FROM conversation_events WHERE session_id=${sessionIdLike}
        AND user_id=${userIdFilter} AND payload->>'reviewLane' IS DISTINCT FROM 'beta-learning-v1' LIMIT 1`;
      if (bad.length) return null;
    }
    if (sessions.length === 0) {
      sessions = await this.sql<{ user_id: string; session_id: string }[]>`
        SELECT DISTINCT user_id, session_id FROM conversation_events
        WHERE session_id LIKE ${fragment} AND (${userIdFilter}::text IS NULL OR user_id = ${userIdFilter}) LIMIT 2`;
    }
    if (sessions.length !== 1) return null;
    const { user_id: userId, session_id: sessionId } = sessions[0]!;
    const [previous] = await this.sql`SELECT id FROM call_reviews WHERE user_id = ${userId}
      AND session_id = ${sessionId} AND contract_version = ${REVIEW_CONTRACT_VERSION}`;
    const languages = await this.sql<{ language: string }[]>`
      SELECT language FROM conversation_events WHERE user_id = ${userId} AND session_id = ${sessionId}
      GROUP BY language ORDER BY count(*) FILTER (WHERE role = 'learner') DESC, max(occurred_at) DESC, language LIMIT 1`;
    const language = languages[0]?.language;
    if (!language) return null;
    const [other] = await this.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM conversation_events WHERE user_id = ${userId} AND session_id = ${sessionId} AND language <> ${language}`;
    const [user] = await this.sql<{ native_language: string | null }[]>`SELECT native_language FROM users WHERE id = ${userId}`;
    const rows = await this.sql<{ seq: string; role: string; status: string; turn_id: string; occurred_at: Date; payload: { provisionalCaption?: boolean; singleCaptionClaim?: boolean; text?: string; source?: string; interrupted?: boolean | null } }[]>`
      SELECT seq::text, role, status, turn_id, occurred_at, payload FROM conversation_events
      WHERE user_id = ${userId} AND session_id = ${sessionId} AND language = ${language} ORDER BY seq`;
    return {
      previousReviewId: previous?.id ?? null,
      userId,
      sessionId,
      language,
      otherLanguageEvents: other?.n ?? 0,
      nativeLanguage: user?.native_language || 'en',
      events: rows
        .filter((row) => row.role === 'tutor' || row.role === 'learner')
        .map((row) => ({
          seq: Number(row.seq),
          role: row.role as RawEvent['role'],
          status: row.status,
          turnId: row.turn_id,
          text: row.payload.text ?? '',
          source: row.payload.source ?? '',
          ...(row.payload.provisionalCaption === true ? { provisionalCaption: true } : {}),
          ...(row.payload.singleCaptionClaim === true ? { singleCaptionClaim: true } : {}),
          occurredAt: row.occurred_at.toISOString(),
          interrupted: row.payload.interrupted ?? null,
        })),
    };
  }

  /** Never hold a transaction during inference. Serialize the short publish and
   * reproject phase across sessions sharing the same learner's derived rows. */
  async publish(call: LoadedCall, write: (store: ReviewStore) => Promise<string>): Promise<string> {
    const commit = async (tx: postgres.TransactionSql) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${call.userId}, 0))`;
      const store = new ReviewStore(tx, this.betaOnly);
      const current = await store.loadCall(call.sessionId, call.userId);
      if (JSON.stringify(current) !== JSON.stringify(call)) throw new Error('Stale review');
      return write(store);
    };
    return 'begin' in this.sql ? this.sql.begin(commit) : commit(this.sql);
  }

  /** Store one call's review, replacing any earlier review of that call under this contract. */
  async saveReview(input: {
    userId: string;
    sessionId: string;
    language: string;
    status: ReviewStatus;
    model: string | null;
    digest: SessionDigest;
    turns: CallTurn[];
    observations: ObservationRow[];
  }): Promise<string> {
    const run = async (tx: postgres.Sql | postgres.TransactionSql) => {
      await tx`DELETE FROM call_reviews WHERE user_id = ${input.userId} AND session_id = ${input.sessionId} AND contract_version = ${REVIEW_CONTRACT_VERSION}`;
      const [review] = await tx<{ id: string }[]>`
        INSERT INTO call_reviews (user_id, session_id, language, status, contract_version, model, digest, turn_count)
        VALUES (${input.userId}, ${input.sessionId}, ${input.language}, ${input.status}, ${REVIEW_CONTRACT_VERSION}, ${input.model},
          ${tx.json(input.digest as any)}, ${input.turns.length})
        RETURNING id`;
      for (const turn of input.turns) {
        await tx`INSERT INTO call_review_turns (review_id, turn_id, role, heard, text, sources, occurred_at)
          VALUES (${review!.id}, ${turn.id}, ${turn.role}, ${turn.heard ?? null}, ${turn.text},
            ${turn.sources ? tx.json(turn.sources as any) : null}, ${turn.occurredAt}::timestamptz)
          ON CONFLICT (review_id, turn_id) DO NOTHING`;
      }
      for (const o of input.observations) {
        await tx`INSERT INTO call_review_observations
          (review_id, turn_id, lemma, form, language, kind, assistance, outcome, error_domain, pattern, ambiguity, evidence, heard, occurred_at)
          VALUES (${review!.id}, ${o.turnId}, ${o.lemma}, ${o.form}, ${o.language}, ${o.kind}, ${o.assistance}, ${o.outcome},
            ${o.errorDomain}, ${o.pattern}, ${o.ambiguity}, ${tx.json(o.evidence as any)}, ${o.heard}, ${o.occurredAt}::timestamptz)`;
      }
      return review!.id;
    };
    return 'begin' in this.sql ? ((await this.sql.begin(run)) as string) : run(this.sql);
  }

  async isCurrentReview(scope: import('../knowledge/evidence.js').ReviewScope): Promise<boolean> {
    const rows = await this.sql`SELECT 1 FROM call_reviews r
      WHERE r.id = ${scope.reviewId} AND r.user_id = ${scope.userId}
        AND r.session_id = ${scope.sessionId} AND r.language = ${scope.language}
        AND r.contract_version = ${REVIEW_CONTRACT_VERSION} AND r.status = 'ok'
        AND EXISTS (SELECT 1 FROM conversation_events e WHERE e.user_id = r.user_id
          AND e.session_id = r.session_id AND e.language = r.language)`;
    return rows.length === 1;
  }

  /** Every stored observation for a learner and language, from the current contract's reviews. */
  async allObservations(userId: string, language: string): Promise<ObservationRow[]> {
    const rows = await this.sql<any[]>`
      SELECT o.*, r.session_id, r.status, t.sources, t.heard AS turn_heard
      FROM call_review_observations o JOIN call_reviews r ON r.id = o.review_id
      LEFT JOIN call_review_turns t ON t.review_id = o.review_id AND t.turn_id = o.turn_id
        AND t.role = 'learner' AND (o.error_domain = 'interference' OR o.pattern LIKE 'interference.%')
      WHERE r.user_id = ${userId} AND r.language = ${language} AND r.contract_version = ${REVIEW_CONTRACT_VERSION}
      ORDER BY o.occurred_at, o.id`;
    // Historical reviews predate the span check. Recheck on every rebuild.
    return rows.map((row): ObservationRow => ({
      lemma: row.lemma, form: row.form, language: row.language, kind: row.kind, assistance: row.assistance, outcome: row.outcome,
      errorDomain: row.error_domain, pattern: row.pattern, ambiguity: row.ambiguity, evidence: row.evidence,
      sessionId: row.session_id, turnId: row.turn_id, occurredAt: (row.occurred_at as Date).toISOString(), heard: row.heard,
    })).filter((o, i) => !isContrast(o) || (rows[i].status === 'ok' && rows[i].turn_heard === o.heard &&
      !contrastProblem(o, o.turnId, o.heard, rows[i].sources)));
  }

  /** Replace a learner's derived record for one language. */
  async replaceKnowledge(userId: string, language: string, words: WordKnowledge[], patterns: PatternKnowledge[]): Promise<void> {
    const run = async (tx: postgres.Sql | postgres.TransactionSql) => {
      await tx`DELETE FROM word_knowledge WHERE user_id = ${userId} AND language = ${language}`;
      await tx`DELETE FROM pattern_knowledge WHERE user_id = ${userId} AND language = ${language}`;
      for (const word of words) {
        await tx`INSERT INTO word_knowledge (user_id, language, lemma, stage, data)
          VALUES (${userId}, ${language}, ${word.lemma}, ${word.stage}, ${tx.json(word as any)})`;
      }
      for (const pattern of patterns) {
        await tx`INSERT INTO pattern_knowledge (user_id, language, pattern, attempts, successes, data)
          VALUES (${userId}, ${language}, ${pattern.pattern}, ${pattern.attempts}, ${pattern.successes}, ${tx.json({ ...pattern, spanChecked: true } as any)})`;
      }
    };
    if ('begin' in this.sql) await this.sql.begin(run);
    else await run(this.sql);
  }

  /**
   * Archived calls with learner speech, quiet for `quietMinutes` (so not in progress), and no
   * review under this contract; newest first. A call whose last attempt failed is skipped for
   * `RETRY_AFTER_HOURS`, so one bad call cannot occupy every slot of a batch.
   */
  async unreviewedCalls(userId: string | null, limit: number, quietMinutes = 0): Promise<{ userId: string; sessionId: string }[]> {
    const rows = await this.sql<{ user_id: string; session_id: string }[]>`
      SELECT e.user_id, e.session_id, max(e.occurred_at) AS last FROM conversation_events e
      WHERE e.role = 'learner' AND (${userId}::text IS NULL OR e.user_id = ${userId})
        AND e.user_id NOT LIKE 'demo-%' -- anonymous demo visitors are never reviewed
        AND NOT EXISTS (SELECT 1 FROM call_reviews r WHERE r.user_id = e.user_id AND r.session_id = e.session_id
          AND r.contract_version = ${REVIEW_CONTRACT_VERSION}
          AND (r.status <> 'error' OR r.updated_at > now() - make_interval(hours => ${RETRY_AFTER_HOURS})))
      GROUP BY e.user_id, e.session_id HAVING max(e.occurred_at) <= now() - make_interval(mins => ${quietMinutes})
        AND (NOT ${this.betaOnly}::boolean OR NOT EXISTS (SELECT 1 FROM conversation_events x
          WHERE x.user_id=e.user_id AND x.session_id=e.session_id
            AND x.payload->>'reviewLane' IS DISTINCT FROM 'beta-learning-v1'))
      ORDER BY last DESC LIMIT ${limit}`;
    return rows.map((row) => ({ userId: row.user_id, sessionId: row.session_id }));
  }

  async unreviewedSessions(userId: string | null, limit: number, quietMinutes = 0): Promise<string[]> {
    return (await this.unreviewedCalls(userId, limit, quietMinutes)).map((call) => call.sessionId);
  }

  /** Remember that reviewing this call failed, so the next batches move on (retried after RETRY_AFTER_HOURS). */
  async recordFailure(userId: string, sessionId: string, error: unknown): Promise<void> {
    const digest = { error: String(error).slice(0, 200) };
    await this.sql`
      INSERT INTO call_reviews (user_id, session_id, language, status, contract_version, model, digest, turn_count)
      VALUES (${userId}, ${sessionId}, 'und', 'error', ${REVIEW_CONTRACT_VERSION}, null, ${this.sql.json(digest)}, 0)
      ON CONFLICT (user_id, session_id, contract_version) DO UPDATE
        SET updated_at = now(), digest = EXCLUDED.digest WHERE call_reviews.status = 'error'`;
  }
}

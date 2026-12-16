// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * The learner record across calls, for the tutor and for the learner.
 *
 * Source: the after-call review (lib/review/*, drizzle/0029). Each ended call
 * is re-read from the settled transcript, every lesson-language word gets an
 * observation (produced alone, produced with help, failed, grammar slip), and
 * word_knowledge / pattern_knowledge are rebuilt from all observations. This
 * module only reads those projections and condenses them.
 *
 * What it adds over the live SRS ledger (learner-view.ts): grammar that keeps
 * going wrong across calls, and the difference between words the learner says
 * on their own and words they have only ever said after being given them.
 * Before 2026-12-07 neither reached the tutor; the live processor's grammar
 * notes last one turn and the "next time" hint holds three items.
 *
 * Read-only and best-effort: a failed read is "no record", never an error in
 * the call.
 */
import { sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { REVIEW_CONTRACT_VERSION } from './review/contract.js';
import { patternLabel } from './review/patterns.js';

/** A pattern recurs when it slipped in at least this many calls ... */
export const RECURRING_CALLS = 2;
/** ... or this many times overall. */
export const RECURRING_SLIPS = 3;
/** Patterns not seen for this long are history, not current trouble. */
export const PATTERN_WINDOW_DAYS = 60;
/** "Said on their own" needs this many separate calls. */
export const OWN_WORD_CALLS = 2;
const MAX_PATTERNS = 3;
const MAX_WORDS = 5;
const EXAMPLE_WORDS = 8;

export interface RecordWord {
  lemma: string;
  stage: 'met' | 'assisted' | 'unaided' | 'automatic';
  unaidedCalls: number;
  /** Absent on rows projected before 2026-12-07; treated as unaidedCalls. */
  soloCalls?: number;
  unaidedSuccesses: number;
  assistedSuccesses: number;
  retrievalFailures: number;
  failures: Record<string, number>;
  lastOutcome: string;
  lastSeen: string;
}

export interface RecordPattern {
  successes?: number;
  slipCalls?: number;
  lastSlip?: { quote: string; sessionId: string; occurredAt: string };
  pattern: string;
  attempts: number;
  /** Absent on rows projected before 2026-12-07. */
  calls?: number;
  examples: { quote: string; sessionId: string; occurredAt: string }[];
  lastSeen: string;
}

export interface TroublePattern {
  tag: string;
  label: string;
  slips: number;
  calls: number;
  lastSeen: string;
  /** The learner's own words from the latest slip, capped. */
  example: string | null;
}

export interface LearnerRecord {
  reviewedCalls: number;
  lastReviewedAt: string | null;
  words: {
    /** Words the review has seen the learner use or meet. */
    total: number;
    /** Said without help in OWN_WORD_CALLS+ separate calls. */
    own: number;
    /** Of those, confirmed by two transcripts (stage unaided/automatic). */
    confirmed: number;
    /** Produced, but only ever with the tutor's help. */
    helpedOnly: number;
  };
  troublePatterns: TroublePattern[];
  /** Most recent words they have only said with help: give them the first go. */
  helpedWords: string[];
  /** Most recent words they reached for and could not produce. */
  stuckWords: string[];
}

const solo = (w: RecordWord) => w.soloCalls ?? w.unaidedCalls;
const daysAgo = (iso: string, now: Date) => (now.getTime() - Date.parse(iso)) / 86_400_000;
const byRecent = (a: { lastSeen: string }, b: { lastSeen: string }) => b.lastSeen.localeCompare(a.lastSeen);

/** Pure: condense the projections. `now` is injectable for tests. */
export function summarizeLearnerRecord(
  input: { reviewedCalls: number; lastReviewedAt: string | null; words: RecordWord[]; patterns: RecordPattern[] },
  now: Date = new Date(),
): LearnerRecord {
  const words = input.words;
  const produced = (w: RecordWord) => w.unaidedSuccesses + w.assistedSuccesses > 0;
  const helpedOnly = words.filter((w) => produced(w) && solo(w) === 0);
  const stuck = words.filter((w) => w.lastOutcome === 'failed' && (w.retrievalFailures > 0 || Object.keys(w.failures).length > 0));

  const troublePatterns = input.patterns
    .filter((p) => p.attempts > (p.successes ?? 0) &&
      daysAgo(p.lastSlip?.occurredAt ?? p.lastSeen, now) <= PATTERN_WINDOW_DAYS)
    .map((p) => {
      // Pre-extension rows only recorded slips. Never cite a mixed example as a mistake.
      const calls = p.slipCalls ?? (p.successes ? 0 : p.calls ?? new Set(p.examples.map((e) => e.sessionId)).size);
      const latest = (p.lastSlip ?? (p.successes ? undefined : p.examples.at(-1)))?.quote?.trim() ?? '';
      // Capped in characters and in words: it is quoted inside the tutor's prompt.
      const words = latest.split(/\s+/);
      const clipped = words.length > EXAMPLE_WORDS ? `${words.slice(0, EXAMPLE_WORDS).join(' ')}...` : latest;
      return {
        tag: p.pattern,
        label: patternLabel(p.pattern),
        slips: p.attempts - (p.successes ?? 0),
        calls,
        lastSeen: p.lastSlip?.occurredAt ?? p.lastSeen,
        example: clipped ? (clipped.length > 60 ? `${clipped.slice(0, 57)}...` : clipped) : null,
      };
    })
    .filter((p) => p.calls >= RECURRING_CALLS || p.slips >= RECURRING_SLIPS)
    .sort((a, b) => b.calls - a.calls || b.slips - a.slips || b.lastSeen.localeCompare(a.lastSeen))
    .slice(0, MAX_PATTERNS);

  return {
    reviewedCalls: input.reviewedCalls,
    lastReviewedAt: input.lastReviewedAt,
    words: {
      total: words.length,
      own: words.filter((w) => solo(w) >= OWN_WORD_CALLS).length,
      confirmed: words.filter((w) => w.stage === 'unaided' || w.stage === 'automatic').length,
      helpedOnly: helpedOnly.length,
    },
    troublePatterns,
    helpedWords: [...helpedOnly].sort(byRecent).slice(0, MAX_WORDS).map((w) => w.lemma),
    stuckWords: [...stuck].sort(byRecent).slice(0, MAX_WORDS).map((w) => w.lemma),
  };
}

function rows(result: unknown): Record<string, unknown>[] {
  const value = result as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
  return Array.isArray(value) ? value : (value.rows ?? []);
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);

/** Null when the review has no record for this learner and language yet, or the read fails. */
export async function readLearnerRecord(userId: string, language: string): Promise<LearnerRecord | null> {
  try {
    const [calls, wordRows, patternRows] = await Promise.all([
      db.execute(sql`
        SELECT count(*)::int AS n, max(created_at) AS latest FROM call_reviews
        WHERE user_id = ${userId} AND language = ${language} AND status IN ('ok', 'partial')
          AND contract_version = ${REVIEW_CONTRACT_VERSION}`),
      db.execute(sql`SELECT stage, data FROM word_knowledge WHERE user_id = ${userId} AND language = ${language}`),
      db.execute(sql`SELECT data FROM pattern_knowledge WHERE user_id = ${userId} AND language = ${language}`),
    ]);
    const [c] = rows(calls);
    const reviewedCalls = Number(c?.n ?? 0);
    if (!reviewedCalls) return null;
    const words = rows(wordRows).flatMap((r) => {
      const d = (r.data ?? {}) as Partial<RecordWord>;
      if (typeof d.lemma !== 'string' || typeof d.lastSeen !== 'string') return [];
      return [{
        lemma: d.lemma,
        stage: (r.stage as RecordWord['stage']) ?? 'met',
        unaidedCalls: Number(d.unaidedCalls ?? 0),
        ...(d.soloCalls !== undefined ? { soloCalls: Number(d.soloCalls) } : {}),
        unaidedSuccesses: Number(d.unaidedSuccesses ?? 0),
        assistedSuccesses: Number(d.assistedSuccesses ?? 0),
        retrievalFailures: Number(d.retrievalFailures ?? 0),
        failures: d.failures ?? {},
        lastOutcome: String(d.lastOutcome ?? ''),
        lastSeen: d.lastSeen,
      }];
    });
    const patterns = rows(patternRows).flatMap((r) => {
      const d = (r.data ?? {}) as Partial<RecordPattern> & { spanChecked?: boolean };
      if (typeof d.pattern !== 'string' || typeof d.lastSeen !== 'string') return [];
      // Pre-check aggregates have no evidence spans. Wait for a review rebuild.
      if (d.pattern.startsWith('interference.') && d.spanChecked !== true) return [];
      return [{
        pattern: d.pattern,
        attempts: Number(d.attempts ?? 0),
        successes: Number(d.successes ?? 0),
        ...(d.slipCalls !== undefined ? { slipCalls: Number(d.slipCalls) } : {}),
        ...(d.lastSlip ? { lastSlip: d.lastSlip } : {}),
        ...(d.calls !== undefined ? { calls: Number(d.calls) } : {}),
        examples: Array.isArray(d.examples) ? d.examples : [],
        lastSeen: d.lastSeen,
      }];
    });
    return summarizeLearnerRecord({ reviewedCalls, lastReviewedAt: iso(c?.latest), words, patterns });
  } catch (error) {
    console.warn('[LearnerRecord] read failed:', String(error).slice(0, 160));
    return null;
  }
}

/**
 * The tutor's line: conditional, factual, short. Lives in the session-stable
 * core of the prompt (it changes only between calls). '' when there is
 * nothing worth saying. Phrased as background, not a lesson plan: the
 * local realtime model's audio attention is fragile to directive blocks
 * (see base.ts lessonCard).
 */
export function formatLearnerRecordLine(record: LearnerRecord | null | undefined): string {
  if (!record || !record.reviewedCalls) return '';
  const parts: string[] = [];
  const [top, second] = record.troublePatterns;
  if (top) {
    const example = top.example ? `, e.g. "${top.example}"` : '';
    const also = second ? `; also ${second.label}` : '';
    parts.push(`they keep slipping on ${top.label} (${top.slips} times in ${top.calls} calls${example})${also}. Model the right form if it comes up.`);
  }
  if (record.helpedWords.length) {
    parts.push(`They have only said ${record.helpedWords.slice(0, 4).join(', ')} after you supplied them; when one fits, let them say it first.`);
  }
  if (!parts.length) return '';
  return `From past calls: ${parts.join(' ')}`;
}

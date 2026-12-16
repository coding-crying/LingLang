// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * The learner record: what a learner can do with each word and each grammar
 * pattern, derived from the review's observations. Pure, so the record can be
 * rebuilt from stored observations whenever these rules improve.
 *
 * Stage (thesis: declarative, procedural, automatic; first thresholds, to be
 * tuned on real data):
 *   met        heard or introduced, never produced
 *   assisted   produced, but only with the tutor's help, or in fewer than two calls
 *   unaided    produced without help in at least 2 separate calls
 *   automatic  produced without help in 5 or more calls, with no failure in the
 *              last 3 calls where the word came up
 */
import { canShowConstruction, isContrast, type ReviewObservation } from './contract.js';
import type { Heard } from './types.js';

export type Stage = 'met' | 'assisted' | 'unaided' | 'automatic';
export const UNAIDED_CALLS = 2;
export const AUTOMATIC_CALLS = 5;
const RECENT_CALLS = 3;
const EXAMPLES = 3;

export interface ObservationRow extends ReviewObservation {
  sessionId: string;
  turnId: string;
  occurredAt: string;
  heard: Heard;
}

export interface WordKnowledge {
  lemma: string;
  language: string;
  stage: Stage;
  unaidedSuccesses: number;
  assistedSuccesses: number;
  /** Distinct calls with an unaided success. */
  unaidedCalls: number;
  /**
   * Distinct calls where the learner produced the word without help, however
   * many transcripts heard it (2026-12-07). Weaker than unaidedCalls: most
   * turns are heard by one transcript only, so the strict count stays near
   * zero for nearly every word. Never moves the stage; the tutor uses it to
   * tell "said it on their own" from "only ever said it after being given it".
   */
  soloCalls: number;
  /** Failed productions by error domain. */
  failures: Record<string, number>;
  retrievalFailures: number;
  /** Forms the learner produced successfully, with counts. */
  forms: Record<string, number>;
  lastOutcome: string;
  firstSeen: string;
  lastSeen: string;
}

export interface PatternKnowledge {
  slipCalls?: number;
  lastSlip?: { quote: string; sessionId: string; occurredAt: string };
  pattern: string;
  language: string;
  attempts: number;
  successes: number;
  examples: { quote: string; sessionId: string; occurredAt: string }[];
  /** Distinct calls with an attempt (2026-12-07). */
  calls: number;
  firstSeen: string;
  lastSeen: string;
}

const inOrder = (rows: ObservationRow[]) =>
  [...rows].sort(
    (a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.sessionId.localeCompare(b.sessionId) || a.turnId.localeCompare(b.turnId),
  );
const key = (language: string, name: string) => `${language}\u0000${name.normalize('NFKC').toLowerCase().trim()}`;

/** Unaided only when both transcripts (or the re-hearing) back the words and the tutor had not supplied them. */
const isUnaided = (row: ObservationRow) => row.assistance === 'none' && (row.heard === 'agreed' || row.heard === 'reheard');

export function projectWords(rows: ObservationRow[]): WordKnowledge[] {
  const groups = new Map<string, ObservationRow[]>();
  for (const row of inOrder(rows)) {
    const k = key(row.language, row.lemma);
    const wordRow = row.errorDomain === 'grammar' && row.outcome === 'failed'
      ? { ...row, outcome: 'indeterminate' as const } : row;
    groups.set(k, [...(groups.get(k) ?? []), wordRow]);
  }
  const words: WordKnowledge[] = [];
  for (const group of groups.values()) {
    const word: WordKnowledge = {
      lemma: group[0]!.lemma.normalize('NFKC').toLowerCase().trim(),
      language: group[0]!.language,
      stage: 'met',
      unaidedSuccesses: 0,
      assistedSuccesses: 0,
      unaidedCalls: 0,
      soloCalls: 0,
      failures: {},
      retrievalFailures: 0,
      forms: {},
      lastOutcome: (group.filter((row) => row.kind === 'production').at(-1) ?? group.at(-1)!).outcome,
      firstSeen: group[0]!.occurredAt,
      lastSeen: group.at(-1)!.occurredAt,
    };
    const unaidedCalls = new Set<string>();
    const soloCalls = new Set<string>();
    const callFailed = new Map<string, boolean>();
    for (const row of group) {
      if (!callFailed.has(row.sessionId)) callFailed.set(row.sessionId, false);
      if (row.kind !== 'production') continue;
      if (row.outcome === 'succeeded') {
        word.forms[row.form] = (word.forms[row.form] ?? 0) + 1;
        if (row.assistance === 'none' && row.heard !== 'unusable') soloCalls.add(row.sessionId);
        if (isUnaided(row)) {
          word.unaidedSuccesses++;
          unaidedCalls.add(row.sessionId);
        } else {
          word.assistedSuccesses++;
        }
      } else if (row.outcome === 'failed') {
        word.failures[row.errorDomain] = (word.failures[row.errorDomain] ?? 0) + 1;
        if (row.errorDomain === 'retrieval') word.retrievalFailures++;
        callFailed.set(row.sessionId, true);
      }
    }
    word.unaidedCalls = unaidedCalls.size;
    word.soloCalls = soloCalls.size;
    const recentFailure = [...callFailed.values()].slice(-RECENT_CALLS).some(Boolean);
    word.stage =
      word.unaidedCalls >= AUTOMATIC_CALLS && !recentFailure
        ? 'automatic'
        : word.unaidedCalls >= UNAIDED_CALLS
          ? 'unaided'
          : word.unaidedSuccesses + word.assistedSuccesses > 0
            ? 'assisted'
            : 'met';
    words.push(word);
  }
  return words.sort((a, b) => a.language.localeCompare(b.language) || a.lemma.localeCompare(b.lemma));
}

/** One event per construction and learner turn, even across different lemmas. */
export function patternEvents(rows: ObservationRow[]) {
  type Event = { row: ObservationRow; pattern: string; success: boolean; quote: string };
  const events = new Map<string, Event>();
  for (const row of inOrder(rows)) {
    if (row.kind !== 'production' || row.heard === 'unusable') continue;
    if (isContrast(row) && (row.ambiguity || row.outcome !== 'failed' || row.errorDomain !== 'interference' ||
        (row.heard !== 'agreed' && row.heard !== 'reheard'))) continue;
    const add = (pattern: string, success: boolean, quote: string) => {
      const id = JSON.stringify([row.sessionId, row.turnId, row.language, pattern]);
      if (!events.has(id) || !success) events.set(id, { row, pattern, success, quote });
    };
    const current = row.evidence.filter(e => e.turnId === row.turnId);
    const correct = row.errorDomain === 'none' && row.outcome === 'succeeded';
    if (row.pattern && !row.pattern.startsWith('proposed:') && (!correct || row.assistance === 'none')) {
      add(row.pattern, correct, (current[0] ?? row.evidence[0])!.quote);
    }
    if (canShowConstruction(row)) {
      for (const e of current) for (const tag of e.successes ?? []) add(tag, true, e.quote);
    }
  }
  return events.values();
}

export function projectPatterns(rows: ObservationRow[]): PatternKnowledge[] {
  const patterns = new Map<string, PatternKnowledge>();
  const callsByPattern = new Map<string, Set<string>>();
  const slipCalls = new Map<string, Set<string>>();
  for (const { row, pattern, success, quote } of patternEvents(rows)) {
    const k = key(row.language, pattern);
    const entry: PatternKnowledge = patterns.get(k) ?? { pattern, language: row.language, attempts: 0, successes: 0, examples: [], calls: 0, slipCalls: 0, firstSeen: row.occurredAt, lastSeen: row.occurredAt };
    const calls = callsByPattern.get(k) ?? new Set<string>();
    calls.add(row.sessionId);
    callsByPattern.set(k, calls);
    entry.calls = calls.size;
    entry.attempts++;
    const example = { quote, sessionId: row.sessionId, occurredAt: row.occurredAt };
    if (success) entry.successes++;
    else {
      const slips = slipCalls.get(k) ?? new Set<string>();
      slips.add(row.sessionId);
      slipCalls.set(k, slips);
      entry.slipCalls = slips.size;
      entry.lastSlip = example;
    }
    entry.examples = [...entry.examples, example].slice(-EXAMPLES);
    entry.lastSeen = row.occurredAt;
    patterns.set(k, entry);
  }
  return [...patterns.values()].sort((a, b) => b.attempts - a.attempts || a.pattern.localeCompare(b.pattern));
}

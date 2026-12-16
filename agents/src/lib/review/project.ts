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
import type { ReviewObservation } from './contract.js';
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
  pattern: string;
  language: string;
  attempts: number;
  successes: number;
  examples: { quote: string; sessionId: string; occurredAt: string }[];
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
    groups.set(k, [...(groups.get(k) ?? []), row]);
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
      failures: {},
      retrievalFailures: 0,
      forms: {},
      lastOutcome: (group.filter((row) => row.kind === 'production').at(-1) ?? group.at(-1)!).outcome,
      firstSeen: group[0]!.occurredAt,
      lastSeen: group.at(-1)!.occurredAt,
    };
    const unaidedCalls = new Set<string>();
    const callFailed = new Map<string, boolean>();
    for (const row of group) {
      if (!callFailed.has(row.sessionId)) callFailed.set(row.sessionId, false);
      if (row.kind !== 'production') continue;
      if (row.outcome === 'succeeded') {
        word.forms[row.form] = (word.forms[row.form] ?? 0) + 1;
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

export function projectPatterns(rows: ObservationRow[]): PatternKnowledge[] {
  const patterns = new Map<string, PatternKnowledge>();
  for (const row of inOrder(rows)) {
    if (!row.pattern || row.pattern.startsWith('proposed:') || row.kind !== 'production') continue;
    const k = key(row.language, row.pattern);
    const entry = patterns.get(k) ?? { pattern: row.pattern, language: row.language, attempts: 0, successes: 0, examples: [], lastSeen: row.occurredAt };
    entry.attempts++;
    if (row.errorDomain === 'none' && row.outcome === 'succeeded') entry.successes++;
    const quote = row.evidence.find((e) => e.turnId === row.turnId)?.quote ?? row.evidence[0]!.quote;
    entry.examples = [...entry.examples, { quote, sessionId: row.sessionId, occurredAt: row.occurredAt }].slice(-EXAMPLES);
    entry.lastSeen = row.occurredAt;
    patterns.set(k, entry);
  }
  return [...patterns.values()].sort((a, b) => b.attempts - a.attempts || a.pattern.localeCompare(b.pattern));
}

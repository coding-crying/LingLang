// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * What happened in one call, from the settled turns and the observations.
 * Pure and model-free, so every install gets it. It replaces the template
 * session summary ("Session lasted 3min with 13 learner turns…") as the
 * thing the next call and the planner read. `hint` is a fact, not advice.
 */
import { contrastProblem } from './contract.js';
import { patternEvents, type ObservationRow } from './project.js';
import type { CallTurn, Heard } from './types.js';

export interface SessionDigest {
  dropCounts?: Record<string, number>;
  learnerTurns: number;
  /** Learner turns whose words the review could settle. */
  usableTurns: number;
  heard: Record<Heard, number>;
  /** Produced without the tutor supplying them, on a transcript both sources back. */
  wordsUnaided: string[];
  /** Produced with observed tutor help. Hearing uncertainty is not assistance. */
  wordsAssisted: string[];
  /** Recorded production without enough evidence to call it independent recall. Optional for older stored digests. */
  wordsUnverified?: string[];
  /** Attempted and never got right in this call. */
  wordsMissed: string[];
  retrievalFailures: string[];
  patterns: { pattern: string; attempts: number; successes: number }[];
  /** Learner turns with at least one target-language observation. */
  targetLanguageTurns: number;
  hint: string | null;
}

const list = (words: string[], max = 6) => words.slice(0, max).join(', ');

/**
 * One factual clause about a finished call, for the next call's opening:
 * "said X on their own; produced Y with your help; could not recall Z; had
 * trouble with gostar de". Null when the review confirmed nothing worth
 * saying, so the caller can fall back to older context.
 */
export function describeLastCall(digest: SessionDigest): string | null {
  const parts = [
    digest.wordsUnaided.length > 0 && `said ${list(digest.wordsUnaided)} on their own`,
    digest.wordsAssisted.length > 0 && `produced ${list(digest.wordsAssisted)} with your help`,
    (digest.wordsUnverified?.length ?? 0) > 0 && `recorded ${list(digest.wordsUnverified!)} (independent recall unverified)`,
    digest.retrievalFailures.length > 0 && `could not recall ${list(digest.retrievalFailures)}`,
    digest.patterns.some((p) => p.attempts > p.successes) &&
      `had trouble with ${list(digest.patterns.filter((p) => p.attempts > p.successes).map((p) => p.pattern.split('.').pop()!.replace(/_/g, ' ')), 3)}`,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join('; ') : null;
}

const unique = (values: Iterable<string>) => [...new Set(values)].sort((a, b) => a.localeCompare(b));

export function buildDigest(turns: CallTurn[], rows: ObservationRow[]): SessionDigest {
  const learner = turns.filter((turn) => turn.role === 'learner');
  const byId = new Map(learner.map(t => [t.id, t]));
  rows = rows.filter(row => {
    const turn = byId.get(row.turnId);
    return !contrastProblem(row, row.turnId, turn?.heard === row.heard ? row.heard : undefined, turn?.sources);
  });
  const heard: Record<Heard, number> = { agreed: 0, reheard: 0, reconciled: 0, single: 0, unusable: 0 };
  for (const turn of learner) heard[turn.heard ?? 'unusable']++;

  const productions = rows.filter((row) => row.kind === 'production');
  const succeeded = productions.filter((row) => row.outcome === 'succeeded');
  const isUnaided = (row: ObservationRow) => row.assistance === 'none' && (row.heard === 'agreed' || row.heard === 'reheard');
  const wordsUnaided = unique(succeeded.filter(isUnaided).map((row) => row.lemma));
  const wordsAssisted = unique(succeeded.filter((row) =>
    !wordsUnaided.includes(row.lemma) && (row.assistance === 'answer_supplied' || row.assistance === 'partial_cue'),
  ).map((row) => row.lemma));
  const wordsUnverified = unique(succeeded.filter((row) =>
    !wordsUnaided.includes(row.lemma) && !wordsAssisted.includes(row.lemma),
  ).map((row) => row.lemma));
  const got = new Set([...wordsUnaided, ...wordsAssisted, ...wordsUnverified]);
  const failed = productions.filter((row) => row.outcome === 'failed' && row.errorDomain !== 'grammar');
  const wordsMissed = unique(failed.filter((row) => !got.has(row.lemma)).map((row) => row.lemma));
  const retrievalFailures = unique(failed.filter((row) => row.errorDomain === 'retrieval').map((row) => row.lemma));

  const byPattern = new Map<string, { pattern: string; attempts: number; successes: number; example: string }>();
  for (const { row, pattern, success } of patternEvents(productions)) {
    // Do not turn a disputed transcription into a cross-language diagnosis.
    if (pattern.startsWith('interference.') &&
        (row.ambiguity || (row.heard !== 'agreed' && row.heard !== 'reheard'))) continue;
    const entry = byPattern.get(pattern) ?? { pattern, attempts: 0, successes: 0, example: row.form };
    entry.attempts++;
    if (success) entry.successes++;
    else entry.example = row.form;
    byPattern.set(pattern, entry);
  }
  const patternList = [...byPattern.values()].sort((a, b) => b.attempts - b.successes - (a.attempts - a.successes) || a.pattern.localeCompare(b.pattern));
  const trouble = patternList.find((p) => p.attempts > p.successes);

  const hint = trouble
    ? `${trouble.pattern}: ${trouble.attempts - trouble.successes} of ${trouble.attempts} attempts went wrong (e.g. "${trouble.example}")`
    : retrievalFailures[0]
      ? `could not recall "${retrievalFailures[0]}"`
      : wordsAssisted[0]
        ? `produced "${wordsAssisted[0]}" only with help`
        : wordsUnverified[0]
          ? `recorded "${wordsUnverified[0]}"; independent recall unverified (single transcript or unknown assistance)`
          : null;

  return {
    learnerTurns: learner.length,
    usableTurns: learner.length - heard.unusable,
    heard,
    wordsUnaided,
    wordsAssisted,
    wordsUnverified,
    wordsMissed,
    retrievalFailures,
    patterns: patternList.map(({ pattern, attempts, successes }) => ({ pattern, attempts, successes })),
    targetLanguageTurns: new Set(rows.map((row) => row.turnId)).size,
    hint,
  };
}

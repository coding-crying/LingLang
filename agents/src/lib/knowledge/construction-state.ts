// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual } from 'node:util';
import type { ObservationRow } from '../review/project.js';
import type { CallTurn } from '../review/types.js';
import { validatedEvidence, type ReviewScope } from './evidence.js';
import { packFor } from './registry.mjs';

type Owner = Pick<ReviewScope, 'userId' | 'language'>;
export interface ConstructionSnapshot extends ReviewScope {
  revision: number;
  review: {
    turns: readonly (ReviewScope & CallTurn)[];
    rows: readonly (ReviewScope & ObservationRow)[];
  } | null;
}

type Attempt = {
  outcome: 'independent' | 'assisted' | 'failures' | 'ambiguous' | 'comprehension';
  slot?: string;
  context?: string;
};
type Source = Attempt & { id: string; sessionId: string; reviewId: string; turnId: string; revision: number };
// A conflict between independent readings only vetoes independence. Separate
// evidence of help or a slip must survive regardless of row order.
const priority = { comprehension: 0, independent: 1, ambiguous: 2, assisted: 3, failures: 4 };

// Revision is assigned by the source per session, never by analyzer completion order.
// Keep a null review as the high-water mark when deleting retained evidence.
function currentReviews(owner: Owner, history: readonly ConstructionSnapshot[]) {
  const latest = new Map<string, ConstructionSnapshot>();
  const conflicts = new Set<string>();
  for (const snapshot of history) {
    const { userId, language, sessionId, revision } = snapshot;
    if (owner.userId !== userId || owner.language !== language) continue;
    if (!Number.isSafeInteger(revision) || revision < 0)
      throw new Error('Invalid session revision');
    const prior = latest.get(sessionId);
    if (!prior || revision > prior.revision) {
      latest.set(sessionId, snapshot);
      conflicts.delete(sessionId);
    } else if (revision === prior.revision && !isDeepStrictEqual(prior, snapshot)) {
      conflicts.add(sessionId);
    }
  }
  if (conflicts.size) throw new Error('Conflicting session revision');
  return latest.values();
}

/** Private, complete validated reviews only. One attempt per turn and construction.
 * Assisted mentions are observed practice, never inferred successes. */
export function projectConstructions(owner: Owner, history: readonly ConstructionSnapshot[]) {
  return constructionEvidence(owner, history).constructions;
}

/** Source pointers stay private. Neither uncertainty nor receptive evidence creates a plan row. */
export function constructionEvidence(owner: Owner, history: readonly ConstructionSnapshot[]) {
  const pack = packFor(owner.language);
  const groups = new Map<string, Map<string, Source>>();
  for (const snapshot of currentReviews(owner, history)) {
    const { review, sessionId } = snapshot;
    if (!review) continue;
    for (const row of review.rows) {
      const { observation, validated } = validatedEvidence(snapshot, review.turns, row, pack.concepts);
      if (!validated || !['production', 'comprehension'].includes(observation.kind)) continue;
      const diagnostic = validated.ambiguity ? 'ambiguous' :
        observation.kind === 'comprehension' ? 'comprehension' : undefined;
      const key = JSON.stringify([sessionId, row.turnId]);
      function record(id: string, attempt: Attempt) {
        const attempts = groups.get(id) ?? new Map<string, Source>();
        groups.set(id, attempts);
        const previous = attempts.get(key);
        if (previous && priority[previous.outcome] > priority[attempt.outcome]) return;
        const source = { id, sessionId, reviewId: snapshot.reviewId, revision: snapshot.revision, turnId: row.turnId };
        if (
          previous?.outcome === 'independent' &&
          attempt.outcome === 'independent' &&
          (previous.slot !== attempt.slot || previous.context !== attempt.context)
        ) {
          // Conflicting attributions cannot establish diversity in either replay order.
          attempts.set(key, { ...source, outcome: 'ambiguous' });
        } else {
          attempts.set(key, { ...source, ...attempt });
        }
      }
      for (const c of observation.concepts) {
        if (c.id.startsWith(`${owner.language}:construction:`) && c.outcome === 'failed') {
          record(c.id, { outcome: diagnostic ?? 'failures' });
        }
      }
      for (const [i, span] of observation.spans.entries()) {
        if (span.start === null || span.end === null) continue;
        const turn = review.turns.find((t) => t.id === span.turnId)!;
        if (span.turnId !== row.turnId && !(observation.kind === 'comprehension' &&
          turn.role === 'tutor' && Date.parse(turn.occurredAt) <= Date.parse(row.occurredAt))) continue;
        const end = span.end + (turn.text[span.end] === '?' ? 1 : 0);
        const hits = pack.match(turn.text.slice(span.start, end));
        for (const hit of hits) {
          if (hit.form !== row.form.normalize('NFC').toLowerCase() ||
              hit.id.split(':')[2]?.split('_')[0] !== row.lemma.normalize('NFC').toLowerCase()) continue;
          if (diagnostic) {
            record(hit.id, { outcome: diagnostic });
            continue;
          }
          if (
            observation.assistance === 'partial_cue' ||
            observation.assistance === 'answer_supplied'
          ) {
            record(hit.id, { outcome: 'assisted' });
          }
        }
        for (const tag of validated.evidence[i]!.successes ?? []) {
          const id = tag.replace('.', ':construction:');
          if (!observation.concepts.some((c) => c.id === id && c.outcome === 'succeeded')) continue;
          // A short quote can omit the subject or negation. Recover structure
          // from the complete turn only when attribution is unique.
          const quoted = hits.find(h => h.id === id);
          const matches = pack.match(turn.text).filter(h => h.id === id &&
            h.form === quoted?.form && h.slot === quoted.slot);
          if (matches.length !== 1) {
            record(id, { outcome: 'ambiguous' });
            continue;
          }
          const hit = matches[0]!;
          record(id, {
            outcome: 'independent',
            slot: hit.slot,
            context: JSON.stringify([hit.form, hit.subject, hit.negative, hit.question]),
          });
        }
      }
    }
  }
  const sources: Source[] = [];
  const constructions = [...groups.keys()].sort().flatMap((id) => {
    const group = groups.get(id)!;
    const all = [...group.keys()].sort().map(key => group.get(key)!);
    sources.push(...all);
    const attempts = all.filter(a => a.outcome !== 'ambiguous' && a.outcome !== 'comprehension');
    if (!attempts.length) return [];
    const independent = attempts.filter((a) => a.outcome === 'independent');
    const distinctSlots = new Set(independent.map((a) => a.slot).filter(Boolean)).size;
    // Marginal counts can come from unrelated pairs. Require a joint witness.
    const grounded = independent.filter((a) => a.slot && a.context);
    const productiveVariation = distinctSlots > 1 && grounded.some((a, i) =>
      grounded.some((b, j) => j < i && a.sessionId !== b.sessionId &&
        a.slot !== b.slot && a.context !== b.context));
    return {
      id,
      productiveVariation,
      independent: independent.length,
      independentSessions: new Set(independent.map((a) => a.sessionId)).size,
      assisted: attempts.filter((a) => a.outcome === 'assisted').length,
      failures: attempts.filter((a) => a.outcome === 'failures').length,
      distinctSlots,
      // First independent filler establishes the baseline, not a substitution.
      novelSlots: Math.max(0, distinctSlots - 1),
      distinctContexts: new Set(independent.map((a) => a.context).filter(Boolean)).size,
    };
  });
  return { constructions, sources };
}

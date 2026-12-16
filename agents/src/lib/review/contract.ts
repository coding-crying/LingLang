// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * What the after-call review may record about a learner turn, and the checks
 * a model's output must pass before it is stored.
 *
 * Extends the shadow evidence contract (lib/evidence/contract.ts, evidence-v1)
 * with the outcomes the thesis asks for and the live grader never recorded:
 * retrieval failure, a wrong word, another language intruding, and a pattern
 * tag for grammar. Required fields are few so a small model can fill them;
 * `pattern` and `ambiguity` are optional.
 *
 * Unlike evidence-v1, one bad observation is dropped with a reason instead of
 * rejecting the whole turn: a small model that gets four of five right should
 * still contribute the four.
 */
import { z } from 'zod';
import { containsLexicalForm } from '../lexical-grounding.js';
import { isKnownPattern } from './patterns.js';
import type { CallTurn } from './types.js';

export const REVIEW_CONTRACT_VERSION = 'review-v1';

const id = z.string().min(1).max(200);
export const reviewObservationSchema = z.object({
  lemma: z.string().min(1).max(120),
  form: z.string().min(1).max(200),
  language: z.string().regex(/^[a-z]{2,3}$/),
  kind: z.enum(['production', 'comprehension', 'exposure', 'mention']),
  assistance: z.enum(['answer_supplied', 'partial_cue', 'none', 'unknown']),
  outcome: z.enum(['succeeded', 'failed', 'indeterminate']),
  errorDomain: z.enum(['none', 'grammar', 'lexical', 'retrieval', 'interference', 'uncertain']),
  pattern: z.string().max(80).nullable().optional(),
  ambiguity: z.string().max(500).nullable().optional(),
  evidence: z.array(z.object({ turnId: id, quote: z.string().min(1).max(1000) })).min(1).max(6),
});
export const reviewResultSchema = z.object({ observations: z.array(reviewObservationSchema).max(80) });

export type ReviewObservation = Omit<z.infer<typeof reviewObservationSchema>, 'pattern' | 'ambiguity'> & {
  pattern: string | null;
  ambiguity: string | null;
};

const words = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');
/** The quote's words appear in the turn, in order and adjacent. Markup, case and punctuation do not count: models quote "*sumo*" as "sumo". */
function quoted(turnText: string, quote: string): boolean {
  const needle = words(quote);
  return needle.length > 0 && ` ${words(turnText)} `.includes(` ${needle} `);
}

/**
 * Keep the observations that are grounded in the settled conversation.
 * `dropped` names each rejected one as "<lemma>: <reason>".
 */
export function validateReviewObservations(
  turns: CallTurn[],
  currentTurnId: string,
  language: string,
  raw: unknown,
): { observations: ReviewObservation[]; dropped: string[] } {
  const list = (raw as { observations?: unknown } | null)?.observations;
  if (!Array.isArray(list)) return { observations: [], dropped: ['?: not an observation list'] };
  const byId = new Map(turns.map((turn) => [turn.id, turn]));
  const current = byId.get(currentTurnId);
  const observations: ReviewObservation[] = [];
  const dropped: string[] = [];
  const seen = new Set<string>();
  for (const item of list.slice(0, 80)) {
    const parsed = reviewObservationSchema.safeParse(item);
    if (!parsed.success) {
      const lemma = typeof (item as { lemma?: unknown })?.lemma === 'string' && Object.keys(item as object).length > 1
        ? (item as { lemma: string }).lemma : '?';
      dropped.push(`${lemma}: does not match the contract`);
      continue;
    }
    const o = parsed.data;
    const reject = (reason: string) => dropped.push(`${o.lemma}: ${reason}`);
    const key = o.lemma.normalize('NFKC').toLowerCase().trim();
    if (o.language !== language) { reject('wrong language'); continue; }
    if (seen.has(key)) { reject('duplicate lemma'); continue; }
    if (o.evidence.some((e) => !quoted(byId.get(e.turnId)?.text ?? '', e.quote))) { reject('quote not in the referenced turn'); continue; }
    if (!o.evidence.some((e) => e.turnId === currentTurnId)) { reject('no quote from the learner turn'); continue; }
    if (o.errorDomain === 'retrieval' && o.outcome !== 'failed') { reject('a retrieval failure cannot have succeeded'); continue; }
    if (o.kind === 'production' && o.outcome === 'succeeded' && !containsLexicalForm(current?.text ?? '', o.form, language)) {
      reject('produced form is not in what the learner said');
      continue;
    }
    seen.add(key);
    // A pattern tags a slip. Models also tag correct uses and write "none"; neither aggregates.
    const tag = o.pattern?.trim() ?? '';
    const pattern = (o.errorDomain === 'grammar' || o.errorDomain === 'interference') && !/^(none|null|n\/?a)?$/i.test(tag) ? tag : null;
    observations.push({
      ...o,
      pattern: pattern && !isKnownPattern(language, pattern) ? `proposed:${pattern.replace(/^proposed:/, '')}` : pattern,
      ambiguity: o.ambiguity?.trim() || null,
    });
  }
  return { observations, dropped };
}

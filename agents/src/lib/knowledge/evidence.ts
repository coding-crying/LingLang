// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type { ArchivedEvent } from '../conversation-archive.js';
import { REVIEW_CONTRACT_VERSION, canShowConstruction, locateQuote, reviewObservationSchema, validateReviewObservations } from '../review/contract.js';
import { tutorSupply } from '../legacy-evidence-qualification.js';
import type { ObservationRow } from '../review/project.js';
import type { CallTurn } from '../review/types.js';

const id = z.string().regex(/^[\w.:@-]{1,200}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const scopeSchema = z.object({
  userId: id,
  sessionId: id,
  language: z.string().regex(/^[a-z]{2,3}$/),
});
export type EvidenceScope = z.infer<typeof scopeSchema>;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid learning evidence or scope');
}

function owned(expected: EvidenceScope, actual: EvidenceScope) {
  const scope = scopeSchema.parse(expected);
  check(
    scope.userId === actual.userId &&
      scope.sessionId === actual.sessionId &&
      scope.language === actual.language,
  );
  return scope;
}

const archive = scopeSchema.extend({
  version: z.literal(1),
  id: digest,
  revisionOf: digest.optional(),
  turnId: id,
  role: z.enum(['learner', 'tutor']),
  status: z.enum(['final', 'corrected', 'rejected']),
  occurredAt: z.string().datetime({ offset: true }),
  interrupted: z.boolean().nullable(),
});

/** Require the complete lineage; never follow an unscoped pointer into another archive. */
export function archiveEvidence(expected: EvidenceScope, input: readonly ArchivedEvent[]) {
  const rows = input.map((event) => archive.parse(event));
  const byId = new Map(rows.map((row) => [row.id, row]));
  check(byId.size === rows.length);
  const revised = new Set<string>();
  return rows.map((row) => {
    owned(expected, row);
    check((row.status === 'corrected') === !!row.revisionOf);
    if (row.revisionOf) {
      check(!revised.has(row.revisionOf));
      revised.add(row.revisionOf);
    }
    const visited = new Set<string>();
    let cursor = row;
    while (cursor.revisionOf) {
      const parent = byId.get(cursor.revisionOf);
      check(
        parent &&
          parent.turnId === row.turnId &&
          parent.role === row.role &&
          !visited.has(parent.id),
      );
      visited.add(parent.id);
      cursor = parent;
    }
    return {
      ...row,
      version: 'learning-event-v1' as const,
      retention: { table: 'conversation_events' as const, id: row.id },
    };
  });
}
export type LearningEventV1 = ReturnType<typeof archiveEvidence>[number];

export type ReviewScope = EvidenceScope & { reviewId: string };
const conditions = z.object({
  opportunity: z.enum(['unknown', 'spontaneous', 'elicited', 'none']).default('unknown'),
  analyzerVersion: id.default(REVIEW_CONTRACT_VERSION),
});


/** Adapt a validated review row. Ownership comes from the review join, never the analyzer. */
export function reviewEvidence(...args: Parameters<typeof validatedEvidence>) {
  return validatedEvidence(...args).observation;
}

// Private projection needs sanitized per-span tags, not just row-level concepts.
export function validatedEvidence(
  expected: ReviewScope,
  turns: readonly (ReviewScope & CallTurn)[],
  row: ReviewScope & ObservationRow,
  publicConcepts: ReadonlySet<string>,
  options: z.input<typeof conditions> = {},
) {
  const scope = owned(expected, row);
  const reviewId = id.parse(expected.reviewId);
  check(reviewId === row.reviewId);
  const byId = new Map(
    turns.map((turn) => {
      owned(scope, turn);
      check(turn.reviewId === reviewId);
      return [id.parse(turn.id), turn] as const;
    }),
  );
  check(byId.size === turns.length);
  const current = byId.get(row.turnId);
  check(current?.role === 'learner' && current.heard === row.heard && current.occurredAt === row.occurredAt);
  const heard = z.enum(['agreed', 'reheard', 'reconciled', 'single', 'unusable']).parse(row.heard);
  const o = reviewObservationSchema.parse(row);
  check(o.evidence.some((e) => e.turnId === row.turnId));
  const spans = o.evidence.map((e) => {
    const source = byId.get(e.turnId);
    check(source && (source.role === 'learner' || source.role === 'tutor'));
    const span = locateQuote(source.text, e.quote);
    check(span);
    return { turnId: e.turnId, ...span };
  });
  const metadata = conditions.parse(options);
  const concepts: { id: string; outcome: ObservationRow['outcome'] }[] = [];
  const lang = scope.language;
  const lemma = o.lemma.normalize('NFKC').trim().toLowerCase();
  const word = `${lang}:${lemma}`;
  // Revalidate historical JSON too: a valid scope alone does not authenticate a tag.
  const validated = validateReviewObservations([...turns], current.id, lang, { observations: [o] }).observations[0];
  const supplied = o.kind === 'production' && o.outcome === 'succeeded' && turns
    .filter(t => t.role === 'tutor' && Date.parse(t.occurredAt) <= Date.parse(current.occurredAt))
    .sort((a,b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
    .slice(-5).some(t => tutorSupply(o, t.text, lang));
  if (validated && metadata.opportunity !== 'none') {
    if (!lemma.includes(':') && publicConcepts.has(word)) {
      concepts.push({
        id: word,
        outcome: o.errorDomain === 'grammar' ? 'indeterminate' : o.outcome,
      });
    }
    if (
      o.pattern?.startsWith(`${lang}.`) &&
      o.kind === 'production' &&
      ['grammar', 'interference'].includes(o.errorDomain)
    ) {
      const pattern = `${lang}:construction:${o.pattern.slice(lang.length + 1)}`;
      if (publicConcepts.has(pattern)) concepts.push({ id: pattern, outcome: 'failed' });
    }
    if (!supplied && canShowConstruction(validated)) {
      for (const e of validated.evidence) {
        if (e.turnId !== row.turnId) continue;
        for (const tag of e.successes ?? []) {
          if (!tag.startsWith(`${lang}.`)) continue;
          const id = `${lang}:construction:${tag.slice(lang.length + 1)}`;
          if (publicConcepts.has(id) && !concepts.some(c => c.id === id)) concepts.push({ id, outcome: 'succeeded' });
        }
      }
    }
  }
  const observation = {
    ...scope,
    ...metadata,
    version: 'learning-observation-v1' as const,
    retention: { table: 'call_review_turns' as const, reviewId },
    turnId: row.turnId,
    occurredAt: z.string().datetime({ offset: true }).parse(row.occurredAt),
    heard,
    kind: o.kind,
    assistance: supplied ? 'answer_supplied' as const : o.assistance,
    errorDomain: o.errorDomain,
    spans,
    concepts,
  };
  return { observation, validated };
}
export type LearningObservationV1 = ReturnType<typeof reviewEvidence>;

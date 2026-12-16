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
import { packFor } from '../knowledge/registry.mjs';
import { containsLexicalForm } from '../lexical-grounding.js';
import { isKnownPattern, patternsFor } from './patterns.js';
import type { CallTurn, Heard, LearnerTurnSources } from './types.js';

export const REVIEW_CONTRACT_VERSION = 'review-v1';

const id = z.string().min(1).max(200);
export const reviewQuote = z.object({
  turnId: id, quote: z.string().min(1).max(1000),
  successes: z.array(z.string().max(80)).max(12).optional(),
});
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
  evidence: z.array(reviewQuote).min(1).max(6),
});
export const reviewResultSchema = z.object({ observations: z.array(reviewObservationSchema).max(80) });

export type ReviewObservation = Omit<z.infer<typeof reviewObservationSchema>, 'pattern' | 'ambiguity'> & {
  pattern: string | null;
  ambiguity: string | null;
};

/** A lexical success can contain a slip on a different construction. */
export function canShowConstruction(o: z.infer<typeof reviewObservationSchema>): boolean {
  return o.kind === 'production' && o.assistance === 'none' && o.outcome === 'succeeded' &&
    (o.errorDomain === 'none' || o.errorDomain === 'grammar') && !o.ambiguity;
}

const words = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');
/** The quote's words appear in the turn, in order and adjacent. Markup, case and punctuation do not count: models quote "*sumo*" as "sumo". */
function quoted(turnText: string, quote: string): boolean {
  const needle = words(quote);
  return needle.length > 0 && ` ${words(turnText)} `.includes(` ${needle} `);
}

// A model can omit the quotation marks or cite a tutor's later reformulation.
// Check the retained utterance, not just the observer's rendering of it.
function mentioned(text: string, form: string) {
  for (const match of text.matchAll(/«([^»]*)»|“([^”]*)”|"([^"]*)"|‘([^’]*)’|(?<!\p{L})'([^']*)'(?!\p{L})/gu)) {
    if (quoted(match[0], form)) return true;
  }
  return text.split(/[.!?;\n]/u).some(clause => {
    const cue = /\b(?:how (?:do|would) (?:i|you) say|what does|como (?:se diz|digo)|o que significa|you said|i said|you heard|tu disseste|você disse)\b/iu.exec(clause);
    return cue && quoted(clause.slice(cue.index + cue[0].length), form);
  });
}

/** Half-open UTF-16 offsets in the original text. Repetition has no unique span. */
export function locateQuote(text: string, quote: string) {
  const tokens = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  const target = words(quote).split(' ');
  const hits = tokens.flatMap((token, i) => {
    if (!target.every((w, j) => tokens[i + j]?.[0].toLowerCase() === w)) return [];
    const last = tokens[i + target.length - 1]!;
    return [{ start: token.index!, end: last.index! + last[0].length }];
  });
  if (!hits.length) return undefined;
  return hits.length === 1 ? hits[0]! : { start: null, end: null };
}

function supportsTag(turn: CallTurn, quote: string, form: string, language: string, tag: string, lemma: string) {
  if (turn.sources?.captionRejected || (turn.heard !== 'agreed' && turn.heard !== 'reheard')) return false;
  const { caption, stt, reheard } = turn.sources ?? {};
  const readings = [caption, stt, reheard].filter((s): s is string => !!s?.trim());
  if (turn.sources && (readings.length < 2 || (turn.heard === 'agreed' ? !caption || !stt : !reheard))) return false;
  const pack = packFor(language);
  const id = tag.replace('.', ':construction:');
  return [turn.text, ...readings].every(text => {
    if (!quoted(text, quote)) return false;
    if (!pack.concepts.has(id)) return true;
    // Match the actual span, preserving sentence boundaries lost in token comparison.
    const span = locateQuote(text, quote);
    if (!span || span.start === null) return false;
    const hits = pack.match(text.slice(span.start, span.end)).filter(h => h.id === id);
    if (hits.length !== 1 || hits[0]!.form !== form.normalize('NFC').toLowerCase()) return false;
    // PT verb-frame tags start with their head lemma. Check the original
    // context too: cutting “é” off “é preciso de ...” changes the reading.
    if (language === 'pt') {
      if (tag.split('.')[1]?.split('_')[0] !== lemma.normalize('NFC').toLowerCase()) return false;
      if (!['preciso', 'gosto'].includes(hits[0]!.form) || span.start === 0) return true;
      const same = (s: string) => pack.match(s).filter(h => h.id === id &&
        h.form === hits[0]!.form && h.slot === hits[0]!.slot).length;
      return same(text.slice(0, span.end)) > same(text.slice(0, span.start));
    }
    return true;
  });
}

export function isContrast(o: ReviewObservation): boolean {
  return o.errorDomain === 'interference' || !!o.pattern?.startsWith('interference.');
}

// Turn similarity can hide the very token under diagnosis. Require the same
// learner span in every reading, preserving accents (si and sí differ).
export function contrastProblem(o: ReviewObservation, id: string, heard?: Heard, sources?: LearnerTurnSources) {
  if (!isContrast(o)) return null;
  if (heard !== 'agreed' && heard !== 'reheard') return 'weak_contrast';
  if (o.kind !== 'production' || o.outcome !== 'failed' || o.errorDomain !== 'interference' ||
      o.ambiguity || !/^interference\.[a-z]{2,3}$/.test(o.pattern ?? '') ||
      o.pattern === `interference.${o.language}` || words(o.form) === words(o.lemma)) return 'invalid_contrast';
  const { caption, stt, reheard } = sources ?? {};
  const readings = [caption, stt, reheard].filter((s): s is string => typeof s === 'string' && !!s.trim());
  if (readings.length < 2 || (heard === 'agreed' ? !caption || !stt : !reheard)) return 'weak_contrast';
  return o.evidence.some(e => e.turnId === id && quoted(e.quote, o.form) &&
    readings.every(text => quoted(text, e.quote))) ? null : 'disputed_contrast';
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
  if (byId.size !== turns.length || current?.role !== 'learner' || !current.text.trim() || current.heard === 'unusable') {
    return { observations: [], dropped: ['?: no usable learner turn'] };
  }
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
    if (o.kind === 'production' && o.errorDomain !== 'retrieval' &&
        (!o.evidence.some(e => e.turnId === currentTurnId && containsLexicalForm(e.quote, o.form, language)) ||
         [current.text, current.sources?.caption, current.sources?.stt, current.sources?.reheard].some(text =>
           text && (mentioned(text, o.form) || (o.outcome === 'succeeded' && !containsLexicalForm(text, o.form, language)))))) {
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
  // Keep successes on their existing JSON evidence spans, not extra word rows.
  const claimed = new Set(observations.map(o => o.pattern));
  const allowed = patternsFor(language);
  for (const o of observations) {
    o.evidence = o.evidence.map(({ turnId, quote, successes }) => {
      const tags: string[] = [];
      if (turnId === currentTurnId && canShowConstruction(o) &&
          containsLexicalForm(quote, o.form, language)) {
        for (const tag of successes ?? []) {
          if (!allowed.includes(tag) || claimed.has(tag) || !supportsTag(current, quote, o.form, language, tag, o.lemma)) continue;
          claimed.add(tag);
          tags.push(tag);
        }
      }
      return tags.length ? { turnId, quote, successes: tags } : { turnId, quote };
    });
  }
  return { observations, dropped };
}

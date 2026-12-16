// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * Pattern tags: the small, closed vocabulary that lets grammar observations
 * aggregate ("struggles with X" is a GROUP BY). First lists, drawn from the
 * notes the live grader has already written for each language; a tag the
 * model proposes outside the list is stored as `proposed:<tag>` and does not
 * aggregate until someone adds it here.
 *
 * Shared across languages: `interference.<iso>` (a word or form from another
 * language), `word_order`, `literal_translation`.
 */
const SHARED = ['word_order', 'literal_translation'] as const;

export const PATTERNS: Record<string, readonly string[]> = {
  pt: ['pt.adj_after_noun', 'pt.gostar_de', 'pt.ser_estar', 'pt.gender_agreement', 'pt.verb_person', 'pt.contraction_de_em', 'pt.mau_mal', 'pt.article'],
  es: ['es.ser_estar', 'es.gender_agreement', 'es.verb_person', 'es.subjunctive', 'es.reflexive', 'es.article', 'es.por_para', 'es.object_pronoun'],
  ru: ['ru.case', 'ru.verb_agreement', 'ru.adjective_agreement', 'ru.aspect', 'ru.preposition', 'ru.adjective_adverb', 'ru.infinitive_imperative', 'ru.number'],
  zh: ['zh.missing_verb', 'zh.measure_word', 'zh.tone', 'zh.de_particle', 'zh.le_aspect', 'zh.question_form', 'zh.time_clause', 'zh.negation'],
  fr: ['fr.object_pronoun_position', 'fr.gender_agreement', 'fr.verb_person', 'fr.article', 'fr.etre_avoir', 'fr.negation'],
  de: ['de.verb_position', 'de.case', 'de.gender', 'de.verb_person', 'de.separable_verb', 'de.pronoun'],
  ar: ['ar.negation', 'ar.gender_agreement', 'ar.verb_person', 'ar.nominal_sentence', 'ar.pronoun_suffix', 'ar.definite_article'],
};

const INTERFERENCE = /^interference\.[a-z]{2,3}$/;

/** The tags a model may use for this language (interference.<iso> is always allowed and not listed). */
export function patternsFor(language: string): readonly string[] {
  return [...(PATTERNS[language.toLowerCase()] ?? []), ...SHARED];
}

export function isKnownPattern(language: string, tag: string): boolean {
  return INTERFERENCE.test(tag) || patternsFor(language).includes(tag);
}

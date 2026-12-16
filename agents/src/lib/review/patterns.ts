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
  pt: ['pt.adj_after_noun', 'pt.gostar_de', 'pt.querer_infinitive', 'pt.ir_infinitive',
    'pt.precisar_de_noun', 'pt.ter_de_infinitive', 'pt.ser_estar', 'pt.gender_agreement',
    'pt.verb_person', 'pt.contraction_de_em', 'pt.mau_mal', 'pt.article'],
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

/**
 * Plain-language names for the tags, for the tutor's prompt and the learner's
 * "what I know about you" card (lib/learner-record.ts). Short noun phrases
 * that read after "keeps slipping on".
 */
export const PATTERN_LABELS: Record<string, string> = {
  word_order: 'word order',
  literal_translation: 'word-for-word translation from their own language',
  'pt.adj_after_noun': 'adjective after the noun',
  'pt.gostar_de': '"gostar de" + noun',
  'pt.querer_infinitive': '"querer" + infinitive',
  'pt.ir_infinitive': '"ir" + infinitive',
  'pt.precisar_de_noun': '"precisar de" + noun',
  'pt.ter_de_infinitive': '"ter de" + infinitive',
  'pt.ser_estar': 'ser vs estar',
  'pt.gender_agreement': 'gender agreement',
  'pt.verb_person': 'verb endings for each person',
  'pt.contraction_de_em': 'contractions like "do", "na"',
  'pt.mau_mal': 'mau vs mal',
  'pt.article': 'articles',
  'es.ser_estar': 'ser vs estar',
  'es.gender_agreement': 'gender agreement',
  'es.verb_person': 'verb endings for each person',
  'es.subjunctive': 'the subjunctive',
  'es.reflexive': 'reflexive verbs',
  'es.article': 'articles',
  'es.por_para': 'por vs para',
  'es.object_pronoun': 'object pronouns',
  'ru.case': 'noun cases',
  'ru.verb_agreement': 'verb agreement',
  'ru.adjective_agreement': 'adjective agreement',
  'ru.aspect': 'verb aspect',
  'ru.preposition': 'prepositions',
  'ru.adjective_adverb': 'adjective vs adverb',
  'ru.infinitive_imperative': 'infinitive vs imperative',
  'ru.number': 'singular and plural',
  'zh.missing_verb': 'a missing verb',
  'zh.measure_word': 'measure words',
  'zh.tone': 'tones',
  'zh.de_particle': 'the 的 particle',
  'zh.le_aspect': 'the 了 particle',
  'zh.question_form': 'question forms',
  'zh.time_clause': 'where time phrases go',
  'zh.negation': 'negation (不 / 没)',
  'fr.object_pronoun_position': 'where object pronouns go',
  'fr.gender_agreement': 'gender agreement',
  'fr.verb_person': 'verb endings for each person',
  'fr.article': 'articles',
  'fr.etre_avoir': 'être vs avoir',
  'fr.negation': 'negation (ne … pas)',
  'de.verb_position': 'verb position',
  'de.case': 'cases',
  'de.gender': 'noun gender',
  'de.verb_person': 'verb endings for each person',
  'de.separable_verb': 'separable verbs',
  'de.pronoun': 'pronouns',
  'ar.negation': 'negation',
  'ar.gender_agreement': 'gender agreement',
  'ar.verb_person': 'verb forms for each person',
  'ar.nominal_sentence': 'sentences without a verb',
  'ar.pronoun_suffix': 'pronoun suffixes',
  'ar.definite_article': 'the definite article',
};

const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English', es: 'Spanish', pt: 'Portuguese', fr: 'French', de: 'German', it: 'Italian', ru: 'Russian',
  zh: 'Chinese', ja: 'Japanese', ko: 'Korean', ar: 'Arabic', nl: 'Dutch', uk: 'Ukrainian', pl: 'Polish',
};

/** "word order", "Spanish slipping in"; an unknown tag falls back to its own words. */
export function patternLabel(tag: string): string {
  const interference = /^interference\.([a-z]{2,3})$/.exec(tag);
  if (interference) return `${LANGUAGE_NAMES[interference[1]!] ?? interference[1]!.toUpperCase()} slipping in`;
  return PATTERN_LABELS[tag] ?? tag.replace(/^[a-z]{2,3}\./, '').replace(/_/g, ' ');
}

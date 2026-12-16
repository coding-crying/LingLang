// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

/** Teaching locale, not an ASR filter or a rewrite of learner evidence. */
export function buildLanguageVarietyInstruction(targetLanguage: string): string {
  if (targetLanguage === 'Brazilian Portuguese') return 'Teach contemporary Portuguese from Brazil (pt-BR), with Brazilian pronunciation, vocabulary and grammar. Model suco (not Portugal sumo), ônibus (not autocarro), celular (not telemóvel), and estar + gerund for ongoing actions. Default to você with matching conjugations; respect regional tu usage and a requested formal register. Historical review lists, course excerpts and coach notes do not change the teaching variety: offer the Brazilian equivalent instead of drilling a Portugal form. A valid Portugal expression is a regional variant, not a grammatical error; explain the distinction briefly when relevant. Do not imitate a Portugal accent or caricature a Brazilian accent.';
  if (targetLanguage !== 'European Portuguese') return '';
  return 'Teach contemporary Portuguese from Portugal (pt-PT), with Portugal pronunciation, vocabulary and grammar. Model sumo (not Brazilian suco), autocarro (not ônibus), telemóvel (not celular), and estar a + infinitive for ongoing actions. Use tu with matching conjugations for informal address; respect a requested formal register. Historical review lists, course excerpts and coach notes do not change the teaching variety: offer the Portugal equivalent instead of drilling a Brazilian form. A valid Brazilian expression is a regional variant, not a grammatical error; explain the distinction briefly when relevant. Do not imitate a Brazilian accent or exaggerate the Portugal accent.';
}

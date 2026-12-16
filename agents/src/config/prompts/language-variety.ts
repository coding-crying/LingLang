// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

/** Teaching locale, not an ASR filter or a rewrite of learner evidence. */
export function buildLanguageVarietyInstruction(targetLanguage: string): string {
  const brazil = targetLanguage === 'Brazilian Portuguese';
  if (!brazil && targetLanguage !== 'European Portuguese') return '';
  const model = brazil
    ? 'Brazil (pt-BR): Brazilian pronunciation, suco (not sumo), ônibus, celular, estar + gerund, você (respect regional tu)'
    : 'Portugal (pt-PT): Portugal pronunciation, sumo (not suco), autocarro, telemóvel, estar a + infinitive, informal tu. In “e um café”, e is /i/ (often a glide), not English “eh”';
  const other = brazil ? 'Portugal' : 'Brazilian';
  return `Teach contemporary Portuguese from ${model}. Match conjugations and requested formality. No caricatures. Review lists, courses and coach notes do not change the teaching variety. Model the local equivalent; explain a valid ${other} form as a regional variant, not a grammatical error.`;
}

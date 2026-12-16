// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
const HAS_LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
const HAN_ONLY = /^\p{Script=Han}+$/u;
const CJK_LANGUAGE = /^(zh|ja|ko)$/;

function normalizeLexicalText(value: string): string {
  return value.normalize('NFKC').trim();
}

function hasLexicalCharacter(value: string): boolean {
  return HAS_LETTER_OR_NUMBER.test(value);
}

function wordSegments(text: string, language?: string): string[] {
  if (!text) return [];
  if (typeof Intl.Segmenter !== 'function') {
    return text.split(/\s+/u).filter(hasLexicalCharacter);
  }
  const segmenter = new Intl.Segmenter(language || undefined, { granularity: 'word' });
  return Array.from(segmenter.segment(text))
    .filter((part) => part.isWordLike || hasLexicalCharacter(part.segment))
    .map((part) => part.segment);
}

/**
 * Every bounded occurrence of `form` in `text`, as [start, end) offsets into
 * `text.normalize('NFKC')`. Same boundary rules as containsLexicalForm.
 */
export function lexicalFormSpans(text: string, form: string, language?: string): [number, number][] {
  const haystack = text.normalize('NFKC');
  const needle = normalizeLexicalText(form);
  if (!haystack.trim() || !needle || !hasLexicalCharacter(needle)) return [];

  const lang = language?.toLowerCase();
  const spans: [number, number][] = [];
  if (lang && CJK_LANGUAGE.test(lang) && HAN_ONLY.test(needle)) {
    // ICU may split valid reduplications (画画 -> 画 / 画). Accept spans
    // whose two endpoints are real word boundaries, not arbitrary interiors
    // such as 音 within 音乐 or 活水 across 生活 / 水平.
    if (typeof Intl.Segmenter !== 'function') return [];
    const segmenter = new Intl.Segmenter(lang, { granularity: 'word' });
    const starts = new Set<number>();
    const ends = new Set<number>();
    for (const part of segmenter.segment(haystack)) {
      if (!part.isWordLike) continue;
      starts.add(part.index);
      ends.add(part.index + part.segment.length);
    }
    let index = haystack.indexOf(needle);
    while (index !== -1) {
      if (starts.has(index) && ends.has(index + needle.length)) spans.push([index, index + needle.length]);
      index = haystack.indexOf(needle, index + 1);
    }
    return spans;
  }

  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const match of haystack.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'))) {
    spans.push([match.index, match.index + match[0].length]);
  }
  return spans;
}

export function containsLexicalForm(text: string, form: string, language?: string): boolean {
  return lexicalFormSpans(text, form, language).length > 0;
}

/**
 * `phrase` occurs in `text`, `form` occurs in `text`, and every occurrence of
 * `form` lies inside an occurrence of `phrase`. Grounds a processor claim
 * that a word is only part of a name / title / quoted phrase: the claim is
 * honoured only for the occurrences it actually covers, so the same word used
 * elsewhere in the turn still counts.
 */
export function occursOnlyWithin(text: string, form: string, phrase: string, language?: string): boolean {
  const phraseSpans = lexicalFormSpans(text, phrase, language);
  const formSpans = lexicalFormSpans(text, form, language);
  if (!phraseSpans.length || !formSpans.length) return false;
  return formSpans.every(([s, e]) => phraseSpans.some(([a, z]) => s >= a && e <= z));
}

/** Lower-cased word tokens of `text` (locale-aware segmentation). */
export function lexicalTokens(text: string, language?: string): string[] {
  return wordSegments(normalizeLexicalText(text), language?.toLowerCase()).map((t) =>
    t.toLocaleLowerCase(),
  );
}

export function lexicalCeiling(text: string, language?: string): number {
  const normalized = normalizeLexicalText(text);
  if (!normalized) return 0;

  const lang = language?.toLowerCase();
  const segments = wordSegments(normalized, lang);
  if (segments.length > 0) {
    const hanCharacters = Array.from(normalized).filter((ch) => HAN_ONLY.test(ch)).length;
    const cjkBound = lang && CJK_LANGUAGE.test(lang) ? hanCharacters + 2 : 0;
    return Math.max(segments.length + 2, cjkBound);
  }

  return Array.from(normalized).filter((ch) => LETTER_OR_NUMBER.test(ch)).length;
}

// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * Known-word coverage of the tutor's target-language speech: the measurable
 * form of the frontier-driver design ("talk to them with words they know").
 *
 *   coverage = target-language tokens in the learner's known set
 *              / target-language tokens in the reply
 *
 * Replaces the 2026-07-10 OOV lint for this purpose. That lint scored only
 * target-SCRIPT tokens, which is exact for ru/zh/ar but means nothing for a
 * Latin-script target: on pt every English word counted as out-of-vocabulary
 * (0.78-1.00 OOV on every reply of the 2026-11-21 pt call).
 *
 * Token language for Latin-script targets is decided per token, then per
 * sentence:
 *   - target: the target hunspell word list, the target lexeme/known set, or
 *     target-specific diacritics;
 *   - English (the native side): the English hunspell word list with light
 *     inflection;
 *   - both or neither (a, me, no, names, ASR noise): the sentence's majority
 *     of decided tokens, else the reply's majority, else not counted.
 * Non-Latin targets keep the exact script test.
 *
 * Pure once the word lists are loaded (loadWordLists); no DB, no LLM.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCRIPT_RANGES } from './language-mix.js';

/** Diacritics that do not occur in English words. */
const TARGET_MARKS: Record<string, RegExp> = {
  pt: /[ãõçáéíóúâêôà]/,
  es: /[ñáéíóúü¿¡]/,
  fr: /[àâçéèêëîïôûùüÿœ]/,
  it: /[àèéìíòóù]/,
  de: /[äöüß]/,
  nl: /[ëïé]/,
};

const wordLists = new Map<string, Promise<Set<string> | null>>();

/** Load a hunspell .dic as a plain lowercase base-form set (affixes ignored). */
export function loadWordList(lang: string): Promise<Set<string> | null> {
  const cached = wordLists.get(lang);
  if (cached) return cached;
  const loading = (async () => {
    try {
      const dir = dirname(fileURLToPath(import.meta.resolve(`dictionary-${lang}`)));
      const text = await readFile(join(dir, 'index.dic'), 'utf8');
      const set = new Set<string>();
      for (const line of text.split('\n').slice(1)) {
        const word = line.split('/')[0]!.trim().toLowerCase();
        if (word && !/\d/.test(word)) set.add(word);
      }
      return set;
    } catch {
      return null;
    }
  })();
  wordLists.set(lang, loading);
  return loading;
}

export interface WordLists {
  english: Set<string> | null;
  target: Set<string> | null;
}

export async function loadWordLists(targetLang: string): Promise<WordLists> {
  const [english, target] = await Promise.all([loadWordList('en'), loadWordList(targetLang)]);
  return { english, target };
}

const EN_SUFFIXES = ["'s", 's', 'es', 'ed', 'd', 'ing', 'ly', 'er', 'est'];
/** Irregular forms the en_US base list does not carry. */
const EN_EXTRA = new Set(['is', 'has', 'his', 'its', 'was', 'does', 'goes', 'says', 'said', 'thus']);

function isEnglish(token: string, english: Set<string> | null): boolean {
  if (!english) return false;
  if (english.has(token) || EN_EXTRA.has(token)) return true;
  // Contractions (i'm, you're, don't, let's): English if the part before the apostrophe is.
  const apostrophe = token.indexOf("'");
  if (apostrophe > 0) return english.has(token.slice(0, apostrophe)) || EN_EXTRA.has(token.slice(0, apostrophe)) || english.has(token.replace("'", ''));
  if (token.endsWith('ies') && english.has(`${token.slice(0, -3)}y`)) return true;
  for (const suffix of EN_SUFFIXES) {
    if (token.length > suffix.length + 2 && token.endsWith(suffix)) {
      const base = token.slice(0, -suffix.length);
      if (english.has(base) || (suffix === 'ing' && english.has(`${base}e`))) return true;
    }
  }
  return false;
}

/** Exact lemma, or a shared prefix of >= 4 letters covering all but the last 2 of the shorter word. */
export function matchesKnown(token: string, known: ReadonlySet<string>, knownPrefixes: ReadonlyMap<string, string[]>): boolean {
  if (known.has(token)) return true;
  if (token.length < 4) return false;
  for (const lemma of knownPrefixes.get(token.slice(0, 4)) ?? []) {
    let shared = 0;
    while (shared < token.length && shared < lemma.length && token[shared] === lemma[shared]) shared++;
    if (shared >= Math.max(4, Math.min(token.length, lemma.length) - 2)) return true;
  }
  return false;
}

export function prefixIndex(known: Iterable<string>): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const lemma of known) {
    if (lemma.length < 4) continue;
    const key = lemma.slice(0, 4);
    index.set(key, [...(index.get(key) ?? []), lemma]);
  }
  return index;
}

export interface CoverageResult {
  /** Tokens judged to be target language. */
  targetTokens: number;
  /** Of those, how many are in the learner's known set. */
  knownTokens: number;
  /** knownTokens / targetTokens, or null when there is no target speech. */
  coverage: number | null;
  /** Tokens judged to be the native/English side. */
  nativeTokens: number;
  /** targetTokens / (targetTokens + nativeTokens), or null when empty. */
  targetShare: number | null;
  /** Target tokens outside the known set (for traces; capped by the caller). */
  unknownTarget: string[];
}

type Label = 'target' | 'native' | 'either';

/** Interjections and fillers carry no language. */
const NEUTRAL = new Set(['ah', 'oh', 'hmm', 'hm', 'uh', 'um', 'ha', 'haha', 'ok', 'okay', 'eh', 'mm', 'ahh', 'ooh', 'wow']);

/**
 * Score one tutor reply. `known` is the learner's known lemma set (lowercase);
 * `targetLexicon` adds target words the app has seen (lexemes) to the
 * dictionary, which catches conjugated forms the hunspell base list lacks.
 */
export function scoreTargetCoverage(
  text: string,
  targetLang: string,
  known: ReadonlySet<string>,
  lists: WordLists,
  targetLexicon: ReadonlySet<string> = new Set(),
): CoverageResult {
  const lang = targetLang.toLowerCase();
  const knownPrefixes = prefixIndex(known);
  const script = SCRIPT_RANGES[lang];
  const marks = TARGET_MARKS[lang];

  const sentences = text.split(/[.!?;:\n…—–"“”()]+/u);
  const labelled: { token: string; label: Label; sentence: number }[] = [];
  sentences.forEach((sentence, index) => {
    for (const raw of sentence.match(/\p{L}+(?:['’]\p{L}+)?/gu) ?? []) {
      const token = raw.toLowerCase().replace('’', "'");
      if (NEUTRAL.has(token) && !known.has(token)) continue;
      let label: Label;
      if (script) {
        label = script.test(token) ? 'target' : 'native';
      } else {
        const target =
          (marks?.test(token) ?? false) ||
          (lists.target?.has(token) ?? false) ||
          targetLexicon.has(token) ||
          known.has(token);
        const native = !(marks?.test(token) ?? false) && isEnglish(token, lists.english);
        label = target && !native ? 'target' : native && !target ? 'native' : 'either';
      }
      labelled.push({ token, label, sentence: index });
    }
  });

  const majority = (rows: typeof labelled): Label => {
    const t = rows.filter((r) => r.label === 'target').length;
    const n = rows.filter((r) => r.label === 'native').length;
    return t > n ? 'target' : n > t ? 'native' : 'either';
  };
  const overall = majority(labelled);
  const bySentence = new Map<number, Label>();
  for (const row of labelled) {
    if (!bySentence.has(row.sentence)) bySentence.set(row.sentence, majority(labelled.filter((r) => r.sentence === row.sentence)));
  }
  // An undecided token takes the label of its nearest decided neighbours in
  // the same sentence when they agree (or only one exists): "a little pão"
  // keeps "a" English. Otherwise the sentence majority, then the reply's.
  const resolve = (index: number): Label => {
    const row = labelled[index]!;
    const nearest = (step: number): Label | null => {
      for (let i = index + step; i >= 0 && i < labelled.length && labelled[i]!.sentence === row.sentence; i += step) {
        if (labelled[i]!.label !== 'either') return labelled[i]!.label;
      }
      return null;
    };
    const left = nearest(-1);
    const right = nearest(1);
    if (left && (!right || left === right)) return left;
    if (right && !left) return right;
    const sentence = bySentence.get(row.sentence)!;
    return sentence !== 'either' ? sentence : overall;
  };

  let targetTokens = 0;
  let knownTokens = 0;
  let nativeTokens = 0;
  const unknownTarget: string[] = [];
  for (const [index, row] of labelled.entries()) {
    const label = row.label === 'either' ? resolve(index) : row.label;
    if (label === 'native') nativeTokens++;
    if (label !== 'target') continue;
    targetTokens++;
    if (matchesKnown(row.token, known, knownPrefixes)) knownTokens++;
    else unknownTarget.push(row.token);
  }
  const spoken = targetTokens + nativeTokens;
  return {
    targetTokens,
    knownTokens,
    coverage: targetTokens > 0 ? knownTokens / targetTokens : null,
    nativeTokens,
    targetShare: spoken > 0 ? targetTokens / spoken : null,
    unknownTarget,
  };
}

/** Per-session accumulator for the summary trace. */
export class CoverageTally {
  replies = 0;
  targetTokens = 0;
  knownTokens = 0;
  nativeTokens = 0;
  add(result: CoverageResult): void {
    this.replies++;
    this.targetTokens += result.targetTokens;
    this.knownTokens += result.knownTokens;
    this.nativeTokens += result.nativeTokens;
  }
  summary(): string {
    const coverage = this.targetTokens > 0 ? (this.knownTokens / this.targetTokens).toFixed(2) : 'na';
    const spoken = this.targetTokens + this.nativeTokens;
    const share = spoken > 0 ? (this.targetTokens / spoken).toFixed(2) : 'na';
    return `replies=${this.replies} coverage=${coverage} (${this.knownTokens}/${this.targetTokens}) targetShare=${share} nativeTokens=${this.nativeTokens}`;
  }
}

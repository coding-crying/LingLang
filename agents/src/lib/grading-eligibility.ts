// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * Independence checks for legacy (text-only) review eligibility.
 *
 * The legacy processor labels every target word it finds `correct` by
 * default for text input (see buildFullPrompt), and that label carries no
 * assistance or independence information. A `correct` label therefore means
 * "this token appeared", not "the learner retrieved this word unaided".
 * These checks withhold a Good review when the turn's own context shows the
 * token was not independent recall:
 *
 * - the item is the term the learner is ASKING ABOUT in a meaning /
 *   translation request ("C'est quoi le son ?", "what does X mean");
 * - the turn is an isolated token produced while a comprehension repair the
 *   learner opened is still unresolved ("I don't understand" → "salve" →
 *   "con"): a repetition attempt or a mishearing of the word being explained;
 * - the transcript was rejected by the ASR lane (`transcriptVerification`);
 * - the processor marked the item as part of a name / title / quoted phrase
 *   (`namePhrase`, e.g. "la" in "La Casa de Papel"), the phrase is in the
 *   learner text, and every occurrence of the item lies inside it: a
 *   mention, not recall. Capitalization is never used as evidence.
 *
 * They only ever turn a would-be review into display. They never create a
 * review, never change a grade, and never touch scheduling math. One-word
 * answers outside a repair episode, and full sentences inside one, keep their
 * normal qualification.
 */
import { containsLexicalForm, occursOnlyWithin } from './lexical-grounding.js';

/**
 * ASR-lane interface. `verified`: an independent recognizer agreed with, or
 * produced, the transcript. `unverified`: single-source recognition (e.g.
 * native Gemini input transcription) — gradeable, but the status must be
 * carried to the grader, not erased. `rejected`: the ASR lane decided the text
 * is not trustworthy learner speech; nothing about it may reach FSRS.
 * Absent = legacy caller; treated as `unverified`.
 */
export type TranscriptVerification = 'verified' | 'unverified' | 'rejected';

export interface IndependenceContext {
  learnerText: string;
  /** Previous accepted learner turns in the same session, oldest → newest, current excluded. */
  priorLearnerTexts?: string[];
  transcriptVerification?: TranscriptVerification;
}

export interface IndependenceItem {
  lemma: string;
  form?: string;
  /** Processor claim, verified against the learner text before use. */
  namePhrase?: string;
}

/** Learner turns we look back over for an open repair. */
export const REPAIR_LOOKBACK_TURNS = 3;

function normalize(text: string): string {
  return text.normalize('NFKC').replace(/[’‘`´]/g, "'").toLowerCase();
}

function compact(text: string): string {
  return normalize(text).replace(/[^\p{L}\p{N}']+/gu, '');
}

/**
 * The learner says they did not understand, or asks what something means /
 * how to say it. Matched on the compacted turn, anywhere, so lead-ins
 * ("sorry", "wait", "um") do not defeat it.
 */
const REPAIR_SIGNAL = new RegExp(
  [
    // English
    "i(do|did)?n'?tunderstand", 'idonotunderstand', "i(do|did)?n'?tget(it|that|you)",
    'whatdoyoumean', 'whatdoes.+mean', "what'?sthatmean", 'meaningof', 'howdoyousay', 'howdoisay',
    "what'?s(the|a)wordfor", 'whatisthewordfor', 'sayitagain', 'canyourepeat',
    // French
    'jenecomprendspas', 'jecomprendspas', "jen'?aipascompris", "j'?aipascompris", 'jenecomprenaispas',
    'queveutdire', 'veutdirequoi', "qu'?estcequeçaveutdire", 'quesignifie', 'commentondit', 'commentditon',
    'tupeuxrépéter', 'pouvezvousrépéter',
    // Spanish
    'noentiendo', 'nocomprendo', 'noentendí', 'noteentiendo', 'quésignifica', 'quesignifica',
    'quéquieredecir', 'quequieredecir', 'cómosedice', 'comosedice',
    // Portuguese
    'nãoentendi', 'naoentendi', 'nãoentendo', 'naoentendo', 'nãocompreendo', 'oquesignifica',
    'oquequerdizer', 'oquevocêquerdizer', 'oquevocêentende', 'comosediz',
    // German
    'ichversteh(e)?nicht', 'ichhabenichtverstanden', 'wasbedeutet', 'wiesagtman',
    // Russian
    'янепонимаю', 'янепонял', 'непонимаю', 'чтозначит', 'чтоозначает', 'каксказать',
    // Mandarin
    '听不懂', '不明白', '我不懂', '没听懂', '什么意思', '怎么说', '再说一遍',
  ].join('|'),
  'u',
);

export function isRepairSignal(text: string | undefined): boolean {
  if (!text?.trim()) return false;
  return REPAIR_SIGNAL.test(compact(text)) || queriedTerms(text).length > 0;
}

/**
 * A turn carrying at most one word-like unit. Uses ICU word segmentation so
 * unspaced scripts (Han, Thai, Japanese) are counted by words, not by spaces.
 */
export function isBareFragment(text: string, language?: string): boolean {
  let words = 0;
  try {
    const segmenter = new Intl.Segmenter(language || undefined, { granularity: 'word' });
    for (const segment of segmenter.segment(text.normalize('NFKC'))) {
      if (segment.isWordLike && ++words > 1) return false;
    }
  } catch {
    words = text.trim().split(/\s+/u).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  }
  return words <= 1;
}

/**
 * The repair is still open: a repair signal sits in the recent learner turns
 * and every learner turn after it was itself an isolated token (the learner
 * has not yet produced anything that resolves it).
 */
export function inOpenRepair(priorLearnerTexts: string[] | undefined, language?: string): boolean {
  const recent = (priorLearnerTexts ?? []).slice(-REPAIR_LOOKBACK_TURNS);
  for (let i = recent.length - 1; i >= 0; i--) {
    const turn = recent[i]!;
    if (isRepairSignal(turn)) return true;
    if (!isBareFragment(turn, language)) return false;
  }
  return false;
}

// Term slot: up to three words, stopping at punctuation.
const TERM = "([\\p{L}\\p{M}'’-]+(?:\\s+[\\p{L}\\p{M}'’-]+){0,2})";
const QUERY_FRAMES: RegExp[] = [
  // English
  new RegExp(`what\\s+does\\s+["«“]?${TERM}["»”]?\\s+mean`, 'u'),
  new RegExp(`what\\s+do\\s+you\\s+mean\\s+by\\s+["«“]?${TERM}`, 'u'),
  new RegExp(`(?:meaning|definition)\\s+of\\s+["«“]?${TERM}`, 'u'),
  new RegExp(`how\\s+do\\s+(?:you|i)\\s+say\\s+["«“]?${TERM}`, 'u'),
  new RegExp(`what\\s+is\\s+(?:a|an|the)\\s+${TERM}\\s*\\?\\s*$`, 'u'),
  // French
  new RegExp(`c'est\\s+quoi\\s+((?:(?:le|la|les|un|une)\\s+|l')?[\\p{L}\\p{M}'-]+)\\s*[?!.]*\\s*$`, 'u'),
  new RegExp(`qu'est-ce\\s+que\\s+c'est\\s+((?:(?:le|la|les|un|une)\\s+|l')?[\\p{L}\\p{M}'-]+)`, 'u'),
  new RegExp(`que\\s+(?:veut\\s+dire|signifie)\\s+["«“]?\\s*${TERM}`, 'u'),
  new RegExp(`${TERM}\\s*,?\\s*(?:ça\\s+|ca\\s+)?veut\\s+dire\\s+quoi`, 'u'),
  new RegExp(`(?:ça|ca|cela)\\s+veut\\s+dire\\s+quoi\\s*,?\\s*["«“]?${TERM}`, 'u'),
  new RegExp(`qu'est-ce\\s+que\\s+(?:ça|ca|cela)\\s+veut\\s+dire\\s*,?\\s*["«“]?${TERM}`, 'u'),
  new RegExp(`comment\\s+(?:on\\s+dit|dit-on)\\s+["«“]?${TERM}`, 'u'),
  // Spanish / Portuguese
  new RegExp(`qu[eé]\\s+(?:significa|quiere\\s+decir)\\s+["«“]?${TERM}`, 'u'),
  new RegExp(`c[oó]mo\\s+se\\s+dice\\s+["«“]?${TERM}`, 'u'),
  new RegExp(`o\\s+que\\s+(?:significa|quer\\s+dizer)\\s+["«“]?${TERM}`, 'u'),
  new RegExp(`como\\s+se\\s+diz\\s+["«“]?${TERM}`, 'u'),
  // German / Russian
  new RegExp(`was\\s+bedeutet\\s+["«“]?${TERM}`, 'u'),
  new RegExp(`wie\\s+sagt\\s+man\\s+["«“]?${TERM}`, 'u'),
  new RegExp(`что\\s+(?:значит|означает|такое)\\s+["«“]?${TERM}`, 'u'),
  new RegExp(`как\\s+сказать\\s+["«“]?${TERM}`, 'u'),
  // Mandarin (unspaced): the span before the frame is the asked-about term.
  /([\p{Script=Han}]{1,6})(?:是什么意思|什么意思|怎么说)/u,
  /什么是([\p{Script=Han}]{1,6})/u,
];

/** The asked-about spans of a meaning / translation request, if any. */
export function queriedTerms(text: string): string[] {
  const normalized = normalize(text);
  const spans: string[] = [];
  for (const frame of QUERY_FRAMES) {
    const match = normalized.match(frame);
    if (match?.[1]?.trim()) spans.push(match[1].trim());
  }
  return spans;
}

function itemIn(span: string, item: IndependenceItem, language?: string): boolean {
  return [item.form, item.lemma]
    .filter((c): c is string => !!c?.trim())
    .some((c) => containsLexicalForm(span, normalize(c), language));
}

/** Ground on the surface form when it is present; fall back to the lemma. */
function mentionOnly(item: IndependenceItem, text: string, language?: string): boolean {
  const phrase = item.namePhrase?.trim();
  if (!phrase) return false;
  const form = item.form?.trim();
  const ground = form && containsLexicalForm(text, form, language) ? form : item.lemma;
  return occursOnlyWithin(text, ground, phrase, language);
}

/**
 * Returns a display reason when the turn's context shows this item was not
 * independent recall, or null when nothing here withholds the review.
 */
export function independenceBlock(
  item: IndependenceItem,
  context: IndependenceContext,
  language?: string,
): string | null {
  if (context.transcriptVerification === 'rejected') {
    return 'Transcript rejected by ASR verification';
  }
  if (queriedTerms(context.learnerText).some((span) => itemIn(span, item, language))) {
    return 'Queried term in a meaning request is a mention, not recall';
  }
  if (mentionOnly(item, context.learnerText, language)) {
    return 'Part of a name/title/quoted phrase (processor-identified, grounded in learner text): a mention, not recall';
  }
  if (isBareFragment(context.learnerText, language) && inOpenRepair(context.priorLearnerTexts, language)) {
    return 'Isolated token during an unresolved comprehension repair is not independent recall';
  }
  return null;
}

/**
 * Prior learner turns from a frozen evidence-history snapshot whose last
 * entry is the current learner turn. Audio placeholders are stripped; turns
 * that carry no text are dropped rather than counted as fragments.
 */
export function priorLearnerTextsFrom(
  turns: { role: 'user' | 'assistant'; content: string }[],
): string[] {
  const learner = turns
    .filter((t) => t.role === 'user')
    .map((t) => t.content.replace(/^\[audio key=[^\]]*\]\s*/, '').trim());
  // The snapshot is taken after the current turn was appended.
  learner.pop();
  return learner.filter(Boolean).slice(-REPAIR_LOOKBACK_TURNS);
}

/**
 * Language support defaults and script-share telemetry. Learner requests and
 * comprehension signals govern support; measured script share is not itself
 * evidence that a learner understood or failed to understand a reply.
 * These presentation helpers do not award proficiency or change SRS scoring.
 */

/** CEFR independent/proficient users need no beginner default. */
export function isIndependentLevel(level: string): boolean {
  return /^(b1|b2|c1|c2)$/i.test(level);
}

/** Target-language share of tutor speech by CEFR level. */
export function targetShareForLevel(level: string): number {
  switch ((level || '').toLowerCase()) {
    case 'pre_a1': return 0.15;
    case 'a1': return 0.25;
    case 'a2': return 0.4;
    case 'b1': return 0.6;
    case 'b2': return 0.8;
    default: return 0.9; // c1, c2, unknown-high
  }
}

/**
 * Cap for learners we have almost no grading evidence on (fewer than 5
 * review logs → recentSuccess is null). Applies below B1 only: a selected
 * independent level must not be erased by missing review history. A2 starts
 * mostly-native and earns immersion — knowing vocabulary and following
 * spoken sentences are different skills, and the cost of starting too
 * easy is one slightly slow session; the cost of starting too hard is
 * the foreign-language wall.
 */
export const NEW_LEARNER_SHARE_CAP = 0.3;

/** How much one distress notch removes from the target share. */
const THROTTLE_STEP = 0.15;
export const MAX_THROTTLE_NOTCHES = 2;
const MIN_SHARE = 0.1;

export interface MixTargetInputs {
  userLevel: string;
  /** null when the learner has <5 review logs — triggers the new-learner cap. */
  recentSuccess: number | null;
  /** Session-local distress notches (0..MAX_THROTTLE_NOTCHES). */
  throttleNotches: number;
}

export function computeTargetShare(inputs: MixTargetInputs): number {
  let share = targetShareForLevel(inputs.userLevel);
  if (inputs.recentSuccess === null && !isIndependentLevel(inputs.userLevel)) {
    share = Math.min(share, NEW_LEARNER_SHARE_CAP);
  }
  share -= inputs.throttleNotches * THROTTLE_STEP;
  return Math.max(MIN_SHARE, share);
}

// Script ranges for languages whose writing system is distinct from the
// (Latin-script) native language. Latin-script targets (es, pt, fr, de…)
// can't be measured this cheaply — measureTargetShare returns null and
// the controller degrades to directive-only (no escalation).
// Exported 2026-07-10: lexical-lint.ts reuses these to score only
// target-script tokens (an all-English reply used to read as 100% OOV).
export const SCRIPT_RANGES: Record<string, RegExp> = {
  th: /[฀-๿]/,
  ru: /[Ѐ-ӿ]/,
  uk: /[Ѐ-ӿ]/,
  bg: /[Ѐ-ӿ]/,
  sr: /[Ѐ-ӿ]/,
  el: /[Ͱ-Ͽ]/,
  he: /[֐-׿]/,
  ar: /[؀-ۿ]/,
  hi: /[ऀ-ॿ]/,
  ko: /[가-힯ᄀ-ᇿ]/,
  ja: /[぀-ヿ一-鿿]/,
  zh: /[一-鿿]/,
};

const LATIN = /[A-Za-z]/;
const MIN_LETTERS_FOR_MEASUREMENT = 10;

/**
 * Fraction of a tutor reply written in the target language's script,
 * or null when unmeasurable (Latin-script target, or too little text).
 */
export function measureTargetShare(text: string, targetLangCode: string): number | null {
  const script = SCRIPT_RANGES[(targetLangCode || '').toLowerCase()];
  if (!script) return null;
  let target = 0;
  let native = 0;
  for (const ch of text) {
    if (script.test(ch)) target++;
    else if (LATIN.test(ch)) native++;
  }
  const total = target + native;
  if (total < MIN_LETTERS_FOR_MEASUREMENT) return null;
  return target / total;
}

/**
 * Find the first letter in `text` that belongs to neither the target
 * language's script, nor Latin (the native-English side), nor
 * digits/punctuation. Returns that char, or null if the text is clean.
 *
 * 2026-07-10: added as the deterministic guard behind the STT node's
 * transcription — the ASR prompt names both allowed languages, but the
 * model emitted actual THAI SCRIPT for a Mandarin utterance anyway
 * (live, zh session: "เรียนศิษย์บูชา"). A transcript in a script the
 * session can't contain is a hallucination by definition — the caller
 * rejects it and falls back to placeholder-only behavior, which is
 * strictly safer than anchoring the conversation on hallucinated Thai.
 */
export function findForeignScriptChar(text: string, targetIso: string): string | null {
  const target = SCRIPT_RANGES[(targetIso || '').toLowerCase()];
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue;                    // not a letter — fine
    if (/[a-zA-ZÀ-ɏ]/.test(ch)) continue;      // Latin (+ extensions) — native side
    if (target?.test(ch)) continue;                       // target script — fine
    return ch;                                            // letter in some OTHER script
  }
  return null;
}



export interface MixLineInputs {
  /** Pedagogical starting point, not evidence-backed proficiency. */
  teachingLevel?: string;
  /** Preserve the existing distress/support path regardless of starting point. */
  needsSupport?: boolean;
  targetShare: number;
  /** Measured share of the tutor's previous reply, or null if unmeasurable. */
  lastMeasuredShare: number | null;
  targetLanguage: string; // "Russian"
  nativeLanguage: string; // "English"
  /** Explicit session-local learner request to stay in the target language. */
  targetOnly?: boolean;
}

export type LanguageUsePreference = 'target_only' | 'native_help';

export interface LanguageUsePreferenceInputs {
  targetLanguage: string;
  nativeLanguage: string;
}

const LANGUAGE_ALIASES: Record<string, string[]> = {
  'mandarin chinese': ['中文', '汉语', '普通话'],
  mandarin: ['中文', '汉语', '普通话'],
  chinese: ['中文', '汉语', '普通话'],
  english: ['英语', '英文'],
};

function languagePattern(language: string): RegExp | null {
  const normalized = language
    .toLowerCase()
    .replace(/\b(?:chinese|language)\b/g, '')
    .trim();
  const aliasKey = language.toLowerCase().trim();
  const parts = [language.toLowerCase(), normalized, ...(LANGUAGE_ALIASES[aliasKey] ?? [])]
    .flatMap((value) => value.split(/\s+/))
    .filter((value, index, all) => value.length >= 2 && all.indexOf(value) === index)
    .map((value) => {
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return /[a-z0-9]/i.test(value) ? `\\b${escaped}\\b` : escaped;
    });
  if (parts.length === 0) return null;
  return new RegExp(`(?:${parts.join('|')})`, 'i');
}

export function detectLanguageUsePreference(
  text: string,
  inputs: LanguageUsePreferenceInputs,
): LanguageUsePreference | null {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  const target = languagePattern(inputs.targetLanguage);
  const native = languagePattern(inputs.nativeLanguage);
  const targetNamed = target ? target.test(normalized) : false;
  const nativeNamed = native ? native.test(normalized) : false;

  // Explicit polarity/requests outrank a mention of target-language practice.
  // In particular, "don't use English" must never clear Mandarin-only.
  if (nativeNamed && native) {
    const avoidNative = new RegExp(
      `(?:\\b(?:don't|do not|stop)\\s+(?:use|using|speak|speaking|explain|translate|repeat)\\b.{0,24}|\\b(?:no|without)\\s+|(?:不要|别|別).{0,8}(?:用|说|說|解释|解釋|重复|重複|翻译|翻譯).{0,8})${native.source}`,
      'i',
    );
    if (avoidNative.test(normalized)) return 'target_only';
    const requestNative = new RegExp(
      `(?:\\b(?:explain|translate|switch|tell|help)\\b.{0,48}|\\b(?:say|use)\\b.{0,24}|(?:请|請|用).{0,8})${native.source}|${native.source}\\s+please\\b`,
      'i',
    );
    if (requestNative.test(normalized)) return 'native_help';
    // "No, just English and French": naming both languages under only/just
    // keeps the session within the pair; it is not a target-only request.
    // (learner 2026-11-29, call example: this flipped French-only and the
    // anchor then withheld English while they asked what words meant.)
    if (targetNamed && !new RegExp(`\\bnot\\s+(?:in\\s+)?${native.source}`, 'i').test(normalized)) {
      return null;
    }
  }

  if (
    targetNamed &&
    /\b(?:only|just|all|entirely|exclusively)\b/.test(normalized) &&
    !/\b(?:not|don't|do not|stop)\b.{0,24}\b(?:only|just|all|entirely|exclusively)\b/.test(
      normalized,
    )
  ) {
    return 'target_only';
  }
  if (
    targetNamed &&
    /(?:只用|只说|只講|只讲|全程用|全部用|不要用|别用|別用).{0,12}(?:中文|汉语|普通话|英语|英文)|(?:中文|汉语|普通话).{0,8}(?:只|全程|全部)/.test(
      normalized,
    )
  ) {
    return 'target_only';
  }
  if (
    targetNamed &&
    (/\b(?:let'?s|can we|could we|may we|please|i(?:'d| would)? like to|i want to)\b.{0,60}\b(?:do|have|try|start|practice|speak|talk|chat|converse|conversation)\b/.test(
      normalized,
    ) ||
      /\b(?:conversation|practice|speaking|chat|talk)\b.{0,24}\bplease\b/.test(normalized))
  ) {
    return 'target_only';
  }
  if (
    targetNamed &&
    /\b(?:no|without|don't use|do not use|stop using)\s+(?:english|my native|native)\b/.test(
      normalized,
    )
  ) {
    return 'target_only';
  }
  if (
    /\b(?:target language|the language)\s+only\b/.test(normalized) ||
    /\b(?:no|without)\s+(?:english|my native|native)\b/.test(normalized)
  ) {
    return 'target_only';
  }

  if (
    nativeNamed &&
    (/\b(?:explain|say|tell|help|translate|switch|use|in)\b/.test(normalized) ||
      /(?:解释|說|说|翻译|翻譯|用).{0,8}(?:英语|英文)/.test(normalized))
  ) {
    return 'native_help';
  }
  if (/\b(?:in english|use english|explain in my native|native language help)\b/.test(normalized)) {
    return 'native_help';
  }

  return null;
}

/**
 * Session-local support note for a processor difficulty_adjustment trigger.
 * Must agree with the language anchor: inside an explicit target-only
 * session, "easier" means simpler target language, not a native switch.
 */
export function buildSupportNudge(
  direction: 'easier' | 'harder',
  inputs: { targetLanguage: string; targetOnly?: boolean },
): string {
  if (direction === 'harder') {
    return 'For the current exchange, offer a more challenging response within their topic. Follow their next request; this does not change their level.';
  }
  return inputs.targetOnly
    ? `For the current exchange, simplify the wording in ${inputs.targetLanguage}. Follow their next request; this does not change their level.`
    : 'For the current exchange, simplify the wording and offer brief native-language help if wanted. Follow their next request; this does not change their level.';
}

/**
 * Presentation-only language support. Script share is telemetry, not evidence
 * of comprehension: a short successful target-language reply can be 100%.
 * Learner requests and actual support signals outrank the default band.
 */
export function buildMixLine(inputs: MixLineInputs): string {
  const { targetShare, targetLanguage, nativeLanguage, targetOnly } = inputs;

  if (targetOnly) {
    return `The learner explicitly requested ${targetLanguage}-only. Do not switch to ${nativeLanguage} because of level, mistakes, hesitation, measured language share, or [COACH] defaults. If meaning breaks, simplify in ${targetLanguage}; use ${nativeLanguage} only if they explicitly ask for it.`;
  }


  if (inputs.teachingLevel === 'a2' && !inputs.needsSupport) {
    return `Use a short, meaningful ${targetLanguage} sentence or question, with ${nativeLanguage} help as needed. Do not restart isolated-word basics merely because review history is missing. Follow the learner's latest request and simplify when comprehension breaks.`;
  }
  if ((inputs.teachingLevel === 'a2' && inputs.needsSupport) || targetShare < 0.35) {
    return `Speak ${nativeLanguage} by default. Use at most one short ${targetLanguage} word or phrase this turn, and give its ${nativeLanguage} meaning immediately. Never answer with a paragraph in ${targetLanguage}. If they look confused, stay in ${nativeLanguage} and make the next move easy.`;
  }
  if (targetShare < 0.6) {
    return `Keep the conversation in ${nativeLanguage} unless a small ${targetLanguage} moment earns its place. Use at most one short ${targetLanguage} sentence or phrase per turn, followed immediately by ${nativeLanguage} meaning. Never stack two unexplained ${targetLanguage} sentences. The learner should understand the point and get an easy reply opportunity.`;
  }
  if (targetShare < 0.85) {
    return `Speak mostly ${targetLanguage}, in simple short sentences. Switch to ${nativeLanguage} the moment they show signs of not following.`;
  }
  return `Stay in ${targetLanguage}. Use ${nativeLanguage} only if they are clearly lost.`;
}

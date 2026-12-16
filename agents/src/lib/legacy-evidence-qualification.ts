// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { voiceToGrade, type FSRSGrade, type VoicePerformance } from './fsrs.js';
import { independenceBlock, type TranscriptVerification } from './grading-eligibility.js';
import { containsLexicalForm, lexicalTokens } from './lexical-grounding.js';

export interface LegacyLexemeEvidence {
  lemma: string;
  form?: string;
  language?: string;
  performance: string;
  pos?: string;
  expectedTargetLemma?: string;
  grammarRule?: { rule: string; example: string };
  /**
   * Processor claim: the tutor's recent turn already said this lexeme, as this exact tutor word (any
   * inflection: "communicatifs" for learner "communicatif"). Honoured only when it is a bounded token of
   * the tutor text the grader holds; otherwise ignored. Optional (older outputs lack it).
   */
  tutorForm?: string;
  /**
   * Processor claim: this word is only part of a name, title or quoted phrase ("La Casa de Papel"), copied
   * as written. Honoured only when the phrase is in the learner text and covers every occurrence. Optional.
   */
  namePhrase?: string;
}

export interface LegacyEvidenceContext {
  strictRecall?: boolean;
  learnerText?: string;
  tutorRecentText?: string;
  targetIso: string;
  nativeIso?: string;
  /** Text recognition never establishes acoustic speed, struggle or tone. */
  modality?: 'text' | 'audio';
  /**
   * Surface forms of the OTHER target-language words the processor found in
   * this same utterance. A native-language word only counts as a reach for a
   * missing target word when the learner was demonstrably speaking the target
   * language around it ("Я хочу water"); "I listen music" is just English.
   */
  otherTargetForms?: string[];
  /** Bridge line: previous accepted learner turns and the ASR verdict. Carried for callers; the grading policy here does not use them (see TODO.md, integration notes). */
  priorLearnerTexts?: string[];
  /** ASR-lane verdict for learnerText; carried here so it cannot be erased before grading. */
  transcriptVerification?: TranscriptVerification;
}

export interface LegacyEvidenceQualification {
  action: 'review' | 'exposure' | 'display';
  structuredError: boolean;
  reason: string;
  /**
   * Label to grade with when the raw label carries a qualifier the evidence
   * cannot support (e.g. "instant" from a text transcript). Absent: grade
   * the item's own label.
   */
  gradeAs?: VoicePerformance['performance'];
  /**
   * The tutor said this word recently and the learner then used it
   * correctly inside a sentence of their own. That is weak evidence: it may
   * only refresh a word that is already on the learner's schedule, and never
   * above Hard. On a word with no prior production it stays exposure.
   */
  recycled?: boolean;
}

const CORRECT_PERFORMANCES = new Set([
  'correct',
  'correct_instant',
  'correct_struggled',
  'correct_use',
]);

const FAILURE_PERFORMANCES = new Set(['recall_fail', 'native_substitution']);

const META_PATTERNS = [
  /^(ok|okay|yes|yeah|yep|sure|continue|next|goon|let'?scontinue)$/u,
  /^(whatdoes.+mean|howdoyousay.+|teachme.+|sayitagain|repeat|again)$/u,
  /^(嗯+|呃+|哦+|啊+|好|好的|可以|行)$/u,
  /^(啊|嗯|呃|哦|好|好的|可以|行)?(我们)?继续(吧)?$/u,
  /(怎么说|什么意思|教我|再说一遍|重复一遍)/u,
];

function compactUtterance(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}']+/gu, '');
}

/**
 * A question ABOUT a word, anywhere in the turn ("Sorry, what does библиотека
 * mean?"). The anchored English pattern above missed any lead-in, so the word
 * being asked about was graded as a correct production of a word the learner
 * had just said they don't know (seen with a real model, 2026-11-20). Matched
 * on the compacted utterance (lowercase, no spaces or punctuation). Mandarin
 * frames are in META_PATTERNS above.
 */
const WORD_QUESTION = new RegExp([
  // English
  'whatdoes.+mean', 'whatsthatmean', 'whatdoyoumeanby', 'meaningof',
  'howdoyousay', 'howdoisay', 'howwouldisay', 'whatsthewordfor', 'whatisthewordfor',
  // Russian
  'чтозначит', 'чтоозначает', 'каксказать', 'какбудет',
  // Spanish, Portuguese, French, German
  'quésignifica', 'quesignifica', 'quéquieredecir', 'quequieredecir', 'cómosedice', 'comosedice',
  'oquesignifica', 'comosediz', 'queveutdire', 'commentondit', 'commentditon',
  'wasbedeutet', 'wiesagtman',
].join('|'), 'u');

function isMetaOrBackchannel(text: string): boolean {
  const compact = compactUtterance(text);
  if (!compact) return true;
  return META_PATTERNS.some((pattern) => pattern.test(compact)) || WORD_QUESTION.test(compact);
}

/** A quoted correction is about the transcription, not use of either word. */
export function isRepairMention(text: string, form: string, language: string): boolean {
  return text.normalize('NFKC').toLowerCase().split(/[.!?;\n]+/u).some(clause =>
    containsLexicalForm(clause, form, language) && (
      /\b(?:i (?:said|meant|didn['’]t say)(?!\s+that\b)|did (?:you|i) say|you (?:heard|misheard)|(?:eu )?(?:disse|quis dizer)(?!\s+que\b)|vs|versus)\b/u.test(clause) ||
      /^\s*[^\s,]+,?\s+(?:not|não)\s+[^\s,]+\s*$/u.test(clause)
    ));
}

function groundedIn(text: string, item: Pick<LegacyLexemeEvidence, 'form' | 'lemma'>, language?: string): boolean {
  const candidates = [item.form, item.lemma].filter(
    (candidate): candidate is string => !!candidate?.trim(),
  );
  return candidates.some((candidate) => containsLexicalForm(text, candidate, language));
}

/**
 * How the tutor's recent text supplied this item, or null. `exact`: the surface form or lemma is a bounded
 * token there. `processor`: the processor named the tutor's word for this lexeme (an inflection the surface
 * check cannot see) and that word is really in the tutor text. The code only verifies the quote; no
 * string-similarity guess is made (stems cannot separate pasta/pasto or livre/livrer).
 */
export function tutorSupply(
  item: Pick<LegacyLexemeEvidence, 'form' | 'lemma' | 'tutorForm'>,
  tutorRecentText: string | undefined,
  language?: string,
): { kind: 'exact' | 'processor'; tutorForm?: string } | null {
  if (!tutorRecentText?.trim()) return null;
  if (groundedIn(tutorRecentText, item, language)) return { kind: 'exact' };
  const tutorForm = item.tutorForm?.trim();
  if (tutorForm && containsLexicalForm(tutorRecentText, tutorForm, language)) return { kind: 'processor', tutorForm };
  return null;
}

export function wasSuppliedByTutor(
  item: LegacyLexemeEvidence,
  tutorRecentText: string | undefined,
  language?: string,
): boolean {
  return tutorSupply(item, tutorRecentText, language) !== null;
}

export function qualifyLegacyEvidence(
  item: LegacyLexemeEvidence,
  context: LegacyEvidenceContext,
): LegacyEvidenceQualification {
  const learnerText = context.learnerText?.trim();
  const itemLanguage = item.language?.toLowerCase();
  const targetIso = context.targetIso.toLowerCase();
  const nativeIso = context.nativeIso?.toLowerCase();

  if (!learnerText) {
    return { action: 'display', structuredError: false, reason: 'No grounded learner text' };
  }
  if (context.transcriptVerification === 'rejected') {
    return { action: 'display', structuredError: false, reason: 'Transcript rejected by ASR verification' };
  }

  if (context.strictRecall && context.transcriptVerification === 'unverified') {
    return { action: 'display', structuredError: false, reason: 'Uncorroborated transcript' };
  }
  // A model saying “forgot” is insufficient if the learner actually produced
  // the requested dictionary form. Retain the observation, not a lexical lapse.
  if (context.strictRecall && item.performance === 'recall_fail' &&
      containsLexicalForm(learnerText, item.lemma, targetIso)) {
    return { action: 'display', structuredError: false, reason: 'Target lemma present despite lapse claim' };
  }
  const isNativeSubstitution = item.performance === 'native_substitution';
  const isTargetLanguage = !itemLanguage || itemLanguage === targetIso;
  const languageForGrounding = isNativeSubstitution ? nativeIso : itemLanguage || targetIso;

  if (!groundedIn(learnerText, item, languageForGrounding)) {
    return {
      action: 'display',
      structuredError: false,
      reason: 'Lexeme not grounded in learner text',
    };
  }
  // Containment grounds the actual surface form, not the dictionary lemma.
  // Requiring both to appear rejects normal inflection (хочу -> хотеть).
  // Semantic form/lemma certification remains a separate unresolved gate;
  // this bounded legacy repair does not claim to certify those associations.
  if (isMetaOrBackchannel(learnerText) || /^(嗯+|呃+|哦+|啊+)$/u.test(compactUtterance(item.form || item.lemma))) {
    return { action: 'display', structuredError: false, reason: 'Meta request or backchannel' };
  }
  if (context.strictRecall && isRepairMention(learnerText, item.form || item.lemma, targetIso)) {
    return { action: 'display', structuredError: false, reason: 'Quoted speech repair' };
  }
  if (isNativeSubstitution) {
    // A reach for a missing word is only evidence about the TARGET word when
    // the learner was speaking the target language around it, and the
    // processor named which target word they needed. Otherwise the learner
    // is simply speaking their own language, which is not forgetting.
    const reachedMidSentence = (context.otherTargetForms ?? []).some(
      (form) => !!form.trim() && containsLexicalForm(learnerText, form, targetIso),
    );
    if (!item.expectedTargetLemma?.trim() || !reachedMidSentence) {
      return {
        action: 'display',
        structuredError: false,
        reason: 'Native-language speech without a grounded target-language reach',
      };
    }
    return {
      action: 'review',
      structuredError: false,
      reason: 'Reached for a native word inside a target-language sentence',
    };
  }
  if (!isTargetLanguage) {
    return { action: 'display', structuredError: false, reason: 'Lexeme is not target language' };
  }
  if (item.performance === 'wrong_use') {
    // A wrong form or usage is a grammar/usage signal, not evidence that the
    // word itself was forgotten (the shadow evidence policy draws the same
    // line: errorDomain=grammar never yields a lexical grade). It feeds the
    // structured-error channel so remediation can form.
    return { action: 'display', structuredError: true, reason: 'Grounded usage error' };
  }
  if (FAILURE_PERFORMANCES.has(item.performance)) {
    // Failing even right after the tutor modelled the word is real signal,
    // so the echo check below deliberately does not apply to failures.
    return { action: 'review', structuredError: false, reason: 'Grounded failed retrieval' };
  }
  if (!CORRECT_PERFORMANCES.has(item.performance)) {
    // Includes wrong_tone: tone is not observable in a text transcript.
    return {
      action: 'display',
      structuredError: false,
      reason: 'Legacy analysis cannot deterministically certify this label',
    };
  }
  // Text cannot certify acoustic fluency: grade the production itself, and
  // keep "struggled" only when the struggle is visible in the transcript.
  const gradeAs: LegacyEvidenceQualification['gradeAs'] | undefined =
    context.modality !== 'text'
      ? undefined
      : item.performance === 'correct_instant'
        ? 'correct'
        : item.performance === 'correct_struggled'
          ? textShowsStruggle(learnerText) ? 'correct_struggled' : 'correct'
          : undefined;
  // `correct` is the processor's default label for text input: it says the token appeared, not that it was
  // retrieved unaided. Withhold the review when the turn's own context shows it was not independent recall
  // (the asked-about word of a meaning question, a lone token inside an unresolved repair, a name/title).
  // Only ever review -> display; never touches a grade or scheduling.
  const blocked = independenceBlock(
    item,
    {
      learnerText,
      priorLearnerTexts: context.priorLearnerTexts,
      transcriptVerification: context.transcriptVerification,
    },
    itemLanguage || targetIso,
  );
  const supplied = tutorSupply(item, context.tutorRecentText, targetIso);
  if (supplied) {
    if (!context.strictRecall && !blocked && usedInOwnSentence(learnerText, context.tutorRecentText ?? '', targetIso)) {
      return {
        action: 'review',
        structuredError: false,
        reason: 'Tutor-recycled word used correctly in the learner\'s own sentence',
        recycled: true,
        ...(gradeAs ? { gradeAs } : {}),
      };
    }
    return {
      action: 'exposure',
      structuredError: false,
      reason:
        supplied.kind === 'exact'
          ? 'Tutor supplied the lexical form'
          : `Tutor supplied the lexeme as "${supplied.tutorForm}" (processor-identified, quote grounded in tutor text)`,
    };
  }
  if (blocked) return { action: 'display', structuredError: false, reason: blocked };
  return {
    action: 'review',
    structuredError: false,
    reason: 'Grounded independent production',
    ...(gradeAs ? { gradeAs } : {}),
  };
}

/** Hesitation that survives transcription: ellipses, fillers, false starts. */
const TEXT_STRUGGLE = /(\.\.\.|…|(?<![\p{L}])(uh+|um+|erm+|hmm+|э+|эм+|мм+|ээ+|ehm+|eh+)(?![\p{L}])|(?<![\p{L}])\p{L}{1,4}-\s)/iu;

function textShowsStruggle(learnerText: string): boolean {
  if (TEXT_STRUGGLE.test(learnerText)) return true;
  const tokens = lexicalTokens(learnerText);
  // Immediate repetition of a word ("хочу хочу воду") is a restart.
  return tokens.some((t, i) => i > 0 && t === tokens[i - 1]);
}

/**
 * The learner did more than repeat the tutor: at least two words, and at
 * least one of them is theirs rather than copied from the tutor's turn.
 */
function usedInOwnSentence(learnerText: string, tutorText: string, language: string): boolean {
  const learner = lexicalTokens(learnerText, language);
  if (learner.length < 2) return false;
  const tutor = new Set(lexicalTokens(tutorText, language));
  return learner.some((t) => !tutor.has(t));
}

/**
 * The FSRS grade a qualified legacy item earns, or null when it earns none.
 * This is the single decision updateSRSFromAnalysis applies after loading the
 * learner's card, kept pure so its behaviour is testable without a database.
 */
export function gradeLegacyEvidence(
  item: Pick<LegacyLexemeEvidence, 'performance'> & { confidence?: VoicePerformance['confidence'] },
  qualification: LegacyEvidenceQualification,
  card: { reps: number } | null | undefined,
  modality?: LegacyEvidenceContext['modality'],
): FSRSGrade | null {
  if (qualification.action !== 'review') return null;
  // Recycled words refresh only words the learner has produced before.
  if (qualification.recycled && !(card && card.reps > 0)) return null;
  const grade = voiceToGrade({
    performance: (qualification.gradeAs ?? item.performance) as VoicePerformance['performance'],
    confidence: modality === 'text' ? undefined : item.confidence,
  });
  return qualification.recycled ? (Math.min(grade, 2) as FSRSGrade) : grade;
}


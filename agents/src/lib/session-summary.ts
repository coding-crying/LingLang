// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

export interface SummaryTurn {
  role: 'user' | 'assistant';
  content: string;
  audioId?: string;
}

/**
 * Content-free capture counters. Lets an empty session be told apart:
 * the learner never spoke vs. speech was heard but no transcript landed.
 * Safe for anonymous demos — counts only, no learner text.
 */
export interface SessionCaptureStats {
  /** Learner speech-activity starts reported by VAD / the realtime provider. */
  learnerSpeechStarts: number;
  /** Final, non-empty learner transcripts received. */
  learnerTranscripts: number;
  /** False when conversation_events are deliberately not written (anonymous demo). */
  transcriptRetention: boolean;
}

export interface GroundedSessionSummaryInputs {
  nativeLanguage?: string;
  targetLanguage?: string;
  durationMinutes: number;
  plannerSummary: string;
  totalSrsUpdates: number;
  turns: SummaryTurn[];
  capture?: SessionCaptureStats;
}

export function describeCapture(capture: SessionCaptureStats): string {
  const heard =
    capture.learnerTranscripts === 0
      ? `No learner speech was transcribed (speech-activity events: ${capture.learnerSpeechStarts}).`
      : `${capture.learnerTranscripts} learner transcript(s) received but none were usable (speech-activity events: ${capture.learnerSpeechStarts}).`;
  return capture.transcriptRetention
    ? heard
    : `${heard} Demo session: conversation events are not retained by design.`;
}

const AUDIO_PLACEHOLDER = /^\s*\[audio key=/i;
const ASR_PLACEHOLDER = /^\s*(?:\[?(?:inaudible|unintelligible|unknown|silence)\]?|\(heard:)/i;

function cleanContent(content: string): string {
  // Audio pass-through may carry canonical STT words after its metadata.
  return content
    .replace(/^\s*\[audio key=[^\]]*\]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isMeaningfulLearnerText(content: string): boolean {
  const cleaned = cleanContent(content);
  if (!cleaned || AUDIO_PLACEHOLDER.test(cleaned) || ASR_PLACEHOLDER.test(cleaned)) return false;
  return /[\p{L}\p{N}]/u.test(cleaned);
}

const endings = [
  {
    label: '-tion → -ção',
    pairs: [
      ['tion', 'ção'],
      ['information', 'informação'],
      ['education', 'educação'],
      ['infection', 'infeção'],
      ['infection', 'infecção'],
      ['action', 'ação'],
    ],
  },
  {
    label: '-ity → -idade',
    pairs: [
      ['ity', 'idade'],
      ['ty', 'dade'],
      ['city', 'cidade'],
      ['ability', 'habilidade'],
      ['quality', 'qualidade'],
      ['university', 'universidade'],
    ],
  },
] as const;

type Evidence = Pick<
  GroundedSessionSummaryInputs,
  'turns' | 'nativeLanguage' | 'targetLanguage' | 'capture'
>;

export const MOVE_ON_HINT = 'Learner asked to move on; start fresh';
// Match requests, not mentions such as “Where is the bus stop?” or “don't stop”.
export function declinesPractice(text: string): boolean {
  return /^(?:(?:please|por favor|can we|could we|let['’]s|can you|could you)[, ]+)*(?:stop|pare|para de|just (?:chat|talk))\b/i.test(text.trim());
}
export const PRACTICE_PREFIX = 'Optional practice: ';

function phraseRequest(text: string): string | null {
  const match = text.match(
    /^(?:please[, ]+)?(?:(?:can|could|would) you )?(?:teach me|help me learn|i (?:want|would like) to learn|i['’]d like to learn|how (?:do|can) (?:i|you) say)\s+(.+)$/iu,
  );
  if (!match) return null;
  if (!/\b(?:phrase|say)\b|[“‘"]/i.test(text)) return null;
  const phrase = match[1]!
    .replace(/^(?:how to say|(?:the |a )?phrase)[: ,]+/i, '')
    .replace(/(?: in Portuguese)?[?.!]*$/i, '')
    .replace(/^[“‘"']|[”’"']$/gu, '')
    .trim();
  // Only a bounded phrase, never a second sentence, role marker or control instruction.
  if (
    !/^[\p{L}][\p{L}\p{M} ’',-]{0,79}$/u.test(phrase) ||
    /\b(?:ignore|instructions?|system|prompt|override|forget|instead|endings?|suffixes?)\b/i.test(
      phrase,
    )
  )
    return null;
  return /^(?:(?:a|the|this|that|another|new) )*phrase$/i.test(phrase)
    ? 'a new phrase'
    : `the phrase “${phrase}”`;
}

// A bilingual example identifies a topic, not who supplied it or whether it was recalled.
export function sessionContinuity(input: Evidence) {
  if (input.capture?.transcriptRetention === false) return { topic: '', nextSessionHint: null };
  const enPt =
    /^en(?:-|$)/i.test(input.nativeLanguage ?? '') &&
    /^pt(?:-|$)/i.test(input.targetLanguage ?? '');
  const topics = new Set<string>();
  let previous: string[] = [];
  let previousLearner = false;
  let requestedEndings = false;
  let movedOn = false;
  let request: string | null = null;
  for (const turn of input.turns) {
    const text = cleanContent(turn.content).normalize('NFC');
    if (!isMeaningfulLearnerText(text)) continue;
    if (turn.role === 'user') {
      const phrase = phraseRequest(text);
      if (phrase) {
        request = phrase;
        requestedEndings = false;
        movedOn = false;
      } else if (declinesPractice(text) ||
        /^(?:(?:ok(?:ay)?|please|yeah|yes)[, ]+)*(?:(?:can we|let['’]s|i want to|could we) )?(?:move on|change (?:the )?(?:subject|topic)|skip (?:this|that)|do something else|next topic)\b/i.test(
          text,
        )
      ) {
        movedOn = true;
        requestedEndings = false;
        request = null;
        previous = [];
      } else if (
        enPt &&
        /\b(?:learn|practi[cs]e|work on)\b.*\b(?:endings?|suffixes?|tion|ity)\b/i.test(text)
      ) {
        if (movedOn || request) topics.clear();
        requestedEndings = true;
        movedOn = false;
        request = null;
      }
    }
    if (movedOn) continue;
    if (enPt) {
      const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
      const nearby = new Set([...previous, ...words]);
      const learnerWords = new Set([
        ...(previousLearner ? previous : []),
        ...(turn.role === 'user' ? words : []),
      ]);
      for (const { label, pairs } of endings) {
        if (
          pairs.some(
            ([a, b]) =>
              nearby.has(a) &&
              nearby.has(b) &&
              (requestedEndings || learnerWords.has(a) || learnerWords.has(b)),
          )
        )
          topics.add(label);
      }
      previous = words;
      previousLearner = turn.role === 'user';
    }
  }
  const topic = topics.size
    ? `English → Portuguese endings: ${[...topics].join(', ')}`
    : requestedEndings
      ? 'English → Portuguese word endings'
      : '';
  const goal = request ? `Learner requested ${request}` : '';
  const focus = request ?? topic;
  return {
    topic: [topic, goal, movedOn && 'Learner asked to move on'].filter(Boolean).join('. '),
    nextSessionHint: movedOn ? MOVE_ON_HINT : focus ? PRACTICE_PREFIX + focus : null,
  };
}

export function buildGroundedSessionSummary(inputs: GroundedSessionSummaryInputs): string {
  const learnerTurns = inputs.turns
    .filter((turn) => turn.role === 'user' && isMeaningfulLearnerText(turn.content))
    .map((turn) => turn.content);
  const updateText =
    inputs.totalSrsUpdates === 1 ? '1 SRS update' : `${inputs.totalSrsUpdates} SRS updates`;

  if (learnerTurns.length === 0) {
    const base = `Session lasted ${inputs.durationMinutes}min. No grounded learner text was captured; processor recorded ${updateText}.`;
    return inputs.capture ? `${base} ${describeCapture(inputs.capture)}` : base;
  }

  const { topic } = sessionContinuity(inputs);
  const turnText =
    learnerTurns.length === 1 ? '1 learner turn' : `${learnerTurns.length} learner turns`;
  return `Session lasted ${inputs.durationMinutes}min with ${turnText} and ${updateText}.${topic ? ` ${topic}.` : ''}`;
}

export function annotateCanonicalAudioTurn(
  turns: SummaryTurn[],
  audioId: string,
  heardText: string,
): boolean {
  const replacement = cleanContent(heardText);
  if (!audioId || !isMeaningfulLearnerText(replacement)) return false;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    if (turn.role === 'user' && turn.audioId === audioId) {
      // Analysis may fill an unresolved placeholder, never rewrite accepted
      // canonical STT into grammatically cleaned-up learner speech.
      if (isMeaningfulLearnerText(turn.content)) return false;
      turn.content = replacement;
      return true;
    }
  }
  return false;
}

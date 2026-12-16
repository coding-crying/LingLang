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
const MAX_EXCERPT_CHARS = 180;

function cleanContent(content: string): string {
  // Audio pass-through may carry canonical STT words after its metadata.
  return content.replace(/^\s*\[audio key=[^\]]*\]\s*/i, '').replace(/\s+/g, ' ').trim();
}

function isMeaningfulLearnerText(content: string): boolean {
  const cleaned = cleanContent(content);
  if (!cleaned || AUDIO_PLACEHOLDER.test(cleaned) || ASR_PLACEHOLDER.test(cleaned)) return false;
  return /[\p{L}\p{N}]/u.test(cleaned);
}

function quoteExcerpt(content: string): string {
  const cleaned = cleanContent(content);
  const excerpt =
    cleaned.length > MAX_EXCERPT_CHARS ? `${cleaned.slice(0, MAX_EXCERPT_CHARS - 1)}...` : cleaned;
  return `"${excerpt.replace(/"/g, "'")}"`;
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

  const sampleIndexes = [
    0,
    Math.floor((learnerTurns.length - 1) / 2),
    learnerTurns.length - 1,
  ].filter((index, position, all) => all.indexOf(index) === position);
  const excerpts = sampleIndexes.map((index) => quoteExcerpt(learnerTurns[index]!));
  const turnText = learnerTurns.length === 1 ? '1 learner turn' : `${learnerTurns.length} learner turns`;
  return `Session lasted ${inputs.durationMinutes}min with ${turnText} and ${updateText}. Representative learner text: ${excerpts.join('; ')}.`;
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

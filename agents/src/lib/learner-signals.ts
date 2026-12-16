/**
 * Learner signals that need no model: how long the learner's replies are and
 * how much of them is in the target language. Counted from the recognised
 * text with the same classifier that measures the tutor's replies
 * (lib/target-coverage.ts).
 *
 * In bridge mode these reach the tutor as one coarse line of fact in the
 * planner's note, and decide "the learner is not speaking the language"
 * together with the decision model. What to do about them is the tutor's call.
 */
export interface LearnerTurnMeasure {
  words: number;
  targetWords: number;
  nativeWords: number;
}

// Few, wide bands on purpose: replayed on the first live call, finer ones
// changed the line on five of nine turns, and every change is a new packet.
export type LengthBand = 'one_or_two' | 'longer';
export type ShareBand = 'little' | 'some' | 'mostly';

export interface LearnerSnapshot {
  turns: number;
  medianWords: number;
  /** Target-language words / all words over the recent turns. */
  targetShare: number;
  lengthBand: LengthBand;
  shareBand: ShareBand;
}

/**
 * Recognisers lean toward the learner's native language ("Não." heard as
 * "Now."), so of two hearings of one turn the one with more target-language
 * words is kept; with none either way, the fuller one.
 */
export function pickHearing(measures: LearnerTurnMeasure[]): LearnerTurnMeasure | null {
  let best: LearnerTurnMeasure | null = null;
  for (const measure of measures) {
    if (
      !best ||
      measure.targetWords > best.targetWords ||
      (measure.targetWords === best.targetWords && measure.words > best.words)
    ) {
      best = measure;
    }
  }
  return best;
}

const MIN_TURNS = 3;

export class LearnerSignals {
  private readonly recent: LearnerTurnMeasure[] = [];
  constructor(private readonly size = 6) {}

  add(turn: LearnerTurnMeasure): void {
    if (turn.words <= 0) return;
    this.recent.push(turn);
    while (this.recent.length > this.size) this.recent.shift();
  }

  snapshot(): LearnerSnapshot | null {
    if (this.recent.length === 0) return null;
    const lengths = this.recent.map((turn) => turn.words).sort((a, b) => a - b);
    const mid = Math.floor(lengths.length / 2);
    const medianWords = lengths.length % 2 ? lengths[mid]! : Math.round((lengths[mid - 1]! + lengths[mid]!) / 2);
    const words = this.recent.reduce((sum, turn) => sum + turn.words, 0);
    const target = this.recent.reduce((sum, turn) => sum + turn.targetWords, 0);
    const targetShare = words > 0 ? Math.round((target / words) * 100) / 100 : 0;
    return {
      turns: this.recent.length,
      medianWords,
      targetShare,
      lengthBand: medianWords <= 2 ? 'one_or_two' : 'longer',
      shareBand: targetShare < 0.2 ? 'little' : targetShare < 0.6 ? 'some' : 'mostly',
    };
  }

  /**
   * One line for the tutor, in coarse bands so that it changes rarely (every
   * change is a new packet in the tutor's context). Null until there are
   * enough turns to call it a pattern.
   */
  factLine(targetLanguage: string): string | null {
    const snap = this.snapshot();
    if (!snap || snap.turns < MIN_TURNS) return null;
    const share = {
      little: `little or no ${targetLanguage}`,
      some: `some ${targetLanguage}, mixed with their own language`,
      mostly: `mostly ${targetLanguage}`,
    }[snap.shareBand];
    const length = snap.lengthBand === 'one_or_two' ? 'mostly one or two words; ' : '';
    return `Learner's recent replies (counted from the transcript): ${length}${share}.`;
  }
}

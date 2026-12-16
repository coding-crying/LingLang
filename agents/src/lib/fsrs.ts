/**
 * FSRS (Free Spaced Repetition Scheduler) implementation for LingLang.
 *
 * Maps voice conversation performance to FSRS grades (1-4) and applies
 * the FSRS algorithm to compute new stability/difficulty/due date.
 *
 * Based on the FSRS v5 algorithm parameters from open-spaced-repetition.
 */

// ============================================================================
// TYPES
// ============================================================================

export type FSRSGrade = 1 | 2 | 3 | 4;
// 1 = Again (failed), 2 = Hard, 3 = Good, 4 = Easy

export type FSRSState = 0 | 1 | 2 | 3;
// 0 = New, 1 = Learning, 2 = Review, 3 = Relearning

export interface FSRSParams {
  /** Requested retention (0-1), default 0.9 */
  requestRetention: number;
  /** Maximum interval in days */
  maximumInterval: number;
  /** W18: Initial stability for Again (new card) */
  w0: number;
  /** W1: Initial stability for Hard */
  w1: number;
  /** W2: Initial stability for Good */
  w2: number;
  /** W3: Initial stability for Easy */
  w3: number;
  /** W4: initial difficulty base, D0(G) = w4 - e^((G-1)·w5) + 1 */
  w4: number;
  /** W5: initial difficulty grade exponent (see w4) */
  w5: number;
  /** W6: difficulty change per grade step, ΔD = -w6·(G-3), linearly damped toward 10 */
  w6: number;
  /** W7: mean-reversion weight toward D0(Easy) */
  w7: number;
  /**
   * W8: Hard penalty, multiplies the stability GROWTH term on a Hard review.
   * Must be < 1 so Hard grows stability less than Good (FSRS reference:
   * next_recall_stability's hard_penalty = w[15], ts-fsrs 5.4.2).
   */
  w8: number;
  /** W9: Easy stability multiplier */
  w9: number;
  /**
   * Post-lapse stability (reference: ts-fsrs next_forget_stability, w[11..14]):
   * S_f = forget[0] · D^-forget[1] · ((S+1)^forget[2] - 1) · e^((1-R)·forget[3]),
   * never above the pre-lapse S. Replaced `w10` (a lapse multiplier of 0.0,
   * which wiped every lapsed card to S = 0.01).
   */
  forget: readonly [number, number, number, number];
  /** W11: Stability growth base */
  w11: number;
  /** W12: Stability growth factor */
  w12: number;
  /** W13: Retrievability decay */
  w13: number;
  /** W14: Elapsed days multiplier */
  w14: number;
  /** W15: Learning step (days) */
  w15: number;
  /** W16: Relearning step (days) */
  w16: number;
  /** W17: Hard interval modifier */
  w17: number;
}

export interface FSRSCard {
  state: FSRSState;
  difficulty: number;
  stability: number;
  elapsedDays: number;
  scheduledDays: number;
  reps: number;
  lapses: number;
  due: Date;
  lastReview: Date | null;
}

export interface FSRSResult {
  state: FSRSState;
  difficulty: number;
  stability: number;
  scheduledDays: number;
  /** Days actually elapsed since the previous review (0 for a new card). */
  elapsedDays: number;
  due: Date;
  reps: number;
  lapses: number;
}

// ============================================================================
// DEFAULT FSRS PARAMETERS (v5, tuned for language learning)
// ============================================================================

export const DEFAULT_FSRS_PARAMS: FSRSParams = {
  requestRetention: 0.9,
  maximumInterval: 365,
  // Default w values from FSRS v5 research
  w0: 0.4872, w1: 0.5818, w2: 1.3017, w3: 3.4296,
  // w4–w7 were 1.2145 / 0.0492 / 1.0526 / 0.0335 under a non-reference
  // difficulty update (±0.05 per grade, reversion weight > 1), which pinned
  // difficulty near the floor (DB average 1.3 on 1–10). Reference formulas
  // and defaults: ts-fsrs 5.4.2 init_difficulty / next_difficulty,
  // default_w[4..7]. SCORING commit 2026-11-20.
  w4: 6.4133, w5: 0.8334, w6: 3.0194, w7: 0.001,
  // w8 was 1.0166, a hard "penalty" > 1 that made Hard outgrow Good
  // (47.2d vs 46.8d on a 10d card). 0.6014 is the reference hard penalty
  // (ts-fsrs 5.4.2 default_w[15]); SCORING commit 2026-11-20.
  w8: 0.6014, w9: 1.2074,
  // Reference defaults ts-fsrs 5.4.2 default_w[11..14]; SCORING 2026-11-20.
  forget: [1.4835, 0.0614, 0.2629, 1.6483],
  w11: 1.6073,
  w12: 0.1477, w13: 1.0048, w14: 0.0, w15: 0.2987,
  w16: 0.3907, w17: 0.6354,
};

// ============================================================================
// CORE FSRS ALGORITHM
// ============================================================================

export interface FSRSReviewOptions {
  /**
   * The learner produced the word right after the tutor said it (a recycled
   * or echoed use). That shows the word can be used, but it is not a retrieval
   * from memory, so it earns mild credit and an early re-check (Will,
   * 2026-12-12): stability grows by at most CUED_MAX_GROWTH, and the word is
   * asked again within CUED_RECHECK_DAYS unless it was already scheduled
   * further out. Before this an echo was a full Hard review, and a Hard after
   * a long gap multiplies stability: on 2026-12-10 one echo took "mel" from
   * 1.5 to 41.6 days and the next review from October to late January.
   * It also says nothing about how hard the word is to recall, so difficulty
   * is left unchanged. Without this, every successful cued reuse was a Hard review,
   * and the reference difficulty update (+~3 per Hard, damped toward 10)
   * drove a word the learner kept using correctly to D≈8.4 in one session.
   * Failures are never cued: a failed attempt with the model in front of the
   * learner is real signal and updates difficulty as usual.
   */
  cued?: boolean;
}

/** SCORING: the most a cued (echoed) use may multiply stability by. */
export const CUED_MAX_GROWTH = 1.2;
/** SCORING: a cued use never satisfies a review for longer than this. */
export const CUED_RECHECK_DAYS = 1;

/**
 * Apply an FSRS review to a card and return the updated state.
 */
export function fsrsReview(
  card: FSRSCard,
  grade: FSRSGrade,
  params: FSRSParams = DEFAULT_FSRS_PARAMS,
  options: FSRSReviewOptions = {},
): FSRSResult {
  const now = new Date();

  if (card.state === 0) {
    // New card — initialize from parameters
    return initNewCard(grade, now, params);
  }

  // 2026-09-10: derive elapsed time from lastReview rather than trusting
  // card.elapsedDays. No caller ever wrote elapsed_days back (all 1929 rows in
  // the DB are 0), so retrievability() was asked about 0 days, returned r=1.0,
  // and the growth term below -- (exp((1-r)*w13) - 1) -- evaluated to exactly
  // 0. Stability therefore never grew, nextInterval() returned the same ~1 day
  // forever (1157 rows at scheduled_days=1, max ever 3), and 97% of the queue
  // was permanently overdue. Deriving it here makes the schedule self-healing
  // for existing rows and independent of caller bookkeeping.
  const elapsedDays = card.lastReview
    ? Math.max(0, (now.getTime() - card.lastReview.getTime()) / 86_400_000)
    : (card.elapsedDays || 0);
  const r = retrievability(elapsedDays, card.stability || 0.01, params);

  const newDifficulty = options.cued && grade > 1
    ? constrainDifficulty(card.difficulty)
    : nextDifficulty(card.difficulty, grade, params);

  let newStability: number;
  let newState: FSRSState;
  let newLapses = card.lapses;

  if (grade === 1) {
    // Again — lapse
    newState = card.state === 2 ? 3 : card.state === 1 ? 1 : 1;
    // A lapse keeps credit for the card's history (a 60-day word that slips
    // is not a brand-new word), but never ends above the pre-lapse value.
    const [f0, f1, f2, f3] = params.forget;
    const forgetStability =
      f0 * Math.pow(card.difficulty || 1, -f1) * (Math.pow((card.stability || 0) + 1, f2) - 1) * Math.exp((1 - r) * f3);
    newStability = Math.max(0.01, Math.min(card.stability || 0.01, forgetStability));
    // Apply relearning step
    const step = newState === 3 ? params.w16 : params.w15;
    newLapses = card.lapses + 1;
    return {
      state: newState,
      difficulty: newDifficulty,
      stability: newStability,
      scheduledDays: Math.round(step),
      due: new Date(now.getTime() + step * 86400000),
      reps: card.reps + 1,
      lapses: newLapses,
      elapsedDays,
    };
  }

  // Successful review — calculate new stability
  if (card.state === 1) {
    // Learning (first answer was Again) → graduating from the initial table.
    const initStab = grade <= 2 ? params.w1 : grade === 3 ? params.w2 : params.w3;
    newStability = initStab;
  } else {
    // Review, and Relearning after a lapse: grow from the post-lapse
    // stability, as the reference does. Relearning used to graduate with the
    // new-card table, resetting a lapsed 60-day word to exactly a new word.
    const hardPenalty = grade === 2 ? params.w8 : 1;
    const easyBonus = grade === 4 ? params.w9 : 1;
    newStability = card.stability * (
      1 + Math.exp(params.w11) *
      (11 - newDifficulty) *
      Math.pow(card.stability, -params.w12) *
      (Math.exp((1 - r) * params.w13) - 1) *
      hardPenalty * easyBonus
    );
  }

  newState = 2; // Review
  if (options.cued) newStability = Math.min(newStability, (card.stability || 0.01) * CUED_MAX_GROWTH);
  const interval = nextInterval(newStability, params);
  let scheduledDays = Math.round(interval);
  let due = new Date(now.getTime() + scheduledDays * 86400000);
  if (options.cued) {
    // A due word comes back at the next call; a word that was not due keeps
    // the date it already had. An echo never pushes a review further away.
    const recheck = Math.max(card.due.getTime(), now.getTime() + CUED_RECHECK_DAYS * 86400000);
    if (recheck < due.getTime()) {
      due = new Date(recheck);
      scheduledDays = Math.round((recheck - now.getTime()) / 86400000);
    }
  }

  return {
    state: newState,
    difficulty: newDifficulty,
    stability: newStability,
    scheduledDays,
    due,
    reps: card.reps + 1,
    lapses: card.lapses,
    elapsedDays,
  };
}

function initNewCard(grade: FSRSGrade, now: Date, params: FSRSParams): FSRSResult {
  const initialStability: Record<number, number> = { 1: params.w0, 2: params.w1, 3: params.w2, 4: params.w3 };
  const stability = initialStability[grade]!;
  const difficulty = constrainDifficulty(initDifficulty(grade, params));

  if (grade === 1) {
    // Again on new — still learning, short step
    return {
      state: 1,
      difficulty,
      stability: Math.max(0.01, stability),
      scheduledDays: 1,
      due: new Date(now.getTime() + params.w15 * 86400000),
      reps: 1,
      lapses: 0,
      elapsedDays: 0,
    };
  }

  // Hard/Good/Easy on new card — graduate to review
  const interval = nextInterval(stability, params);
  return {
    state: 2,
    difficulty,
    stability,
    scheduledDays: Math.round(interval),
    due: new Date(now.getTime() + Math.round(interval) * 86400000),
    reps: 1,
    lapses: 0,
    elapsedDays: 0,
  };
}

// ── Forgetting curve ─────────────────────────────────────────────────────
//
// R(t) = (1 + FACTOR * t/S) ^ DECAY, the FSRS-4.5/5 power law.
//
// These two constants are not tunable weights — they are chosen together so
// that R(S) = 0.9 exactly, which is what makes stability *mean* "the interval
// at which retention has fallen to 90%". Changing one without the other
// silently redefines what every stability value in the database represents.
//
// This replaced an earlier curve, R(t) = (1 + w13*t/S)^-1, which was
// self-consistent with its own inverse but put R(S) at 0.499 — treating S as
// the 50%-retention horizon. That made every scheduled interval ~9x shorter
// than the stability it was derived from (2.3 days for a 21-day card), so due
// backlogs refilled faster than conversation could drain them and the
// frontier latched into 'consolidate'. See fsrs.test.ts for the property
// that pins this down.
const FSRS_DECAY = -0.5;
const FSRS_FACTOR = 19 / 81;

/** Predicted recall probability `elapsedDays` after the last review. */
export function retrievability(
  elapsedDays: number,
  stability: number,
  _params: FSRSParams = DEFAULT_FSRS_PARAMS,
): number {
  return Math.pow(1 + FSRS_FACTOR * (elapsedDays / (stability || 0.01)), FSRS_DECAY);
}

/**
 * The interval that lands a card exactly on `requestRetention` — the exact
 * inverse of `retrievability` above. The two must always be changed together.
 */
export function nextInterval(stability: number, params: FSRSParams = DEFAULT_FSRS_PARAMS): number {
  const interval =
    (stability * (Math.pow(params.requestRetention, 1 / FSRS_DECAY) - 1)) / FSRS_FACTOR;
  return Math.min(Math.max(1, interval), params.maximumInterval);
}

/** FSRS D0(G) = w4 - e^((G-1)·w5) + 1, unclamped (reference: init_difficulty). */
function initDifficulty(grade: FSRSGrade, params: FSRSParams): number {
  return params.w4 - Math.exp((grade - 1) * params.w5) + 1;
}

/**
 * FSRS difficulty update (reference: ts-fsrs next_difficulty): a per-grade
 * step, linearly damped so it shrinks as D approaches 10, then a small mean
 * reversion toward D0(Easy).
 */
function nextDifficulty(d: number, grade: FSRSGrade, params: FSRSParams): number {
  const delta = -params.w6 * (grade - 3);
  const damped = d + (delta * (10 - d)) / 9;
  return constrainDifficulty(params.w7 * initDifficulty(4, params) + (1 - params.w7) * damped);
}

function constrainDifficulty(d: number): number {
  return Math.max(1, Math.min(10, d));
}

// ============================================================================
// VOICE-TO-FSRS GRADE MAPPING
// ============================================================================

export interface VoicePerformance {
  /**
   * How the user performed — ONE judgment per word, fluency folded into the
   * correct_* variants instead of a separate `confidence` field (2026-07-02
   * processor slim-down: one enum choice instead of two fields halves the
   * per-word decisions the 12B makes, with identical grade resolution).
   *
   * Current labels: correct (clean production; also the text-only default) |
   * correct_instant (fluent, immediate) | correct_struggled (hesitation,
   * self-correction, stutter) | wrong_use | recall_fail | native_substitution |
   * wrong_tone (tonal languages only — right word, wrong pitch contour).
   *
   * Legacy labels (correct_use, scaffolded) still grade correctly — old code
   * paths (supervisor.ts / tutor.ts) and stored raw analyses emit them.
   */
  performance:
    | 'correct' | 'correct_instant' | 'correct_struggled'
    | 'wrong_use' | 'recall_fail' | 'native_substitution' | 'wrong_tone'
    | 'correct_use' | 'scaffolded';
  /** Legacy audio-confidence signal — only consulted for legacy correct_use/scaffolded labels. */
  confidence?: 'instant' | 'hesitant' | 'struggled';
  /** Escalation level used (1=natural, 2=nudge, 3=direct correction) */
  escalationLevel?: number;
  /** Pronunciation confidence from ASR (0-1) */
  pronunciationScore?: number;
  /** Milliseconds to respond / latency */
  durationMs?: number;
  /** Whether the word was used completely unprompted */
  unprompted?: boolean;
}

/**
 * Map voice conversation performance to FSRS grade (1-4).
 *
 * Grade 1 (Again): Completely wrong, or failed even after direct correction.
 * Grade 2 (Hard):  Got it but only after nudge, with poor pronunciation/long
 *                   latency, or hesitantly (scaffolded) / with a struggle.
 *                   Also wrong_tone: they recalled the right word — the
 *                   failure is pronunciation, not memory, so it shouldn't
 *                   tank the word's SRS state the way a total miss does.
 * Grade 3 (Good):  Natural use at escalation level 1, or hesitant-but-correct
 *                   production — the default pass.
 * Grade 4 (Easy):  Unprompted use with fluent pronunciation, or instant
 *                   confident production.
 *
 * Text-only fallback: when `confidence` is absent (no audio capability, or
 * a text-mode session), grading falls back to the pronunciationScore /
 * escalationLevel / durationMs heuristics below — unchanged from before
 * confidence existed, so the feature degrades cleanly rather than blocking.
 */
export function voiceToGrade(perf: VoicePerformance): FSRSGrade {
  switch (perf.performance) {
    case 'recall_fail':
    case 'wrong_use':
    case 'native_substitution':
      // Native substitution = user used their native language instead of the target word
      // This is a recall failure — they couldn't produce the target word
      return 1;

    case 'correct_instant':
      return 4; // Easy — fluent, immediate production

    case 'correct_struggled':
    case 'wrong_tone':
      return 2; // Hard — got there, but hesitation/self-correction/stutter
                // (or, for wrong_tone, the right word with the wrong pitch)

    case 'scaffolded': // legacy
      if (perf.confidence === 'instant') return 3; // got it fast even though scaffolded
      return 2; // Correct but prompted — lower stability boost than independent use

    case 'correct':
    case 'correct_use': // legacy
    default:
      // Legacy confidence field (old two-field analyses) still refines.
      if (perf.confidence === 'instant') return 4;
      if (perf.confidence === 'hesitant') return 3;
      if (perf.confidence === 'struggled') return 2;
      // No confidence signal — text-only heuristics.
      if (perf.unprompted && (perf.pronunciationScore ?? 1) > 0.8) return 4; // Easy
      if (perf.escalationLevel === 2) return 2; // Needed a nudge
      if ((perf.pronunciationScore ?? 1) < 0.5) return 2; // Poor pronunciation
      if (perf.durationMs && perf.durationMs > 3000) return 2; // Long latency
      return 3; // Good — the default
  }
}

/**
 * Convert a legacy Leitner box level (0-5) to approximate FSRS initial state.
 * Used only during migration.
 */
export function leitnerToFSRS(level: number): { state: FSRSState; stability: number; difficulty: number; scheduledDays: number } {
  switch (level) {
    case 0: return { state: 0, stability: 0, difficulty: 0, scheduledDays: 0 };
    case 1: return { state: 1, stability: 1, difficulty: 5, scheduledDays: 1 };
    case 2: return { state: 2, stability: 3.5, difficulty: 4.5, scheduledDays: 3 };
    case 3: return { state: 2, stability: 7, difficulty: 4, scheduledDays: 7 };
    case 4: return { state: 2, stability: 15, difficulty: 3.5, scheduledDays: 15 };
    case 5: return { state: 2, stability: 30, difficulty: 3, scheduledDays: 30 };
    default: return { state: 0, stability: 0, difficulty: 0, scheduledDays: 0 };
  }
}
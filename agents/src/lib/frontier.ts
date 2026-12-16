/**
 * Frontier mechanic — success-gated introduction budget.
 *
 * Replaces the old frozen known/new word-count ratio (parsed once from
 * initialContext at session start, never refreshed) with a pure function
 * of live DB state: recent grading success and the size of the due
 * backlog. Recomputed on every prompt build, so clearing the due queue
 * mid-session changes tutor behavior within a turn.
 *
 * See docs/superpowers/specs/2026-07-02-adaptive-loop-redesign-design.md §2.
 */

import { formatWordList, type WordRef } from './learner-view.js';
import type { FrontierInfo } from '../config/prompts/base.js';

// Thresholds — tune here, nowhere else.
const CONSOLIDATE_SUCCESS_THRESHOLD = 0.6;
const EXPAND_SUCCESS_THRESHOLD = 0.8;
const CONSOLIDATE_BACKLOG_THRESHOLD = 15;
const EXPAND_BACKLOG_THRESHOLD = 5;

export type FrontierState = 'consolidate' | 'balance' | 'expand';

/**
 * Explicit user intent for this session — see design doc §10. An explicit
 * choice always outranks the computed frontier state, same precedent as
 * the curriculum_advance trigger (§5): the user asked, so the algorithm's
 * inference doesn't get a vote. 'mixed' is today's behavior, unchanged.
 */
export type SessionMode = 'mixed' | 'review' | 'new';

export interface FrontierBudget {
  state: FrontierState;
  /** How many new words the tutor may reach for this turn. 0 in consolidate. */
  newWordBudget: number;
  /**
   * The learner's own explicit request for this session, in a few plain
   * words; set only for an explicit 'review'/'new' session mode.
   *
   * 2026-11-20 (critique §3): this replaced a per-state `directive`
   * ("Introduce up to 2 new words, each scaffolded by...", "Work only with
   * known/review words") that was computed on every prompt build and never
   * rendered. The computed state still acts — consolidate withholds the
   * new-word list — but a planner command line is not added to the prompt.
   * An explicit learner request is different: it is the learner's voice and
   * outranks defaults, so it is rendered.
   */
  sessionRequest?: string;
}

export const REVIEW_SESSION_REQUEST = 'they asked to review today, so stay with words they have met and bring in nothing new';
export const NEW_WORDS_SESSION_REQUEST = 'they asked for new words today';

function newWordHeadroom(dueBacklog: number): number {
  return Math.min(3, Math.max(1, 15 - dueBacklog));
}

/**
 * @param dueBacklog Count of currently-due user_vocabulary rows.
 * @param recentSuccess Fraction of grades >= Good over the last 20
 *   review_logs, or null if fewer than 5 logs exist (insufficient data).
 * @param sessionMode Explicit user choice for this session (§10). Checked
 *   BEFORE the computed consolidate/balance/expand logic — an explicit
 *   'review'/'new' request short-circuits the algorithm entirely rather
 *   than nudging its inputs, so there's no ambiguity about which one won.
 */
export function computeFrontierBudget(
  dueBacklog: number,
  recentSuccess: number | null,
  sessionMode: SessionMode = 'mixed',
): FrontierBudget {
  if (sessionMode === 'review') {
    return { state: 'consolidate', newWordBudget: 0, sessionRequest: REVIEW_SESSION_REQUEST };
  }

  if (sessionMode === 'new') {
    return {
      state: 'expand',
      newWordBudget: newWordHeadroom(dueBacklog),
      sessionRequest: NEW_WORDS_SESSION_REQUEST,
    };
  }

  // Fewer than 5 logs: treat as balance unless the backlog itself is
  // already large enough to force consolidation.
  const success = recentSuccess ?? 1; // neutral: never trips consolidate/expand on success alone

  if (success < CONSOLIDATE_SUCCESS_THRESHOLD || dueBacklog > CONSOLIDATE_BACKLOG_THRESHOLD) {
    return { state: 'consolidate', newWordBudget: 0 };
  }

  if (recentSuccess !== null && success >= EXPAND_SUCCESS_THRESHOLD && dueBacklog < EXPAND_BACKLOG_THRESHOLD) {
    return { state: 'expand', newWordBudget: newWordHeadroom(dueBacklog) };
  }

  return { state: 'balance', newWordBudget: newWordHeadroom(dueBacklog) };
}

/**
 * Compose the prompt-ready FrontierInfo from live word candidates + the
 * budget. This is the single place all callers go to.
 */
export function buildFrontierInfo(
  dueWords: WordRef[],
  newWords: WordRef[],
  dueBacklog: number,
  recentSuccess: number | null,
  sessionMode: SessionMode = 'mixed',
): FrontierInfo {
  const budget = computeFrontierBudget(dueBacklog, recentSuccess, sessionMode);
  return {
    state: budget.state,
    dueWords: formatWordList(dueWords),
    newWords: budget.newWordBudget > 0 ? formatWordList(newWords) : '',
    ...(budget.sessionRequest ? { sessionRequest: budget.sessionRequest } : {}),
  };
}

/**
 * The words the tutor is actually offered this build, in prompt order: due,
 * then word requests, then new words only when the budget renders them.
 * This is the SRS selection the delivery telemetry measures; new words the
 * frontier withholds were never candidates (critique 2026-11-20 §2: counting
 * them inflated the "dropped before delivery" share).
 */
export function offeredWords(
  view: { dueWords: WordRef[]; demandWords: WordRef[]; newWords: WordRef[] },
  frontier: Pick<FrontierInfo, 'newWords'>,
): WordRef[] {
  return [...view.dueWords, ...view.demandWords, ...(frontier.newWords ? view.newWords : [])];
}

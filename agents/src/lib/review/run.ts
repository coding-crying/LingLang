// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * The planner's after-call review of one call (learner record, part 1).
 *
 *   load the archived call
 *   -> settle what each learner turn said (code; then a re-hearing of kept
 *      audio; then a closed model choice)
 *   -> observe each usable learner turn (model, validated against the text)
 *   -> store the review, re-project the learner's record
 *
 * Every model-dependent step is optional. With no endpoint the review still
 * stores the settled transcript; with no kept audio, disputed turns are
 * simply not graded. Runs out of process (scripts/review-call.ts), never on
 * the speech path.
 */
import { readAudioIndex, readAudioSpan } from '../call-audio.js';
import { transcribeAudioWithQwen3ASR } from '../../stt/qwen3-asr-client.js';
import { validateReviewObservations } from './contract.js';
import { buildDigest } from './digest.js';
import type { SessionDigest } from './digest.js';
import { observeTurn, reconcileTurn } from './model.js';
import type { ReviewEndpoint } from './model.js';
import { patternsFor } from './patterns.js';
import { projectPatterns, projectWords } from './project.js';
import type { ObservationRow } from './project.js';
import { orderTurns, pairEvents, settleInCode } from './settle.js';
import type { ReviewStatus, ReviewStore } from './store.js';
import type { CallTurn, LearnerTurnSources } from './types.js';

export interface ReviewDeps {
  store: ReviewStore;
  /** Null: no model. The review settles and stores the transcript only. */
  endpoint: ReviewEndpoint | null;
  /** Kept audio for a learner turn as a data URI, or null. */
  readAudio?: (sessionId: string, turn: { id: string; occurredAt: string; sources: LearnerTurnSources }) => Promise<string | null>;
  /**
   * Let the model choose between readings that still disagree. Off by default:
   * on the 2026-11-22 call it kept a German mis-hearing because the tutor had
   * answered it. Without it, a dispute the audio cannot settle is not graded.
   */
  reconcile?: boolean;
  /** Re-transcribe kept audio with the larger recogniser. */
  rehear?: (dataUri: string, language: string) => Promise<string | null>;
  fetchImpl?: typeof fetch;
}

export interface ReviewResult {
  status: ReviewStatus;
  turns: number;
  observations: number;
  dropped: number;
  digest: SessionDigest;
  /** The settled conversation, for dry-run output. */
  transcript: CallTurn[];
  rows: ObservationRow[];
  droppedReasons: string[];
}

const CONTEXT_BEFORE = 6;
const CONTEXT_AFTER = 2;
const IN_FLIGHT = 2;

export function reviewMode(value = process.env.LINGLANG_REVIEW_MODE): 'off' | 'shadow' {
  return value === 'shadow' ? 'shadow' : 'off';
}

async function inBatches<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += size) results.push(...(await Promise.all(items.slice(i, i + size).map(work))));
  return results;
}

export async function reviewCall(sessionIdLike: string, deps: ReviewDeps, opts: { dryRun?: boolean; userId?: string } = {}): Promise<ReviewResult> {
  const call = await deps.store.loadCall(sessionIdLike, opts.userId ?? null);
  if (!call) throw new Error(`No single archived call matches "${sessionIdLike}"`);
  const { tutor, learner } = pairEvents(call.events);
  let incomplete = false;

  // Step A: what was said.
  const learnerTurns: CallTurn[] = [];
  for (const [id, paired] of learner) {
    const { occurredAt, ...sources } = paired;
    let settled = settleInCode(sources);
    if (('disputed' in settled || settled.heard === 'single') && deps.readAudio && deps.rehear) {
      const audio = await deps.readAudio(call.sessionId, { id, occurredAt, sources }).catch(() => null);
      const reheard = audio ? await deps.rehear(audio, call.language).catch(() => null) : null;
      if (reheard?.trim()) {
        sources.reheard = reheard.trim();
        settled = settleInCode(sources);
      }
    }
    learnerTurns.push(
      'disputed' in settled
        ? { id, role: 'learner', text: sources.stt ?? sources.caption ?? sources.reheard ?? '', occurredAt, sources }
        : { id, role: 'learner', text: settled.text, occurredAt, heard: settled.heard, sources },
    );
  }
  let turns = orderTurns(tutor, learnerTurns);
  for (const turn of turns) {
    if (turn.role !== 'learner' || turn.heard) continue;
    if (!deps.endpoint || !deps.reconcile) {
      turn.heard = 'unusable';
      continue;
    }
    const at = turns.indexOf(turn);
    const { choice } = await reconcileTurn(
      deps.endpoint,
      { language: call.language, before: turns.slice(Math.max(0, at - 3), at), after: turns.slice(at + 1, at + 2), sources: turn.sources! },
      deps.fetchImpl,
    );
    if (choice === 'unusable') turn.heard = 'unusable';
    else {
      turn.heard = 'reconciled';
      turn.text = turn.sources![choice]!;
    }
  }
  // Unusable turns stay in the stored transcript but are hidden from the model's context.
  const usable = turns.filter((turn) => turn.role === 'tutor' || turn.heard !== 'unusable');

  // Step B: what each usable learner turn shows.
  const rows: ObservationRow[] = [];
  const droppedReasons: string[] = call.otherLanguageEvents > 0
    ? [`call: ${call.otherLanguageEvents} events in other languages than ${call.language} not reviewed`] : [];
  if (deps.endpoint) {
    const endpoint = deps.endpoint;
    const patterns = patternsFor(call.language);
    await inBatches(usable.filter((turn) => turn.role === 'learner'), IN_FLIGHT, async (turn) => {
      const at = usable.indexOf(turn);
      const window = usable.slice(Math.max(0, at - CONTEXT_BEFORE), at + 1 + CONTEXT_AFTER);
      const result = await observeTurn(
        endpoint,
        { language: call.language, nativeLanguage: call.nativeLanguage, turns: window, currentTurnId: turn.id, patterns },
        deps.fetchImpl,
      );
      if (result.status !== 'ok') {
        incomplete = true;
        droppedReasons.push(`${turn.id}: model ${result.status}`);
        return;
      }
      const { observations, dropped } = validateReviewObservations(window, turn.id, call.language, result.raw);
      droppedReasons.push(...dropped.map((reason) => `${turn.id}: ${reason}`));
      for (const o of observations) {
        // Words only one source heard (or the model had to pick) can show a success, never an
        // error: a mis-hearing reads exactly like a wrong word. A stated "I don't remember" survives.
        if ((turn.heard === 'single' || turn.heard === 'reconciled') && o.outcome !== 'succeeded' && o.errorDomain !== 'retrieval') {
          droppedReasons.push(`${turn.id}: ${o.lemma}: not graded on a ${turn.heard} reading`);
          continue;
        }
        rows.push({ ...o, sessionId: call.sessionId, turnId: turn.id, occurredAt: turn.occurredAt, heard: turn.heard! });
      }
    });
    rows.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.lemma.localeCompare(b.lemma));
  }

  const digest = buildDigest(turns, rows);
  const status: ReviewStatus = !deps.endpoint ? 'empty' : incomplete ? 'partial' : 'ok';
  if (!opts.dryRun) {
    await deps.store.saveReview({
      userId: call.userId, sessionId: call.sessionId, language: call.language, status,
      model: deps.endpoint?.model ?? null, digest, turns, observations: rows,
    });
    const all = await deps.store.allObservations(call.userId, call.language);
    await deps.store.replaceKnowledge(call.userId, call.language, projectWords(all), projectPatterns(all));
  }
  return { status, turns: turns.length, observations: rows.length, dropped: droppedReasons.length, digest, transcript: turns, rows, droppedReasons };
}

/** Find a learner turn's kept audio: by turn id, by the recogniser's text, else the span that ended nearest the turn. */
export async function readKeptAudio(
  sessionId: string,
  turn: { id: string; occurredAt: string; sources: LearnerTurnSources },
  root?: string,
): Promise<string | null> {
  const index = await readAudioIndex(sessionId, root);
  if (index.length === 0) return null;
  const at = Date.parse(turn.occurredAt);
  const span =
    index.find((meta) => meta.turnId === turn.id) ??
    index.find((meta) => turn.id === `qwen-${meta.audioId}`) ??
    (turn.sources.stt ? index.find((meta) => meta.sttText === turn.sources.stt) : undefined) ??
    index
      .filter((meta) => meta.turnId === null && Math.abs(meta.endedAt - at) <= 6000)
      .sort((a, b) => Math.abs(a.endedAt - at) - Math.abs(b.endedAt - at))[0];
  return span ? readAudioSpan(sessionId, span.audioId, root) : null;
}

/**
 * Re-hear with the larger recogniser. No language is sent (Qwen3-ASR
 * translates into it) and no native-language guard is applied: a turn the
 * recogniser labels as a third language is still text the review can weigh.
 */
export function rehearWithQwen(model = process.env.LINGLANG_REHEAR_ASR_MODEL || 'qwen/qwen3-asr-1.7b') {
  return (dataUri: string, language: string) =>
    transcribeAudioWithQwen3ASR(dataUri, language, { model, timeoutMs: 60_000, throwOnError: false });
}

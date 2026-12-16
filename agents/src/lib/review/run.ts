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
import { isRepairMention, tutorSupply } from '../legacy-evidence-qualification.js';
import { transcribeAudioWithQwen3ASR } from '../../stt/qwen3-asr-client.js';
import { contrastProblem, isContrast, validateReviewObservations } from './contract.js';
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
  constructionShadow?: import('../knowledge/review-shadow.js').ConstructionShadow;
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

export async function reviewCall(sessionIdLike: string, deps: ReviewDeps, opts: { dryRun?: boolean; userId?: string; analyzerDb?: string } = {}): Promise<ReviewResult> {
  const call = await deps.store.loadCall(sessionIdLike, opts.userId ?? null);
  if (!call) throw new Error(`No single archived call matches "${sessionIdLike}"`);
  const { tutor, learner } = pairEvents(call.events, true);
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
  let rows: ObservationRow[] = [];
  // Only fixed codes leave validation, never IDs, lemmas or model text.
  const droppedReasons: string[] = call.otherLanguageEvents > 0 ? ['other_language_events'] : [];
  if (deps.endpoint) {
    const endpoint = deps.endpoint;
    const patterns = patternsFor(call.language);
    await inBatches(usable.filter((turn) => turn.role === 'learner'), IN_FLIGHT, async (turn) => {
      const at = usable.indexOf(turn);
      // The observer sees future replies too. Only preceding tutor turns in
      // settled speech order can disprove unaided production.
      const strict = process.env.LINGLANG_STRICT_RECALL === '1';
      const priorTutor = strict ? usable.slice(0, at).filter(t => t.role === 'tutor')
        .slice(process.env.LINGLANG_BRIDGE === '1' ? -24 : -5).map(t => t.text).join(' ') : '';
      const window = usable.slice(Math.max(0, at - CONTEXT_BEFORE), at + 1 + CONTEXT_AFTER);
      const result = await observeTurn(
        endpoint,
        { language: call.language, nativeLanguage: call.nativeLanguage, turns: window, currentTurnId: turn.id, patterns },
        deps.fetchImpl,
      );
      if (result.status !== 'ok') {
        incomplete = true;
        droppedReasons.push(`model_${result.status}`);
        return;
      }
      const proposed = (result.raw as { observations?: unknown } | null)?.observations;
      if (!Array.isArray(proposed) || proposed.length > 80) {
        incomplete = true;
        droppedReasons.push('model_invalid');
        return;
      }
      const { observations, dropped } = validateReviewObservations(window, turn.id, call.language, result.raw);
      for (const reason of dropped) {
        if (reason.endsWith(': duplicate lemma')) droppedReasons.push('duplicate');
        else if (reason.endsWith(': wrong language')) droppedReasons.push('wrong_language');
        else if (reason.endsWith(': quote not in the referenced turn') || reason.endsWith(': no quote from the learner turn')) droppedReasons.push('quote');
        else droppedReasons.push('contract');
      }
      for (const o of observations) {
        const problem = contrastProblem(o, turn.id, turn.heard, turn.sources);
        if (problem) {
          droppedReasons.push(problem);
          continue;
        }
        // Words only one source heard (or the model had to pick) can show a success, never an
        // error: a mis-hearing reads exactly like a wrong word. A stated "I don't remember" survives.
        if ((turn.heard === 'single' || turn.heard === 'reconciled') && o.outcome !== 'succeeded' && o.errorDomain !== 'retrieval') {
          droppedReasons.push(`weak_${turn.heard}`);
          continue;
        }
        if (strict && o.kind === 'production') {
          if (isRepairMention(turn.text, o.form, call.language)) {
            droppedReasons.push('speech_repair');
            continue;
          }
          if (o.outcome === 'succeeded' && tutorSupply(o, priorTutor, call.language)) {
            o.assistance = 'answer_supplied';
          }
        }
        rows.push({ ...o, sessionId: call.sessionId, turnId: turn.id, occurredAt: turn.occurredAt, heard: turn.heard! });
      }
    });
    rows.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.lemma.localeCompare(b.lemma));
  }

  // Keep valid words but withhold diagnoses if even a later batch failed.
  if (incomplete) rows = rows.filter(row => {
    if (!isContrast(row)) return true;
    droppedReasons.push('partial_contrast');
    return false;
  });
  const digest = buildDigest(turns, rows);
  const counts: Record<string, number> = {};
  for (const code of droppedReasons) counts[code] = (counts[code] ?? 0) + 1;
  if (droppedReasons.length) digest.dropCounts = counts;
  const status: ReviewStatus = !deps.endpoint ? 'empty' : incomplete ? 'partial' : 'ok';
  let constructionShadow: ReviewResult['constructionShadow'];
  if (!opts.dryRun) {
    const reviewId = await deps.store.publish(call, async store => {
      const id = await store.saveReview({
        userId: call.userId, sessionId: call.sessionId, language: call.language, status,
        model: deps.endpoint?.model ?? null, digest, turns, observations: rows,
      });
      const all = await store.allObservations(call.userId, call.language);
      await store.replaceKnowledge(call.userId, call.language, projectWords(all), projectPatterns(all));
      return id;
    });
    const path = opts.analyzerDb ?? process.env.LINGLANG_ANALYZER_DB;
    if (path && status === 'ok') {
      try {
        const { projectSavedReview } = await import('../knowledge/review-shadow.js');
        const { userId, sessionId, language } = call;
        const scope = { userId, sessionId, language, reviewId };
        const result = await projectSavedReview(path, scope, turns, rows);
        if (result && await deps.store.isCurrentReview(scope)) constructionShadow = result;
      } catch {
        try { console.error('[construction-shadow]', { failed: 1 }); } catch { /* no stderr */ }
      }
    }
  }
  // Separate from review mode. No history reads, state retention or stdout/CLI changes.
  if (process.env.LINGLANG_SBD_SHADOW === '1') {
    try {
      const { shadowCounts } = await import('./run-shadow.js');
      console.error('[sbd-shadow]', shadowCounts(call, status, rows, usable));
    } catch {
      // Never propagate replay/import/sink errors or print their potentially sensitive text.
      try { console.error('[sbd-shadow]', { failed: 1 }); } catch { /* stderr unavailable */ }
    }
  }
  return { ...(constructionShadow ? { constructionShadow } : {}), status, turns: turns.length, observations: rows.length, dropped: droppedReasons.length, digest, transcript: turns, rows, droppedReasons };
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

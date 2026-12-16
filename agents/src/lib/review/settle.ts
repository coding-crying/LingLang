// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * Settle what a learner turn said (after-call review, step A). Pure.
 *
 * A call archives up to two live readings of each learner turn: the realtime
 * model's own caption and the independent recogniser's text. Neither is
 * reliably right (2026-11-22 pt call: the recogniser heard "sumo de laranja"
 * as "só no da laranja"; the caption heard "how do I say I like" as "Ihr
 * Reiseleiter"). Code decides the easy cases; disputes go on to a re-hearing
 * of the kept audio and, failing that, to the model.
 */
import type { CallTurn, Heard, LearnerTurnSources, RawEvent } from './types.js';

const CAPTION_SOURCES = new Set(['gemini-live-input-transcription', 'qwen-realtime-input-transcription']);
const STT_SOURCE = 'qwen3-asr-openrouter';
const PLACEHOLDER = /^\s*\[independent STT skipped/i;
/** Two readings this alike are the same words. */
export const AGREEMENT = 0.8;
/**
 * A re-hearing is kept when a live reading shares at least half its words: that
 * shows it is the same utterance, and the larger offline model's wording wins
 * ("gasto pão com manteiga" live, "gosto pão com manteiga" re-heard).
 */
export const REHEAR_SUPPORT = 0.5;
/** An STT row that landed under its own id pairs with a caption this close in time. */
const PAIR_WINDOW_MS = 4000;

function tokens(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Longest common token subsequence over the longer reading: 1 = same words in the same order. */
export function similarity(a: string, b: string): number {
  const x = tokens(a);
  const y = tokens(b);
  if (x.length === 0 || y.length === 0) return 0;
  let row = new Array<number>(y.length + 1).fill(0);
  for (const token of x) {
    const next = [0];
    for (let j = 1; j <= y.length; j++) {
      next[j] = token === y[j - 1] ? row[j - 1]! + 1 : Math.max(row[j]!, next[j - 1]!);
    }
    row = next;
  }
  return row[y.length]! / Math.max(x.length, y.length);
}

type PairedTurn = LearnerTurnSources & { occurredAt: string };

/**
 * Group a call's archived rows into tutor turns and learner turns with their
 * readings. Readings share a turn id when the recogniser's text replaced the
 * caption in place. When the recogniser finished first it was archived under
 * its own id, and the caption followed within a couple of seconds: those are
 * paired by time, one to one, nearest first.
 */
export function pairEvents(events: RawEvent[]): { tutor: CallTurn[]; learner: Map<string, PairedTurn> } {
  const tutor: CallTurn[] = [];
  const learner = new Map<string, PairedTurn>();
  const looseStt: { id: string; text: string; at: number; occurredAt: string }[] = [];
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    const text = event.text?.trim();
    if (!text) continue;
    if (event.role === 'tutor') {
      if (event.status === 'final') tutor.push({ id: event.turnId, role: 'tutor', text, occurredAt: event.occurredAt });
      continue;
    }
    if (PLACEHOLDER.test(text)) continue;
    if (CAPTION_SOURCES.has(event.source)) {
      const turn = learner.get(event.turnId);
      // The caption is when the learner spoke; keep its time even if the STT row came first.
      learner.set(event.turnId, { caption: text, stt: turn?.stt ?? null, reheard: null, occurredAt: event.occurredAt });
    } else if (event.source === STT_SOURCE && event.status === 'final') {
      const turn = learner.get(event.turnId);
      if (turn) turn.stt = text;
      else looseStt.push({ id: event.turnId, text, at: Date.parse(event.occurredAt), occurredAt: event.occurredAt });
    }
  }
  for (const stt of looseStt) {
    let best: { id: string; gap: number } | null = null;
    for (const [id, turn] of learner) {
      if (turn.stt !== null || turn.caption === null) continue;
      const gap = Math.abs(Date.parse(turn.occurredAt) - stt.at);
      if (gap <= PAIR_WINDOW_MS && (!best || gap < best.gap)) best = { id, gap };
    }
    if (best) learner.get(best.id)!.stt = stt.text;
    else learner.set(stt.id, { caption: null, stt: stt.text, reheard: null, occurredAt: stt.occurredAt });
  }
  return { tutor, learner };
}

/** Decide a turn without a model, or report it disputed. */
export function settleInCode(sources: LearnerTurnSources): { heard: Heard; text: string } | { disputed: true } {
  const { caption, stt, reheard } = sources;
  const present = [caption, stt, reheard].filter((value): value is string => Boolean(value?.trim()));
  if (present.length === 0) return { heard: 'unusable', text: '' };
  if (reheard) {
    // The re-hearing is the best single reading; it settles the turn when a live reading backs it.
    if ((caption && similarity(reheard, caption) >= REHEAR_SUPPORT) || (stt && similarity(reheard, stt) >= REHEAR_SUPPORT)) {
      return { heard: 'reheard', text: reheard };
    }
    if (!caption && !stt) return { heard: 'single', text: reheard };
    return { disputed: true };
  }
  if (caption && stt) {
    return similarity(caption, stt) >= AGREEMENT ? { heard: 'agreed', text: stt } : { disputed: true };
  }
  return { heard: 'single', text: present[0]! };
}

/** One conversation in spoken order. Stable for equal times: the tutor turn first. */
export function orderTurns(tutor: CallTurn[], learner: CallTurn[]): CallTurn[] {
  return [...tutor, ...learner]
    .map((turn, index) => ({ turn, index, at: Date.parse(turn.occurredAt) }))
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .map((entry) => entry.turn);
}

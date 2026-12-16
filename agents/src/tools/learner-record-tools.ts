// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
//
// "What do you know about me?" / "How am I doing?": the tutor shows the
// learner record (lib/learner-record.ts) as a chat card, with the level and
// where it comes from. Read-only; the card states what it is based on.
import { llm } from '@livekit/agents';
import * as z from 'zod';
import type { ChatCard } from '../shared/chat-cards.js';
import type { LearnerRecord } from '../lib/learner-record.js';
import type { Level, LevelEstimate } from '../lib/level-inference.js';

export interface LearnerRecordToolDeps {
  isDemoSession: boolean;
  language(): string;
  languageName(): string;
  record(language: string): Promise<LearnerRecord | null>;
  level(language: string): Promise<Pick<LevelEstimate, 'level' | 'source' | 'basis'> & { words?: number }>;
  show(card: ChatCard): unknown;
  trace(event: string, detail?: string): void;
}

export const LEVEL_LABELS: Record<Level, string> = {
  pre_a1: 'Just starting',
  a1: 'A1 · beginner',
  a2: 'A2 · elementary',
  b1: 'B1 · intermediate',
  b2: 'B2 · upper intermediate',
  c1: 'C1 · advanced',
  c2: 'C2 · proficient',
};

/** Where a level comes from, in words a learner understands. */
export function levelNote(estimate: Pick<LevelEstimate, 'level' | 'source' | 'basis'> & { words?: number }): string {
  if (estimate.basis === 'native_language_profile') return 'your native language';
  if (estimate.source === 'manual') return 'as set in your profile';
  if (estimate.source === 'onboarding' || estimate.basis === 'onboarding_anchor') return 'from what you told me when we started';
  if (estimate.basis === 'vocabulary_a1' || estimate.basis === 'vocabulary_a2') {
    return estimate.words ? `from the ${estimate.words} words you have used in conversation` : 'from the words you have used in conversation';
  }
  if (estimate.basis === 'independent_a1' || estimate.basis === 'independent_a2') return 'from what you have said in our calls';
  if (estimate.basis === 'legacy_low_level_prior') return 'an early estimate';
  return 'too early to tell; it firms up as we talk';
}

export function buildLearnerRecordCard(
  languageName: string,
  record: LearnerRecord | null,
  level: Pick<LevelEstimate, 'level' | 'source' | 'basis'> & { words?: number },
): Extract<ChatCard, { kind: 'learner_record' }> {
  return {
    kind: 'learner_record',
    languageName,
    level: LEVEL_LABELS[level.level] ?? level.level,
    levelNote: levelNote(level),
    calls: record?.reviewedCalls ?? 0,
    counts: { own: record?.words.own ?? 0, helped: record?.words.helpedOnly ?? 0, total: record?.words.total ?? 0 },
    patterns: (record?.troublePatterns ?? []).map((p) => ({
      label: p.label,
      note: `${p.slips} ${p.slips === 1 ? 'slip' : 'slips'} in ${p.calls} ${p.calls === 1 ? 'call' : 'calls'}`,
    })),
    practise: record?.helpedWords ?? [],
  };
}

/** What the tool tells the model, so its spoken summary matches the card. */
export function summarizeForTutor(card: Extract<ChatCard, { kind: 'learner_record' }>): string {
  const parts = [`Level shown: ${card.level} (${card.levelNote}).`];
  if (!card.calls) parts.push('No call has been reviewed yet, so there is no record beyond the level.');
  else {
    parts.push(`${card.counts.own} words said on their own in 2+ calls; ${card.counts.helped} only with your help so far.`);
    if (card.patterns.length) parts.push(`Recurring slips: ${card.patterns.map((p) => `${p.label} (${p.note})`).join('; ')}.`);
    else parts.push('No grammar pattern has come up repeatedly.');
    if (card.practise.length) parts.push(`Words to let them say first: ${card.practise.join(', ')}.`);
  }
  return parts.join(' ');
}

export async function executeShowLearnerRecord(deps: LearnerRecordToolDeps) {
  if (deps.isDemoSession) return { ok: false, note: 'The demo keeps no record. Answer in words.' };
  const language = deps.language();
  const [record, level] = await Promise.all([
    deps.record(language).catch(() => null),
    deps.level(language),
  ]);
  const card = buildLearnerRecordCard(deps.languageName(), record, level);
  deps.show(card);
  deps.trace('learner_record.tool.shown', `calls=${card.calls} patterns=${card.patterns.length}`);
  return {
    ok: true,
    note: `The card is on their screen. ${summarizeForTutor(card)} Give a two-sentence spoken summary, most encouraging true thing first, then the one thing worth practising; offer to practise it now. Do not read the card out.`,
  };
}

/** One account-only line, so realtime models actually call the tool (cf. SETTINGS_TOOLS_RULE). */
export const LEARNER_RECORD_RULE =
  'Asked about progress, strengths, weaknesses, next steps or what you know about them? Call show_learner_record before replying this turn.';

export function createLearnerRecordTools(deps: LearnerRecordToolDeps) {
  return [
    llm.tool({
      name: 'show_learner_record',
      description:
        'Show the learner what you know about their progress in this language as a card in the chat: their level and where it comes from, words they say on their own versus only with help, and grammar that keeps slipping across calls. Use when they ask how they are doing, what to work on, or what you know about them.',
      parameters: z.object({}),
      execute: async () => executeShowLearnerRecord(deps),
    }),
  ];
}

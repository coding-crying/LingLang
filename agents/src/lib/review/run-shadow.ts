// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { containsLexicalForm } from '../lexical-grounding.js';
import type { ObservationRow } from './project.js';
import { foldCalls } from './sbd-replay.js';
import type { LoadedCall, ReviewStatus } from './store.js';
import type { CallTurn } from './types.js';

// ASR often drops punctuation. These are conservative mention cues, not a parser.
const mention = /[?¿？؟]|what does .+ mean|how do (?:i|you) say|que significa|qué significa|что значит|что означает|как сказать|como se diz|cómo se dice|you said|você disse|ты сказал|tú dijiste/iu;

/** Only veto claims, never infer a new grade. Inspect the original turn, not just
 * the model's cropped quote. A turn-level agreement can still miss this word. */
function shadowOutcome(o: ObservationRow, turns: readonly CallTurn[], at: number) {
  if (o.kind !== 'production') return o.outcome;
  const turn = turns[at];
  if (!turn || turn.role !== 'learner' || turn.heard !== o.heard || !turn.sources ||
      !['agreed', 'reheard'].includes(o.heard) || o.ambiguity) return 'indeterminate';
  const { caption, stt, reheard } = turn.sources;
  const has = (text: string | null) => !!text && containsLexicalForm(text, o.form, o.language);
  for (const text of [turn.text, caption, stt, reheard]) {
    if (!text) continue;
    if (mention.test(text)) return 'indeterminate';
    for (const quote of text.matchAll(/["“«„‘「『]([^"”»“’」』]+)["”»“’」』]|'([^']+)'/gu)) {
      if (has(quote[1] ?? quote[2] ?? '')) return 'indeterminate';
    }
  }
  // An explicit lapse need not contain the forgotten form.
  if (o.outcome !== 'succeeded') return o.outcome;
  if (!has(turn.text) || !o.evidence.some(e => e.turnId === turn.id && has(e.quote))) {
    return 'indeterminate';
  }
  const supported = o.heard === 'agreed' ? has(caption) && has(stt)
    : has(reheard) && (has(caption) || has(stt));
  if (!supported) return 'indeterminate';
  // Keep declared assists distinct. Do not turn a contradictory unaided label
  // into even a weak update. Only look backwards within the observer window.
  if (o.assistance === 'none' && turns.slice(Math.max(0, at - 6), at)
    .some(t => t.role === 'tutor' && (has(t.text) || containsLexicalForm(t.text, o.lemma, o.language)))) {
    return 'indeterminate';
  }
  return o.outcome;
}

/** One settled call from cold state, not a longitudinal prediction. Skip rather than
 * replay a truncated snapshot. Never copy evidence, quotes or raw account IDs. */
export function shadowCounts(
  call: Pick<LoadedCall, 'language'>,
  status: ReviewStatus,
  observations: readonly ObservationRow[],
  turns: readonly CallTurn[] = [],
) {
  if (observations.length > 512 || call.language.length > 64 || turns.length > 2048) return { skipped: 1 };
  const positions = new Map<string, number>();
  for (const [i, turn] of turns.entries()) {
    if (positions.has(turn.id) || [turn.text, turn.sources?.caption, turn.sources?.stt,
      turn.sources?.reheard].some(text => text && text.length > 4096)) return { skipped: 1 };
    positions.set(turn.id, i);
  }
  const rows = [];
  for (const o of observations) {
    if ([o.turnId, o.occurredAt, o.language, o.lemma, o.kind, o.heard, o.outcome,
      o.assistance, o.errorDomain].some(value => value.length > 256)) return { skipped: 1 };
    rows.push({
      id: String(rows.length).padStart(3, '0'), review_id: 'current', turn_id: o.turnId,
      occurred_at: o.occurredAt, language: o.language, lemma: o.lemma, kind: o.kind,
      heard: o.heard, outcome: shadowOutcome(o, turns, positions.get(o.turnId) ?? -1),
      assistance: o.assistance, error_domain: o.errorDomain,
    });
  }
  const { report } = foldCalls([{
    call: { id: 'current', user_id: 'local', language: call.language, status },
    phase: 'settled', revision: 1, rows,
  }]);
  const { pass, fail, assist, unknown, duplicate } = report.counts;
  return { rows: report.rows, pass, fail, assist, unknown, duplicate,
    applied: report.transitions.applied, cards: report.cards };
}

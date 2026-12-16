// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual } from 'node:util';
import { replay, type ShadowCall, type ShadowObservation } from './sbd-shadow.js';

/** Complete call image, not a delta. Stable review ID across live and settlement.
 * Increase revision within a phase for corrections. Omission withdraws an event;
 * keep an empty settled image as a tombstone against late deliveries. */
export interface CallSnapshot {
  call: ShadowCall;
  phase: 'live' | 'settled';
  revision: number;
  rows: readonly ShadowObservation[];
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Assign the returned state only after success: foldCalls([...state.calls, replacement]).
 * Rebuild from scratch because changing an early review can affect every later gap.
 * Input must be bounded by the caller; no clock, storage or shared mutable cache. */
export function foldCalls(input: readonly CallSnapshot[]) {
  const winners = new Map<string, CallSnapshot>();
  const versions = new Map<string, CallSnapshot>();
  for (const { call, phase, revision, rows } of input) {
    if (![call.id, call.user_id, call.language, call.status].every(nonempty) ||
        !['live', 'settled'].includes(phase) || !Number.isSafeInteger(revision) || revision < 0 ||
        !Array.isArray(rows)) throw Error('Invalid call snapshot');
    const unique = new Map<string, ShadowObservation>();
    for (const row of rows) {
      if (row.review_id !== call.id || ![row.id, row.turn_id, row.language, row.lemma,
          row.heard, row.kind, row.outcome, row.error_domain, row.assistance].every(nonempty) ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(row.occurred_at) ||
          !Number.isFinite(Date.parse(row.occurred_at))) throw Error('Invalid observation');
      const previous = unique.get(row.id);
      if (previous && !isDeepStrictEqual(previous, row)) throw Error('Conflicting observation');
      unique.set(row.id, { ...row });
    }
    const snapshot = { call: { ...call }, phase, revision,
      rows: [...unique.values()].sort((a, b) => compare(a.id, b.id)) };
    const version = JSON.stringify([call.id, phase, revision]);
    const retry = versions.get(version);
    if (retry && !isDeepStrictEqual(retry, snapshot)) throw Error('Conflicting revision');
    versions.set(version, snapshot);
    const old = winners.get(call.id);
    if (old && (old.call.user_id !== call.user_id || old.call.language !== call.language)) {
      throw Error('Review scope changed');
    }
    if (!old || (phase === old.phase ? revision > old.revision : phase === 'settled')) {
      winners.set(call.id, snapshot);
    }
  }
  const calls = [...winners.values()].sort((a, b) => compare(a.call.id, b.call.id));
  // Replay uses localeCompare for equal timestamps. Use fixed-width ordinal IDs
  // only in its transient input so ties follow raw event ID then review ID.
  const events = calls.flatMap(c => c.rows).sort((a, b) => compare(a.id, b.id));
  const rows = events.map((row, i) => ({ ...row, id: String(i).padStart(10, '0') }));
  return { calls, ...replay(calls.map(c => c.call), rows) };
}

function nonempty(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0;
}

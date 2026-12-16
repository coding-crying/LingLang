// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * Offline SBD shadow replay over after-call review observations. Pure: no DB, no clock.
 *
 * The baseline preserves the original feea67a runner, including weak assists.
 * The corroborated diagnostic additionally excludes those assists before dedup:
 *  - every `unknown` carries exactly one reason, so unknowns can be split
 *    before anyone relaxes an evidence gate;
 *  - weak evidence (a single live reading, or a model-reconciled dispute) is
 *    surfaced on its own, never as confirmed recall and never as a lapse;
 *  - every input row and every SBD call is reconciled to an outcome.
 * Unknowns are counted before deduplication and never reach update.
 */
import { type Card, update } from './sbd.js';

export type Signal = 'pass' | 'fail' | 'assist' | 'unknown';
export interface ShadowCall { id: string; user_id: string; language: string; status: string }
export interface ShadowObservation {
  id: string; review_id: string; turn_id: string; occurred_at: string; language: string; lemma: string;
  kind: string; heard: string; outcome: string; assistance: string; error_domain: string;
}

/** Readings corroborated by two sources (two live readings, or the re-hearing backed by one). */
const SETTLED = new Set(['agreed', 'reheard']);
/** One reading, or a dispute the model resolved: worth a recheck, never a grade. */
const WEAK_HEARING = new Set(['single', 'reconciled']);
type View = 'baseline' | 'corroborated';

export type Classified = { signal: Signal; reason: string | null; weak: 'solo' | 'lapse' | null };

/** Reasons are first-failing-gate, so each unknown has exactly one. */
export function classify(c: ShadowCall, o: ShadowObservation, view: View = 'corroborated'): Classified {
  const unknown = (reason: string, weak: Classified['weak'] = null): Classified => ({ signal: 'unknown', reason, weak });
  if (c.status !== 'ok') return unknown(`call_${c.status}`);
  if (c.language !== o.language) return unknown('language_mismatch');
  if (o.kind !== 'production') return unknown(`kind_${o.kind}`);
  if (o.heard === 'unusable') return unknown('heard_unusable');
  const settled = SETTLED.has(o.heard);
  if (o.outcome === 'failed') {
    if (o.error_domain !== 'retrieval') return unknown(`fail_domain_${o.error_domain}`);
    if (settled) return { signal: 'fail', reason: null, weak: null };
    return unknown(`fail_heard_${o.heard}`, WEAK_HEARING.has(o.heard) ? 'lapse' : null);
  }
  if (o.outcome !== 'succeeded') return unknown(`outcome_${o.outcome}`);
  if (!['none', 'grammar'].includes(o.error_domain)) return unknown(`success_domain_${o.error_domain}`);
  if (['partial_cue', 'answer_supplied'].includes(o.assistance)) {
    if (view === 'corroborated' && !settled) return unknown(`assist_heard_${o.heard}`);
    return { signal: 'assist', reason: null, weak: null };
  }
  if (o.assistance !== 'none') return unknown(`assistance_${o.assistance}`);
  if (settled) return { signal: 'pass', reason: null, weak: null };
  return unknown(`solo_heard_${o.heard}`, WEAK_HEARING.has(o.heard) ? 'solo' : null);
}

const keyOf = (c: ShadowCall, o: ShadowObservation) =>
  JSON.stringify([c.user_id, o.language, o.lemma.normalize('NFKC').toLowerCase().trim()]);

export interface ShadowReport {
  calls: number; callsWithoutRows: number; rows: number;
  counts: Record<Signal | 'duplicate', number>;
  unknownReasons: Record<string, number>;
  /** Signal mix by hearing quality, before duplicate suppression. */
  byHeard: Record<string, Record<Signal, number>>;
  transitions: { applied: number; failWithoutCard: number; assistSameCall: number; lapses: number };
  weak: {
    solo: { rows: number; turns: number; cards: number; neverConfirmed: number; recheckAfterLastConfirmed: number };
    lapse: { rows: number; turns: number; cards: number; onCardsWithState: number };
  };
  cards: number; immediate: number;
}

/**
 * Fold observations chronologically into SBD cards. Throws on a missing review,
 * an invalid time, or any count that fails to reconcile.
 */
export function replay(callRows: ShadowCall[], obsRows: ShadowObservation[], view: View = 'corroborated'): { report: ShadowReport; cards: Map<string, Card> } {
  const calls = new Map(callRows.map((c) => [c.id, c]));
  if (calls.size !== callRows.length) throw Error('Duplicate review id');
  for (const o of obsRows) if (!Number.isFinite(Date.parse(o.occurred_at))) throw Error(`Invalid occurred_at on ${o.id}`);
  const rows = [...obsRows].sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at) || a.id.localeCompare(b.id));
  const cards = new Map<string, Card>();
  const seen = new Set<string>();
  const counts = { pass: 0, fail: 0, assist: 0, unknown: 0, duplicate: 0 };
  const unknownReasons: Record<string, number> = {};
  const byHeard: ShadowReport['byHeard'] = Object.create(null);
  const transitions = { applied: 0, failWithoutCard: 0, assistSameCall: 0, lapses: 0 };
  const weakRows = { solo: 0, lapse: 0 };
  const weakTurns = { solo: new Set<string>(), lapse: new Set<string>() };
  const weakCards = { solo: new Set<string>(), lapse: new Set<string>() };
  let lapseOnState = 0;
  const lastConfirmed = new Map<string, number>();
  const lastSolo = new Map<string, number>();
  const used = new Set<string>();
  for (const o of rows) {
    const c = calls.get(o.review_id);
    if (!c) throw Error('Missing review');
    used.add(c.id);
    const key = keyOf(c, o);
    const turn = JSON.stringify([key, c.id, o.turn_id]);
    const at = Date.parse(o.occurred_at);
    const { signal, reason, weak } = classify(c, o, view);
    (byHeard[o.heard] ??= { pass: 0, fail: 0, assist: 0, unknown: 0 })[signal]++;
    if (signal !== 'unknown' && seen.has(turn)) { counts.duplicate++; continue; }
    if (signal !== 'unknown') seen.add(turn);
    counts[signal]++;
    if (reason) unknownReasons[reason] = (unknownReasons[reason] ?? 0) + 1;
    if (weak) {
      weakRows[weak]++; weakTurns[weak].add(turn); weakCards[weak].add(key);
      if (weak === 'lapse' && cards.has(key)) lapseOnState++;
      if (weak === 'solo') lastSolo.set(key, at);
    }
    if (signal === 'unknown') continue;
    if (signal === 'pass') lastConfirmed.set(key, at);
    const before = cards.get(key);
    const next = update(before, at, c.id, signal);

    if (next === before) { if (signal === 'fail') transitions.failWithoutCard++; else transitions.assistSameCall++; continue; }
    transitions.applied++;
    if (signal === 'fail') transitions.lapses++;
    cards.set(key, next!);
  }
  const soloKeys = [...weakCards.solo];
  const report: ShadowReport = {
    calls: calls.size, callsWithoutRows: calls.size - used.size, rows: rows.length, counts, unknownReasons, byHeard, transitions,
    weak: {
      solo: {
        rows: weakRows.solo, turns: weakTurns.solo.size, cards: weakCards.solo.size,
        neverConfirmed: soloKeys.filter((k) => !lastConfirmed.has(k)).length,
        recheckAfterLastConfirmed: soloKeys.filter((k) => lastConfirmed.has(k) && lastSolo.get(k)! > lastConfirmed.get(k)!).length,
      },
      lapse: { rows: weakRows.lapse, turns: weakTurns.lapse.size, cards: weakCards.lapse.size, onCardsWithState: lapseOnState },
    },
    cards: cards.size, immediate: [...cards.values()].filter((x) => x.due <= x.last).length,
  };
  reconcile(report);
  return { report, cards };
}

/** Every row and every SBD call lands in exactly one bucket. */
export function reconcile(r: ShadowReport) {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const check = (ok: boolean, what: string) => { if (!ok) throw Error(`Count does not reconcile: ${what}`); };
  const { pass, fail, assist, unknown, duplicate } = r.counts;
  check(pass + fail + assist + unknown + duplicate === r.rows, 'rows = signals + duplicates');
  check(sum(Object.values(r.unknownReasons)) === unknown, 'unknown = sum of reasons');
  check(sum(Object.values(r.byHeard).flatMap((x) => Object.values(x))) === r.rows, 'rows = byHeard');
  const t = r.transitions;
  check(t.applied + t.failWithoutCard + t.assistSameCall === pass + fail + assist, 'graded = applied + no-ops');
  check(t.lapses === fail - t.failWithoutCard, 'every lapse is a settled failure on an existing card');
  const prefixed = (p: string) => sum(Object.entries(r.unknownReasons).filter(([k]) => WEAK_HEARING.has(k.slice(p.length)) && k.startsWith(p)).map(([, v]) => v));
  check(r.weak.solo.rows === prefixed('solo_heard_'), 'weak solo rows = solo_heard_{single,reconciled}');
  check(r.weak.lapse.rows === prefixed('fail_heard_'), 'weak lapse rows = fail_heard_{single,reconciled}');
  check(r.weak.solo.turns <= r.weak.solo.rows && r.weak.solo.cards <= r.weak.solo.turns, 'weak solo rows >= turns >= cards');
  check(r.weak.lapse.turns <= r.weak.lapse.rows && r.weak.lapse.cards <= r.weak.lapse.turns, 'weak lapse rows >= turns >= cards');
  check(r.weak.solo.neverConfirmed + r.weak.solo.recheckAfterLastConfirmed <= r.weak.solo.cards, 'weak solo card split');
  check(r.callsWithoutRows >= 0 && r.callsWithoutRows <= r.calls, 'calls');
}

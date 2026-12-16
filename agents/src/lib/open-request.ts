/**
 * Session-local "open learner request" — the thing the learner asked the
 * tutor to help with (prepare a presentation, find a story, explain a word)
 * that should survive later coach updates until they finish or move on.
 *
 * 2026-11-29 (learner, call example): the learner asked for help with a
 * Halqa presentation. The planner's own SUMMARY recorded the request, but
 * the request itself lived only in a 5-turn window and a single nudge slot
 * that processor support notes overwrite. Every later nudge turned it into
 * "encourage them to describe…", and one reset the topic to their day.
 *
 * The planner owns detection (semantic, its optional TASK line); this ledger
 * only keeps the last confirmed value with ordering, scope and TTL fences.
 * It is never persisted: a temporary help request is not a durable goal or
 * preference.
 */

/** Turns a request survives without a planner reconfirmation. */
export const OPEN_REQUEST_TTL_TURNS = 12;
const MAX_REQUEST_CHARS = 200;

export interface OpenRequestDecision {
  /** Planner TASK value: string = open request, null = explicitly none, undefined = not stated. */
  task: string | null | undefined;
  /** totalUserTurns when the deciding planner snapshot was taken. */
  basisTurn: number;
  /** Session identity (session.userData) the decision was made for. */
  scope: unknown;
  language: string;
}

export type OpenRequestDisposition = 'set' | 'kept' | 'cleared' | 'stale' | 'unchanged';

interface OpenRequest {
  text: string;
  confirmedAtTurn: number;
  scope: unknown;
  language: string;
}

function clampRequest(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim().replace(/[.。]+$/u, '');
  return single.length > MAX_REQUEST_CHARS ? `${single.slice(0, MAX_REQUEST_CHARS - 1).trimEnd()}…` : single;
}

export class OpenRequestLedger {
  private current: OpenRequest | null = null;
  private epoch: { scope: unknown; language: string; basisTurn: number } | null = null;

  apply(decision: OpenRequestDecision): OpenRequestDisposition {
    const { scope, language, basisTurn } = decision;
    // A new session identity or language starts a fresh epoch.
    if (!this.epoch || this.epoch.scope !== scope || this.epoch.language !== language) {
      this.current = null;
      this.epoch = { scope, language, basisTurn: -Infinity };
    }
    // A decision built on an older snapshot cannot override a newer one.
    if (basisTurn < this.epoch.basisTurn) return 'stale';
    if (decision.task === undefined) return this.current ? 'kept' : 'unchanged';
    this.epoch.basisTurn = basisTurn;
    if (decision.task === null) {
      const had = this.current !== null;
      this.current = null;
      return had ? 'cleared' : 'unchanged';
    }
    const text = clampRequest(decision.task);
    if (!text) return this.current ? 'kept' : 'unchanged';
    this.current = { text, confirmedAtTurn: basisTurn, scope, language };
    return 'set';
  }

  /** The request visible to this scope/language at this turn, or null. */
  read(at: { scope: unknown; language: string; turn: number }): string | null {
    const request = this.current;
    if (!request || request.scope !== at.scope || request.language !== at.language) return null;
    if (at.turn - request.confirmedAtTurn > OPEN_REQUEST_TTL_TURNS) return null;
    return request.text;
  }
}

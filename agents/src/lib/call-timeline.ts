// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { validCallId } from './livekit-call-lifecycle.js';
import { safeTranscriptReason } from './transcript-summary.js';

const prefix = '[CallTimeline] ';
const events = [
  'worker.start', 'worker.cleanup', 'asr.segment', 'asr.native', 'asr.cascaded',
  'asr.final', 'asr.rejected', 'turn.accepted', 'grade.deferred', 'grade.started',
  'grade.updated', 'grade.no_update', 'grade.failed', 'grade.callback_failed',
  'participant.left', 'participant.returned', 'room.reconnecting', 'room.reconnected',
  'speech.created', 'audio.started', 'audio.completed', 'audio.interrupted', 'tool.executed', 'tool.error',
  'prompt.built', 'coach.note.instructions_updated', 'coach.note.injected_direct', 'coach.note',
  'coach.note.cached', 'coach.note.queued', 'coach.note.delivery_failed', 'coach.note.undeliverable',
] as const;
const tools = new Set([
  'submit_onboarding_verdict', 'lookup_lexeme', 'get_due_reviews', 'get_vocab_overview',
  'get_semantic_neighbors', 'get_active_goals', 'list_content_needing_info', 'record_content_answer',
  'show_learner_record', 'show_tutor_settings', 'update_tutor_settings', 'open_app_view',
  'show_teaching_visual', 'get_coach_context', 'remember_preference', 'set_target_language',
  'confirm_language_switch',
]);
type EventName = typeof events[number];
type Fields = {
  speechId?: number;
  tool?: unknown;
  reason?: unknown;
  turnSeq?: number;
  batchSize?: number;
  candidates?: number;
  updates?: number;
  again?: number;
  hard?: number;
  good?: number;
  easy?: number;
};
const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;

// Same projection at both boundaries. Never serialize SDK payloads, even on error.
function project(event: EventName, fields: Fields) {
  return {
    event,
    speechId: count(fields.speechId),
    tool: event.startsWith('tool.')
      ? typeof fields.tool === 'string' && tools.has(fields.tool) ? fields.tool : 'other'
      : undefined,
    reason: fields.reason === undefined ? undefined : safeTranscriptReason(fields.reason),
    turnSeq: count(fields.turnSeq), batchSize: count(fields.batchSize),
    candidates: count(fields.candidates), updates: count(fields.updates),
    again: count(fields.again), hard: count(fields.hard),
    good: count(fields.good), easy: count(fields.easy),
  };
}

export class CallTimeline {
  private readonly callId: string;
  private readonly attemptId = randomUUID();
  private seq = 0;
  private latest = 0;
  private speechSeq = 0;
  private readonly speech = new WeakMap<object, { turnId: number; speechId: number }>();
  private playing?: { turnId: number; speechId: number };

  constructor(callId: unknown, private readonly write: (line: string) => void) {
    this.callId = validCallId(callId) ? callId : randomUUID();
    this.mark('worker.start', 0);
  }

  begin(event: 'asr.segment' | 'asr.native' | 'asr.cascaded') {
    this.mark(event, ++this.latest);
    return this.latest;
  }

  coach(event: string) {
    if (event.startsWith('coach.note')) this.mark(event as EventName);
  }

  // The SDK supplies no learner ID here. Freeze the latest observed ingress at
  // generation creation, not at async completion. Unmatched handles stay unowned.
  created(handle?: object) {
    if (!handle || typeof handle !== 'object' || this.speech.has(handle)) return;
    const owner = { turnId: this.latest, speechId: ++this.speechSeq };
    this.speech.set(handle, owner);
    this.mark('speech.created', owner.turnId, owner);
  }

  started(handle?: object) {
    const owner = handle && this.speech.get(handle);
    this.playing = owner;
    this.mark('audio.started', owner?.turnId ?? 0, owner);
  }

  playback(interrupted: boolean) {
    const owner = this.playing;
    this.playing = undefined;
    this.mark(interrupted ? 'audio.interrupted' : 'audio.completed', owner?.turnId ?? 0, owner);
  }

  graded(turnId: number, turnSeq: number, candidates: number, failed: boolean,
    updates: readonly { grade: number }[]) {
    const grades = { again: 0, hard: 0, good: 0, easy: 0 };
    for (const update of updates) {
      switch (update?.grade) {
        case 1: grades.again++; break;
        case 2: grades.hard++; break;
        case 3: grades.good++; break;
        case 4: grades.easy++; break;
      }
    }
    this.mark(failed ? 'grade.failed' : updates.length ? 'grade.updated' : 'grade.no_update',
      turnId, { turnSeq, candidates, updates: updates.length, ...grades });
  }

  executed(handle: object | undefined, ev: {
    functionCalls?: { name?: unknown }[]; functionCallOutputs?: { isError?: boolean }[];
  }) {
    const owner = handle && this.speech.get(handle);
    if (!Array.isArray(ev?.functionCalls)) return;
    ev.functionCalls.forEach((call, i) => {
      this.mark(ev.functionCallOutputs?.[i]?.isError ? 'tool.error' : 'tool.executed',
        owner?.turnId ?? 0, { speechId: owner?.speechId, tool: call?.name });
    });
  }

  mark(event: EventName, turnId = this.latest, fields: Fields = {}) {
    try {
      if (!events.includes(event) || count(turnId) === undefined) return;
      this.write(prefix + JSON.stringify({
        callId: this.callId, attemptId: this.attemptId, seq: ++this.seq,
        at: Date.now(), turnId, ...project(event, fields),
      }));
    } catch { /* Telemetry loss must not interrupt speech or grading. */ }
  }
}

function parseLine(line: string, callId: string) {
  if (!line.startsWith(prefix)) return;
  try {
    const row = JSON.parse(line.slice(prefix.length));
    if (row?.callId !== callId || !validCallId(row.attemptId) || !events.includes(row.event)) return;
    const seq = count(row.seq);
    const at = count(row.at);
    const turnId = count(row.turnId);
    if (!seq || at === undefined || turnId === undefined) return;
    return { callId, attemptId: row.attemptId, seq, at, turnId, ...project(row.event, row) };
  } catch { return; } // Truncated log line.
}

type Row = NonNullable<ReturnType<typeof parseLine>>;

/** Replay one call from mixed worker stdout. Sequence wins over clock rollback
 * within a worker. Across workers only observed time and deterministic ties exist. */
export function reconstructCall(lines: Iterable<string>, callId: string) {
  const attempts = new Map<string, Map<number, Row>>();
  if (!validCallId(callId)) return [];
  for (const line of lines) {
    const row = parseLine(line, callId);
    if (!row) continue;
    const attempt = attempts.get(row.attemptId) ?? new Map<number, Row>();
    attempt.set(row.seq, row);
    attempts.set(row.attemptId, attempt);
  }
  const ordered: Array<Row & { missingBefore: number; orderAt: number }> = [];
  for (const attempt of attempts.values()) {
    let previous = 0;
    let orderAt = 0;
    for (const row of [...attempt.values()].sort((a, b) => a.seq - b.seq)) {
      orderAt = Math.max(orderAt, row.at);
      ordered.push({ ...row, orderAt, missingBefore: row.seq - previous - 1 });
      previous = row.seq;
    }
  }
  return ordered.sort((a, b) => a.orderAt - b.orderAt ||
    a.attemptId.localeCompare(b.attemptId) || a.seq - b.seq);
}

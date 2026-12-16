// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { Worker } from 'node:worker_threads';
import type { ArchivedEvent } from '../conversation-archive.js';
import type { EvidenceScope } from './evidence.js';

type Metric = { depth: number; latencyMs: number; state: string };
export type Reply = { eventId: string; concepts?: string[]; depth: number };
export type Request = { row: ArchivedEvent; deadline: number };

function entry() {
  if (!import.meta.url.endsWith('.ts')) return new URL('./turn-worker.js', import.meta.url);
  const api = JSON.stringify(import.meta.resolve('tsx/esm/api'));
  const url = JSON.stringify(new URL('./turn-worker.ts', import.meta.url).href);
  return new URL(
    'data:text/javascript,' +
      encodeURIComponent(`import {register} from ${api}; register(); await import(${url});`),
  );
}

/** One mailbox per authenticated call. Neither SQLite nor matching runs on the voice loop. */
export function startTurnShadow(
  owner: EvidenceScope,
  path = process.env.LINGLANG_ANALYZER_DB,
  report: (m: Metric) => void = (m) => console.error('[turn-shadow]', m),
  workerEntry?: URL,
) {
  if (!path) return;
  const { userId, sessionId, language } = owner;
  const scope = { userId, sessionId, language };
  const waiting = new Map<string, { turnId: string; start: number }>();
  const seen = new Set<string>();
  const latest = new Map<string, { sequence: number; eventId: string; concepts?: string[] }>();
  let closed = false;
  function metric(m: Metric) {
    try {
      report(m);
    } catch {
      /* telemetry cannot affect voice */
    }
  }
  let worker: Worker;
  function close() {
    if (closed) return;
    closed = true;
    waiting.clear();
    seen.clear();
    latest.clear();
    void worker.terminate().catch(() => {});
  }
  function failed() {
    if (!closed) metric({ state: 'offline', depth: -1, latencyMs: 0 });
    close();
  }
  try {
    worker = new Worker(workerEntry ?? entry(), { workerData: { scope, path }, execArgv: [] });
  } catch {
    metric({ state: 'offline', depth: -1, latencyMs: 0 });
    return;
  }
  worker
    .on('error', failed)
    .on('exit', failed)
    .on('message', (reply: Reply) => {
      const pending = waiting.get(reply.eventId);
      if (!pending || closed) return;
      waiting.delete(reply.eventId);
      const current = latest.get(pending.turnId);
      const latencyMs = performance.now() - pending.start;
      const stale = current?.eventId !== reply.eventId || latencyMs >= 15000;
      if (current && !stale && reply.concepts) current.concepts = reply.concepts;
      metric({
        depth: reply.depth,
        latencyMs,
        state: stale ? 'stale' : reply.concepts ? 'done' : 'skipped',
      });
    });
  worker.unref();
  return {
    close,
    pending: () => waiting.size,
    read(turnId: string) {
      const current = latest.get(turnId);
      if (current?.concepts) return { eventId: current.eventId, concepts: [...current.concepts] };
    },
    offer(row: ArchivedEvent, sequence: number) {
      if (
        closed ||
        row.role !== 'learner' ||
        row.userId !== userId ||
        row.sessionId !== sessionId ||
        row.language !== language
      )
        return;
      if (seen.has(row.id)) return metric({ state: 'duplicate', depth: -1, latencyMs: 0 });
      if (seen.size >= 2048) return failed();
      seen.add(row.id);
      const prior = latest.get(row.turnId);
      if (!prior || prior.sequence < sequence)
        latest.set(row.turnId, { sequence, eventId: row.id });
      if (waiting.size >= 32) return metric({ state: 'full', depth: -1, latencyMs: 0 });
      waiting.set(row.id, { turnId: row.turnId, start: performance.now() });
      try {
        worker.postMessage({ row, deadline: Date.now() + 15000 } satisfies Request);
      } catch {
        failed();
      }
    },
  };
}

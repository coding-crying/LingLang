// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { parentPort, workerData } from 'node:worker_threads';
import type { ArchivedEvent } from '../conversation-archive.js';
import { openAnalyzerQueue } from './analyzer-queue.js';
import { archiveEvidence, type EvidenceScope } from './evidence.js';
import { packFor } from './registry.mjs';
import type { Reply, Request } from './turn-shadow.js';

const { scope, path }: { scope: EvidenceScope; path: string } = workerData;
const queue = openAnalyzerQueue(path, scope, true)!;
const pack = packFor(scope.language);
const lineage = new Map<string, ArchivedEvent>();

async function processTurn({ row, deadline }: Request): Promise<Reply> {
  const eventId = row.id;
  const job = { eventId, analyzer: 'pack-v1', priority: 1, deadline };
  if (queue.enqueue(job) !== 'queued') return { eventId, depth: queue.depth() };
  const depth = queue.depth();
  const concepts = await queue.runOne(async () => {
    const chain = [row];
    let parent = row.revisionOf;
    while (parent && chain.length < 32) {
      const previous = lineage.get(parent);
      if (!previous) break;
      chain.push(previous);
      parent = previous.revisionOf;
    }
    const event = archiveEvidence(scope, chain)[0]!;
    lineage.set(eventId, { ...row, text: '' });
    if (event.role !== 'learner' || event.status === 'rejected' || event.interrupted) return [];
    return [...new Set([...pack.match(row.text).map((hit) => hit.id), ...pack.senses(row.text)])];
  }, job);
  if (!concepts) queue.cancel(eventId, job.analyzer);
  return { eventId, depth, concepts };
}

parentPort!.on('message', (request: Request) => {
  void processTurn(request).then(
    (reply) => parentPort!.postMessage(reply),
    () => {
      parentPort!.postMessage({ eventId: request.row.id, depth: -1 });
    },
  );
});

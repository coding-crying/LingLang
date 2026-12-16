// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type { ObservationRow } from '../review/project.js';
import type { CallTurn } from '../review/types.js';
import { openAnalyzerQueue } from './analyzer-queue.js';
import { projectConstructions } from './construction-state.js';
import type { ReviewScope } from './evidence.js';

export type ConstructionShadow = ReviewScope & {
  constructions: ReturnType<typeof projectConstructions>;
};

/** After-call process only. Never promote a raw match to a reviewed success. */
export async function projectSavedReview(
  path: string,
  scope: ReviewScope,
  turns: CallTurn[],
  rows: ObservationRow[],
): Promise<ConstructionShadow | undefined> {
  const start = performance.now();
  const queue = openAnalyzerQueue(path, scope, true)!;
  try {
    const job = {
      eventId: scope.reviewId,
      analyzer: 'construction-v1',
      priority: 5,
      deadline: Date.now() + 15000,
    };
    if (queue.enqueue(job) !== 'queued') return;
    const depth = queue.depth();
    const result = await queue.runOne(async () => {
      // Single immutable save, not a version comparison across replacement UUIDs.
      const review = {
        turns: turns.map((turn) => ({ ...scope, ...turn })),
        rows: rows.map((row) => ({ ...scope, ...row })),
      };
      return {
        ...scope,
        constructions: projectConstructions(scope, [{ ...scope, revision: 0, review }]),
      };
    }, job);
    if (!result) queue.cancel(job.eventId, job.analyzer);
    console.error('[construction-shadow]', {
      depth,
      latencyMs: performance.now() - start,
      ok: !!result,
    });
    return result;
  } finally {
    queue.close();
  }
}

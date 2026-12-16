// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/**
 * The planner's after-call review, from the command line.
 *
 *   DATABASE_URL=... tsx src/scripts/review-call.ts <session-id-fragment> [--apply] [--no-model]
 *   DATABASE_URL=... tsx src/scripts/review-call.ts --backfill [--user U] [--limit N] [--quiet-minutes M] [--apply]
 *
 * Default is a dry run: it prints the settled transcript, the observations and
 * the digest, and writes nothing. --apply stores the review and rebuilds the
 * learner's record. --backfill reviews archived calls that have none yet
 * (newest first, skipping calls with activity in the last M minutes, default 3);
 * this is what the timer runs.
 *
 * Model: LINGLANG_REVIEW_LLM_URL/MODEL/KEY, else the planner's endpoint.
 * Kept audio: LINGLANG_CALL_AUDIO_DIR; re-hearing model: LINGLANG_REHEAR_ASR_MODEL.
 */
import dotenv from 'dotenv';
import postgres from 'postgres';
import { reviewEndpointFromEnv } from '../lib/review/model.js';
import { readKeptAudio, rehearWithQwen, reviewCall } from '../lib/review/run.js';
import type { ReviewDeps } from '../lib/review/run.js';
import { ReviewStore } from '../lib/review/store.js';

dotenv.config({ path: '.env.local', quiet: true });
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const fragment = args.find((a, i) => !a.startsWith('--') && !['--user', '--limit', '--quiet-minutes'].includes(args[i - 1] ?? ''));
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be set explicitly (unset means the live DB)');
if (!fragment && !flag('--backfill')) throw new Error('usage: review-call.ts <session-id-fragment> | --backfill  [--apply]');

const apply = flag('--apply');
const sql = postgres(process.env.DATABASE_URL, {
  max: 2,
  onnotice: () => {},
  ...(apply ? {} : { connection: { default_transaction_read_only: 'on' } as any }),
});
if (flag('--beta-only') && (fragment || !flag('--backfill'))) throw new Error('beta requires backfill');
const store = new ReviewStore(sql, flag('--beta-only'));
const endpoint = flag('--no-model') ? null : reviewEndpointFromEnv();
const deps: ReviewDeps = {
  store,
  endpoint,
  reconcile: process.env.LINGLANG_REVIEW_RECONCILE === 'model',
  ...(process.env.LINGLANG_CALL_AUDIO_DIR ? { readAudio: (session, turn) => readKeptAudio(session, turn), rehear: rehearWithQwen() } : {}),
};

try {
  const sessions: { sessionId: string; userId?: string }[] = fragment
    ? [{ sessionId: fragment }]
    : await store.unreviewedCalls(value('--user') ?? null, Number(value('--limit') ?? 5), Number(value('--quiet-minutes') ?? 3));
  console.log(`${apply ? 'APPLY' : 'dry run'}; model=${endpoint?.model ?? 'none'}; audio=${process.env.LINGLANG_CALL_AUDIO_DIR ? 'kept' : 'none'}; calls=${sessions.length}`);
  for (const { sessionId: session, userId } of sessions) {
    try {
      const result = await reviewCall(session, deps, { dryRun: !apply, userId });
      console.log(`\n=== ${session}\nstatus=${result.status} turns=${result.turns} observations=${result.observations} dropped=${result.dropped}`);
      if (!flag('--backfill') || flag('--verbose')) {
        for (const turn of result.transcript) {
          const tag = turn.role === 'tutor' ? 'TUTOR' : `LEARNER[${turn.heard}]`;
          console.log(`${turn.occurredAt.slice(11, 19)} ${tag}: ${turn.text}`);
          if (turn.role === 'learner' && turn.heard !== 'agreed') console.log(`           sources: ${JSON.stringify(turn.sources)}`);
          for (const row of result.rows.filter((r) => r.turnId === turn.id)) {
            console.log(`           -> ${row.lemma} (${row.form}) ${row.kind} ${row.assistance} ${row.outcome} ${row.errorDomain}${row.pattern ? ` ${row.pattern}` : ''}`);
          }
        }
        if (result.digest.dropCounts) console.log('dropCounts', result.digest.dropCounts);
      }
      console.log(`digest ${JSON.stringify(result.digest)}`);
    } catch (error) {
      console.log(`\n=== ${session}\nfailed: ${String(error).slice(0, 200)}`);
      // Back off this call (retried in 6 h) so a persistent failure cannot fill every batch.
      if (apply && userId) await store.recordFailure(userId, session, error).catch(() => {});
    }
  }
} finally {
  await sql.end({ timeout: 2 });
}

// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { z } from 'zod';
import type { EvidenceScope } from './evidence.js';

const id = z.string().regex(/^[\w.:@-]{1,200}$/);
const input = z.object({
  eventId: id, analyzer: id,
  priority: z.number().int().min(0).max(9),
  deadline: z.number().int().safe(),
}).strict();
export type AnalyzerJob = z.infer<typeof input>;

/** Worker-side only. Bind scope from trusted ownership, never an analyzer response. */
export function openAnalyzerQueue(path: string, scope: EvidenceScope, enabled = false, clock = Date.now) {
  if (enabled !== true) return undefined;
  const owner = id.parse(scope.userId);
  const key = JSON.stringify([owner, id.parse(scope.sessionId),
    z.string().regex(/^[a-z]{2,3}$/).parse(scope.language)]);
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(path);
  // Simultaneous first opens can fail WAL conversion immediately despite busy_timeout.
  const until = performance.now() + 500;
  for (;;) {
    try {
      db.exec(`PRAGMA busy_timeout=500;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS analyzer_jobs (
      owner TEXT NOT NULL, scope TEXT NOT NULL, eventId TEXT NOT NULL, analyzer TEXT NOT NULL,
      priority INTEGER NOT NULL, deadline INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0, ready INTEGER NOT NULL DEFAULT 0, token TEXT,
      UNIQUE(scope,eventId,analyzer)
    ) STRICT`);
      break;
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== 5 || performance.now() >= until) {
        db.close();
        throw error;
      }
      // Worker-only, like the synchronous SQLite busy handler.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }

  function transaction<T>(fn: (now: number) => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const now = clock();
      db.prepare(`DELETE FROM analyzer_jobs WHERE deadline<=?`).run(now);
      db.prepare(`UPDATE analyzer_jobs SET state=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
        token=NULL WHERE state='running' AND ready<=?`).run(now);
      const result = fn(now);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    close: () => db.close(),
    async runOne<T>(analyze: (job: AnalyzerJob, signal: AbortSignal) => Promise<T>, only?: Pick<AnalyzerJob, 'eventId' | 'analyzer'>): Promise<T | undefined> {
      const lease = this.claim(only);
      if (!lease) return;
      const { token, attempts: _attempts, leaseUntil, ...job } = lease;
      const controller = new AbortController();
      let poll: NodeJS.Timeout | undefined;
      const stopped = new Promise<never>((_, reject) => {
        const check = () => {
          try {
            const remaining = leaseUntil - clock();
            if (remaining <= 0 || !db.prepare(`SELECT 1 FROM analyzer_jobs WHERE scope=? AND token=?`)
              .get(key, token)) {
              reject(new Error('Analyzer lease lost'));
              controller.abort();
              return;
            }
            poll = setTimeout(check, Math.min(remaining, 100));
          } catch (error) {
            reject(error);
            controller.abort();
          }
        };
        check();
      });
      let value: T;
      try {
        value = await Promise.race([stopped, Promise.resolve().then(() => {
          controller.signal.throwIfAborted();
          return analyze(job, controller.signal);
        })]);
      } catch {
        this.finish(token, false);
        return;
      } finally {
        clearTimeout(poll);
      }
      if (this.finish(token, true)) return value;
    },
    claim(only?: Pick<AnalyzerJob, 'eventId' | 'analyzer'>) {
      return transaction((now) => {
        const running = db.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE owner=?) AS owned
          FROM analyzer_jobs WHERE state='running'`).get(owner)!;
        if (Number(running.total) >= 16 || Number(running.owned) >= 2) return undefined;
        const token = randomUUID();
        const row = db.prepare(`UPDATE analyzer_jobs SET state='running', attempts=attempts+1,
          token=?, ready=min(deadline,?) WHERE rowid=(SELECT rowid FROM analyzer_jobs
          WHERE scope=? AND state='queued' AND ready<=?
          AND (? IS NULL OR (eventId=? AND analyzer=?)) ORDER BY priority DESC,rowid LIMIT 1)
          RETURNING eventId, analyzer, priority, deadline, attempts, ready`)
          .get(token, now + 10000, key, now, only?.eventId ?? null, only?.eventId ?? null, only?.analyzer ?? null);
        if (!row) return undefined;
        const { attempts, ready, ...job } = row;
        return { ...input.parse(job), token, attempts: Number(attempts), leaseUntil: Number(ready) };
      });
    },
    finish(token: string, success: boolean) {
      return transaction((now) => db.prepare(`UPDATE analyzer_jobs SET token=NULL,
        state=CASE WHEN ? THEN 'done' WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
        ready=?+500*attempts WHERE scope=? AND state='running' AND token=?`)
        .run(Number(success), now, key, token).changes === 1);
    },
    cancel(eventId: string, analyzer: string) {
      return transaction(() => db.prepare(`UPDATE analyzer_jobs SET token=NULL,state='cancelled'
        WHERE scope=? AND eventId=? AND analyzer=? AND state IN ('queued','running')`)
        .run(key, eventId, analyzer).changes === 1);
    },
    depth: () => transaction(() => Number(db.prepare(`SELECT count(*) AS n FROM analyzer_jobs
      WHERE scope=? AND state IN ('queued','running')`).get(key)!.n)),
    enqueue(job: AnalyzerJob) {
      const { eventId, analyzer, priority, deadline } = input.parse(job);
      return transaction((now) => {
        if (deadline <= now || deadline > now + 86400000) return 'invalid-deadline';
        if (db.prepare(`SELECT 1 FROM analyzer_jobs WHERE scope=? AND eventId=? AND analyzer=?`)
          .get(key, eventId, analyzer)) return 'duplicate';
        const counts = db.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE owner=?) AS owned
          FROM analyzer_jobs`).get(owner)!;
        if (Number(counts.total) >= 4096 || Number(counts.owned) >= 256) return 'full';
        db.prepare(`INSERT INTO analyzer_jobs(owner,scope,eventId,analyzer,priority,deadline)
          VALUES(?,?,?,?,?,?)`).run(owner, key, eventId, analyzer, priority, deadline);
        return 'queued';
      });
    },
  };
}

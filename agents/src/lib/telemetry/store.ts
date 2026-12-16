import { sql } from 'drizzle-orm';
import type { StoredEvent } from './events.js';

/** Where sanitized events go. Kept tiny so tests can use an array. */
export interface TelemetryStore {
  insertMany(events: StoredEvent[]): Promise<void>;
  purgeOlderThan(days: number): Promise<number>;
  /** Removes every event keyed to this pseudonymous id; returns how many were removed. */
  deleteByUid(uid: string): Promise<number>;
}

type Exec = (query: ReturnType<typeof sql>) => Promise<unknown>;

export function pgTelemetryStore(execute: Exec): TelemetryStore {
  return {
    async insertMany(events) {
      if (!events.length) return;
      const rows = events.map((e) => sql`(${new Date(e.ts).toISOString()}::timestamptz, ${e.name}, ${e.uid}, ${e.build}, ${JSON.stringify(e.props)}::jsonb)`);
      await execute(sql`INSERT INTO telemetry_events (ts, name, uid, build, props) VALUES ${sql.join(rows, sql`, `)}`);
    },
    async purgeOlderThan(days) {
      const result = (await execute(sql`WITH gone AS (DELETE FROM telemetry_events WHERE ts < now() - make_interval(days => ${days}) RETURNING 1) SELECT count(*)::int AS n FROM gone`)) as { n: number }[] | undefined;
      return Number(Array.from(result ?? [])[0]?.n ?? 0);
    },
    async deleteByUid(uid) {
      const result = (await execute(sql`WITH gone AS (DELETE FROM telemetry_events WHERE uid = ${uid} RETURNING 1) SELECT count(*)::int AS n FROM gone`)) as { n: number }[] | undefined;
      return Number(Array.from(result ?? [])[0]?.n ?? 0);
    },
  };
}

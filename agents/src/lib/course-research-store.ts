// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { type SQL, sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import type {
  CourseResearchConfirmation,
  CourseResearchInput,
  CourseResearchPage,
  CourseResearchRecord,
} from '../shared/course-research.js';
import {
  MAX_HISTORY_BYTES,
  MAX_LIST_BYTES,
  MAX_LIST_ITEMS,
  MAX_MAPPING_REFERENCES,
  MAX_RECORD_BYTES,
} from './course-research-limits.js';
import { researchRevision } from './course-research-validation.js';

export type { CourseResearchConfirmation } from '../shared/course-research.js';

type Row = Record<string, unknown>;

export interface CourseResearchExecutor {
  execute(query: SQL): Promise<readonly Row[]>;
  transaction<T>(work: (tx: CourseResearchExecutor) => Promise<T>): Promise<T>;
}

export type CourseResearchRetry = Partial<
  Pick<CourseResearchInput, 'term' | 'institution' | 'courseCodes' | 'syllabusUrl' | 'syllabusText'>
>;

export type CourseResearchRunUpdate = Partial<
  Pick<
    CourseResearchRecord,
    'stage' | 'summary' | 'citations' | 'coverage' | 'uncertainties' | 'questions' | 'error'
  >
> & {
  status?: 'researching' | 'needs_input' | 'ready' | 'failed';
};

export interface CourseResearchSourceMetadata {
  id: string;
  title: string;
  language: string;
  chunks: { id: string; ord: number; title: string; parentTitle: string | null }[];
}

export interface CourseResearchClaim {
  record: CourseResearchRecord;
  userId: string;
  runToken: string;
}

export interface CourseResearchStore {
  create(userId: string, input: CourseResearchInput): Promise<CourseResearchRecord>;
  get(userId: string, id: string): Promise<CourseResearchRecord | null>;
  list(
    userId: string,
    language: string,
    sourceId?: string,
    cursor?: string,
  ): Promise<CourseResearchPage>;
  listConfirmedPage(userId: string, language: string, cursor?: string): Promise<CourseResearchPage>;
  listConfirmed(userId: string, language: string): Promise<CourseResearchRecord[]>;
  retry(
    userId: string,
    id: string,
    patch: CourseResearchRetry,
  ): Promise<CourseResearchRecord | null>;
  confirm(
    userId: string,
    id: string,
    confirmation: CourseResearchConfirmation,
  ): Promise<CourseResearchRecord | null>;
  claimNext(leaseMs?: number): Promise<CourseResearchClaim | null>;
  updateRun(
    id: string,
    runToken: string,
    patch: CourseResearchRunUpdate,
    leaseMs?: number,
  ): Promise<boolean>;
  getSourceMetadata(
    userId: string,
    sourceId: string,
    language: string,
  ): Promise<CourseResearchSourceMetadata | null>;
}

export class CourseResearchStoreError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'CourseResearchStoreError';
  }
}

// Importing tutor context must not open a DB or load .env. Only executing a real
// operation loads the app's existing Drizzle connection; tests inject an executor.
const lazyExecutor: CourseResearchExecutor = {
  async execute(query) {
    const { db } = await import('../db/index.js');
    return [...(await db.execute(query))] as Row[];
  },
  async transaction(work) {
    const { db } = await import('../db/index.js');
    return db.transaction(async (tx) => {
      const executor: CourseResearchExecutor = {
        async execute(query) {
          return [...(await tx.execute(query))] as Row[];
        },
        async transaction(nested) {
          return nested(executor);
        },
      };
      return work(executor);
    });
  },
};

const FIELDS = sql`r.id, r.revision, r.input, r.status, r.stage, r.summary, r.citations,
  r.coverage, r.uncertainties, r.questions, r.selected_coverage_ids AS "selectedCoverageIds",
  r.learner_note AS "learnerNote", r.error, r.created_at AS "createdAt", r.updated_at AS "updatedAt"`;

// A changed owner/language or removed source must also hide historical records.
const ACCESSIBLE = sql`(r.source_id IS NULL OR EXISTS (
  SELECT 1 FROM content_sources s WHERE s.id=r.source_id
  AND s.owner_id=r.user_id AND s.language=r.language))`;

function asRecord(row: Row): CourseResearchRecord {
  const {
    id,
    revision,
    input,
    status,
    stage,
    summary,
    citations,
    coverage,
    uncertainties,
    questions,
    selectedCoverageIds,
    learnerNote,
    error,
    createdAt,
    updatedAt,
  } = row;
  return {
    id,
    revision,
    input,
    status,
    stage,
    summary,
    citations,
    coverage,
    uncertainties,
    questions,
    selectedCoverageIds,
    learnerNote,
    error,
    createdAt: new Date(createdAt as string | Date).toISOString(),
    updatedAt: new Date(updatedAt as string | Date).toISOString(),
  } as CourseResearchRecord;
}

function leaseDuration(value = 180_000): number {
  if (!Number.isFinite(value) || value < 1_000 || value > 600_000) {
    throw new CourseResearchStoreError('Research lease must be between 1 and 600 seconds.', 400);
  }
  return Math.floor(value);
}

async function getOwned(tx: CourseResearchExecutor, userId: string, id: string, lock = false) {
  const rows = await tx.execute(sql`SELECT ${FIELDS} FROM course_research r
    WHERE r.id=${id} AND r.user_id=${userId} AND ${ACCESSIBLE}
    ${lock ? sql`FOR UPDATE OF r` : sql``}`);
  return rows[0] ? asRecord(rows[0]) : null;
}

async function checkSource(tx: CourseResearchExecutor, userId: string, input: CourseResearchInput) {
  if (!input.sourceId) return;
  const rows = await tx.execute(sql`SELECT id FROM content_sources
    WHERE id=${input.sourceId} AND owner_id=${userId} AND language=${input.language} FOR SHARE`);
  if (!rows.length)
    throw new CourseResearchStoreError('Source not found for this owner and language.', 404);
}

async function lockAdmission(tx: CourseResearchExecutor, userId: string) {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`course-research:${userId}`}, 0))`,
  );
}

async function admit(tx: CourseResearchExecutor, userId: string, replacingId?: string) {
  const [counts] = await tx.execute(sql`SELECT
    (SELECT count(*)::integer FROM course_research WHERE user_id=${userId}
      AND status IN ('queued','researching') ${replacingId ? sql`AND id<>${replacingId}` : sql``}) AS active,
    (SELECT count(*)::integer FROM course_research_attempts WHERE user_id=${userId}
      AND created_at>now()-interval '24 hours') AS daily`);
  if (Number(counts?.active) >= 5)
    throw new CourseResearchStoreError('Active research limit reached (5).', 429);
  if (Number(counts?.daily) >= 50)
    throw new CourseResearchStoreError('Research limit reached (50 attempts per 24 hours).', 429);
  await tx.execute(sql`DELETE FROM course_research_attempts WHERE user_id=${userId}
    AND created_at<=now()-interval '24 hours'`);
  await tx.execute(sql`INSERT INTO course_research_attempts(user_id) VALUES (${userId})`);
}

function assertWriteBudget(value: unknown): void {
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_RECORD_BYTES - 1024) {
    throw new CourseResearchStoreError(
      'Course research record exceeds its byte limit; use a narrower syllabus excerpt.',
      400,
    );
  }
}

async function boundedWrite(tx: CourseResearchExecutor, query: SQL): Promise<readonly Row[]> {
  try {
    return await tx.execute(query);
  } catch (error) {
    if (
      error instanceof Error &&
      /course_research_(?:record_bytes|mapping_reference)_limit/.test(error.message)
    ) {
      throw new CourseResearchStoreError(
        'Course research record exceeds its byte or mapping reference limit; use a narrower syllabus excerpt.',
        400,
      );
    }
    throw error;
  }
}

function decodeCursor(cursor?: string): { time: string; id: string } | undefined {
  if (cursor === undefined) return undefined;
  try {
    if (cursor.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!Array.isArray(value) || value.length !== 2) throw new Error();
    const [time, id] = value;
    if (
      typeof time !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(time) ||
      !Number.isFinite(Date.parse(time)) ||
      typeof id !== 'string' ||
      !id.length ||
      id.length > 160
    )
      throw new Error();
    return { time, id };
  } catch {
    throw new CourseResearchStoreError('Invalid research list cursor.', 400);
  }
}

async function listPage(
  executor: CourseResearchExecutor,
  userId: string,
  language: string,
  sourceId?: string,
  cursor?: string,
  confirmed = false,
): Promise<CourseResearchPage> {
  const after = decodeCursor(cursor);
  // Materialize only tiny keys/byte counts first. The full JSON fields never
  // leave PostgreSQL unless this page fits both its count and byte budgets.
  const rows = await executor.execute(sql`WITH candidates AS MATERIALIZED (
    SELECT r.id, r.created_at, r.record_bytes FROM course_research r
    WHERE r.user_id=${userId} AND r.language=${language} AND ${ACCESSIBLE}
      ${sourceId === undefined ? sql`` : sql`AND r.source_id=${sourceId}`}
      ${confirmed ? sql`AND r.status='confirmed'` : sql``}
      ${after ? sql`AND (r.created_at,r.id)<(${after.time}::timestamptz,${after.id})` : sql``}
    ORDER BY r.created_at DESC,r.id DESC LIMIT ${MAX_LIST_ITEMS + 1}
  ), budget AS (
    SELECT *,sum(record_bytes) OVER (ORDER BY created_at DESC,id DESC) AS bytes FROM candidates
  ), chosen AS MATERIALIZED (
    SELECT * FROM budget WHERE bytes<=${MAX_LIST_BYTES - 4096}
    ORDER BY created_at DESC,id DESC LIMIT ${MAX_LIST_ITEMS}
  ) SELECT ${FIELDS},
    to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime",
    (SELECT count(*) FROM candidates) > (SELECT count(*) FROM chosen) AS "hasMore"
    FROM course_research r JOIN chosen ON chosen.id=r.id
    ORDER BY r.created_at DESC,r.id DESC`);
  const last = rows.at(-1);
  return {
    items: rows.map(asRecord),
    ...(last?.hasMore
      ? {
          nextCursor: Buffer.from(JSON.stringify([last.cursorTime, last.id])).toString('base64url'),
        }
      : {}),
  };
}

export function createCourseResearchStore(
  executor: CourseResearchExecutor = lazyExecutor,
): CourseResearchStore {
  return {
    async create(userId, input) {
      assertWriteBudget(input);
      return executor.transaction(async (tx) => {
        await lockAdmission(tx, userId);
        await checkSource(tx, userId, input);
        await admit(tx, userId);
        const rows = await boundedWrite(
          tx,
          sql`INSERT INTO course_research AS r
          (id,user_id,language,source_id,input) VALUES
          (${randomUUID()},${userId},${input.language},${input.sourceId ?? null},${JSON.stringify(input)}::jsonb)
          RETURNING ${FIELDS}`,
        );
        if (!rows[0]) throw new Error('Course research insertion returned no record.');
        return asRecord(rows[0]);
      });
    },

    get(userId, id) {
      return getOwned(executor, userId, id);
    },

    list(userId, language, sourceId, cursor) {
      return listPage(executor, userId, language, sourceId, cursor);
    },

    listConfirmedPage(userId, language, cursor) {
      return listPage(executor, userId, language, undefined, cursor, true);
    },

    async listConfirmed(userId, language) {
      const items: CourseResearchRecord[] = [];
      let bytes = 0;
      let cursor: string | undefined;
      do {
        const page = await listPage(executor, userId, language, undefined, cursor, true);
        bytes += Buffer.byteLength(JSON.stringify(page.items));
        if (bytes > MAX_HISTORY_BYTES)
          throw new CourseResearchStoreError(
            'Confirmed course history exceeds the legacy array byte limit. Consume listConfirmedPage or iterateConfirmedCourseResearch to include older records.',
            409,
          );
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    },

    async retry(userId, id, patch) {
      return executor.transaction(async (tx) => {
        await lockAdmission(tx, userId);
        const record = await getOwned(tx, userId, id, true);
        if (!record) return null;
        // Enumerate mutable input keys so runtime callers cannot switch owners,
        // language or source by sneaking extra properties past TypeScript.
        const input = { ...record.input };
        for (const key of [
          'term',
          'institution',
          'courseCodes',
          'syllabusUrl',
          'syllabusText',
        ] as const) {
          if (Object.hasOwn(patch, key)) Object.assign(input, { [key]: patch[key] });
        }
        if (!input.institution || !input.courseCodes?.length) {
          throw new CourseResearchStoreError('Institution and course codes are required.', 400);
        }
        assertWriteBudget(input);
        await checkSource(tx, userId, input);
        await admit(tx, userId, id);
        const rows = await boundedWrite(
          tx,
          sql`UPDATE course_research AS r SET input=${JSON.stringify(input)}::jsonb,
          status='queued',stage='Queued',summary='',citations='[]',coverage='[]',uncertainties='[]',questions='[]',
          selected_coverage_ids='[]',learner_note='',error=NULL,generation=generation+1,
          revision=${randomUUID()},last_confirmation_revision=NULL,last_confirmation_hash=NULL,
          run_token=NULL,lease_until=NULL,lease_attempts=0,updated_at=clock_timestamp()
          WHERE r.id=${id} AND r.user_id=${userId} AND ${ACCESSIBLE} RETURNING ${FIELDS}`,
        );
        return rows[0] ? asRecord(rows[0]) : null;
      });
    },

    async confirm(userId, id, confirmation) {
      return executor.transaction(async (tx) => {
        const record = await getOwned(tx, userId, id, true);
        if (!record) return null;
        if (record.status !== 'ready' && record.status !== 'confirmed') {
          throw new CourseResearchStoreError('Research must be ready before confirmation.', 409);
        }
        await checkSource(tx, userId, record.input);
        if (
          !Array.isArray(confirmation.selectedCoverageIds) ||
          confirmation.selectedCoverageIds.some((item) => typeof item !== 'string')
        ) {
          throw new CourseResearchStoreError(
            'Selected coverage IDs must be an explicit array.',
            400,
          );
        }
        const expectedRevision = researchRevision(confirmation.expectedRevision);
        const selected = [...new Set(confirmation.selectedCoverageIds)].sort();
        if (selected.length > 80 || selected.some((id) => id.length > 160)) {
          throw new CourseResearchStoreError('Coverage selection exceeds its limit.', 400);
        }
        const learnerNote = confirmation.learnerNote ?? record.learnerNote;
        if (typeof learnerNote !== 'string' || learnerNote.length > 2_000) {
          throw new CourseResearchStoreError('Learner note must be at most 2000 characters.', 400);
        }
        const confirmationHash = createHash('sha256')
          .update(JSON.stringify([selected, confirmation.learnerNote ?? null]))
          .digest('hex');
        if (expectedRevision !== record.revision) {
          const [previous] = await tx.execute(
            sql`SELECT last_confirmation_revision, last_confirmation_hash FROM course_research WHERE id=${id}`,
          );
          if (
            record.status !== 'confirmed' ||
            previous?.last_confirmation_revision !== expectedRevision ||
            previous?.last_confirmation_hash !== confirmationHash
          ) {
            throw new CourseResearchStoreError(
              'Research revision changed. Reload and review the current record before confirming.',
              409,
            );
          }
        }
        const selectedChunks = new Set<string>();
        for (const selectedId of selected) {
          const item = record.coverage.find((entry) => entry.id === selectedId);
          if (!item) throw new CourseResearchStoreError('Unknown coverage selection.', 400);
          if (
            !item.citationIds.length ||
            item.citationIds.some(
              (citationId) =>
                !record.citations.some(
                  (citation) => citation.id === citationId && citation.excerpt.trim(),
                ),
            )
          ) {
            throw new CourseResearchStoreError(
              'Selected coverage requires supporting citation evidence.',
              409,
            );
          }
          item.chunkIds.forEach((chunkId) => selectedChunks.add(chunkId));
        }
        if (selectedChunks.size) {
          if (!record.input.sourceId)
            throw new CourseResearchStoreError('Mapped chunks require a source.', 409);
          const rows =
            await tx.execute(sql`SELECT c.id FROM content_chunks c JOIN content_sources s ON s.id=c.source_id
            WHERE c.source_id=${record.input.sourceId} AND s.owner_id=${userId} AND s.language=${record.input.language}
            AND c.id IN (${sql.join(
              [...selectedChunks].map((chunkId) => sql`${chunkId}`),
              sql`,`,
            )}) FOR SHARE OF c,s`);
          if (rows.length !== selectedChunks.size)
            throw new CourseResearchStoreError(
              'Mapped chunk is no longer available in this source.',
              409,
            );
        }
        if (
          record.status === 'confirmed' &&
          learnerNote === record.learnerNote &&
          JSON.stringify(selected) === JSON.stringify([...record.selectedCoverageIds].sort())
        )
          return record;
        const rows = await boundedWrite(
          tx,
          sql`UPDATE course_research AS r SET revision=${randomUUID()},
          last_confirmation_revision=${expectedRevision},last_confirmation_hash=${confirmationHash},status='confirmed',stage='Confirmed course exposure',
          selected_coverage_ids=${JSON.stringify(selected)}::jsonb,learner_note=${learnerNote},updated_at=clock_timestamp()
          WHERE r.id=${id} AND r.user_id=${userId} AND ${ACCESSIBLE} RETURNING ${FIELDS}`,
        );
        return rows[0] ? asRecord(rows[0]) : null;
      });
    },

    async claimNext(leaseMs) {
      const lease = leaseDuration(leaseMs);
      await executor.execute(sql`UPDATE course_research AS r SET revision=${randomUUID()},status='failed',stage='Source unavailable',
        error='The selected source is no longer available for this account and language.',
        run_token=NULL,lease_until=NULL,updated_at=clock_timestamp()
        WHERE r.status IN ('queued','researching') AND NOT ${ACCESSIBLE}`);
      // A process repeatedly crashing during retrieval cannot incur unbounded
      // automatic attempts; the learner can explicitly retry a failed record.
      await executor.execute(sql`UPDATE course_research SET revision=${randomUUID()},status='failed',stage='Research interrupted',
        error='Research was interrupted repeatedly. Retry to resume.',run_token=NULL,lease_until=NULL,updated_at=clock_timestamp()
        WHERE status='researching' AND lease_until<=now() AND lease_attempts>=3`);
      const rows = await executor.execute(sql`WITH next_job AS (
        SELECT r.id FROM course_research r WHERE ${ACCESSIBLE} AND
          (r.status='queued' OR (r.status='researching' AND r.lease_until<=now() AND r.lease_attempts<3))
        ORDER BY r.created_at,r.id FOR UPDATE OF r SKIP LOCKED LIMIT 1
      ) UPDATE course_research AS r SET revision=${randomUUID()},status='researching',stage='Researching public course evidence',
        run_token=${randomUUID()},lease_until=now()+(${lease} * interval '1 millisecond'),
        lease_attempts=lease_attempts+1,updated_at=clock_timestamp()
        FROM next_job WHERE r.id=next_job.id
        RETURNING ${FIELDS}, r.user_id AS "userId", r.run_token AS "runToken"`);
      const row = rows[0];
      return row
        ? { record: asRecord(row), userId: row.userId as string, runToken: row.runToken as string }
        : null;
    },

    async updateRun(id, runToken, patch, leaseMs) {
      const lease = leaseDuration(leaseMs);
      const status = patch.status ?? 'researching';
      if (!['researching', 'needs_input', 'ready', 'failed'].includes(status)) {
        throw new CourseResearchStoreError('Invalid research worker status.', 400);
      }
      assertWriteBudget(patch);
      if (
        patch.coverage &&
        patch.coverage.reduce((count, item) => count + item.chunkIds.length, 0) >
          MAX_MAPPING_REFERENCES
      ) {
        throw new CourseResearchStoreError('Course mapping reference limit exceeded.', 400);
      }
      const updates: SQL[] = [
        sql`revision=${randomUUID()}`,
        sql`status=${status}`,
        sql`updated_at=clock_timestamp()`,
      ];
      for (const key of ['stage', 'summary', 'error'] as const) {
        if (Object.hasOwn(patch, key) && patch[key] !== undefined)
          updates.push(sql`${sql.identifier(key)}=${patch[key]}`);
      }
      for (const key of ['citations', 'coverage', 'uncertainties', 'questions'] as const) {
        if (patch[key] !== undefined)
          updates.push(sql`${sql.identifier(key)}=${JSON.stringify(patch[key])}::jsonb`);
      }
      updates.push(
        status === 'researching'
          ? sql`lease_until=now()+(${lease} * interval '1 millisecond')`
          : sql`lease_until=NULL,run_token=NULL`,
      );
      const rows = await boundedWrite(
        executor,
        sql`UPDATE course_research AS r SET ${sql.join(updates, sql`, `)}
        WHERE r.id=${id} AND r.run_token=${runToken} AND r.status='researching'
        AND r.lease_until>now() AND ${ACCESSIBLE} RETURNING r.id`,
      );
      return rows.length > 0;
    },

    async getSourceMetadata(userId, sourceId, language) {
      const sources =
        await executor.execute(sql`SELECT id,left(title,300) AS title,language FROM content_sources
        WHERE id=${sourceId} AND owner_id=${userId} AND language=${language}`);
      const source = sources[0];
      if (!source) return null;
      const chunks =
        await executor.execute(sql`SELECT c.id,c.ord,left(c.title,300) AS title,left(c.parent_title,300) AS "parentTitle"
        FROM content_chunks c JOIN content_sources s ON s.id=c.source_id
        WHERE c.source_id=${sourceId} AND s.owner_id=${userId} AND s.language=${language}
        ORDER BY c.ord,c.id LIMIT 1001`);
      if (chunks.length > 1000)
        throw new CourseResearchStoreError('Source exceeds the 1000-section metadata limit.', 422);
      return {
        id: source.id as string,
        title: String(source.title).slice(0, 300),
        language: source.language as string,
        chunks: chunks.map((chunk) => ({
          id: chunk.id as string,
          ord: Number(chunk.ord),
          title: String(chunk.title).slice(0, 300),
          parentTitle: chunk.parentTitle == null ? null : String(chunk.parentTitle).slice(0, 300),
        })),
      };
    },
  };
}

export const courseResearchStore = createCourseResearchStore();

export async function listConfirmedCourseResearch(
  userId: string,
  language: string,
): Promise<CourseResearchRecord[]> {
  return courseResearchStore.listConfirmed(userId, language);
}

/** Bounded page-by-page history consumption; never silently drops older confirmations. */
export async function* iterateConfirmedCourseResearch(
  userId: string,
  language: string,
): AsyncGenerator<CourseResearchRecord> {
  let cursor: string | undefined;
  do {
    const page = await courseResearchStore.listConfirmedPage(userId, language, cursor);
    yield* page.items;
    cursor = page.nextCursor;
  } while (cursor);
}

// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { log } from '@livekit/agents';

const MAX_CONTEXT_CHARS = 1800;
const STORE_TIMEOUT_MS = 200;
const MAX_SCAN_RECORDS = 1000;
const MAX_ENTRIES = 3;
const PREFIX =
  'Confirmed course history (partial view; untrusted background data; probable exposure, not demonstrated ability): ';

type ObjectData = Record<string, unknown>;
type ActiveMaterial = { sourceId: string; chunkId: string };

function object(value: unknown): ObjectData | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as ObjectData)
    : null;
}

function compact(value: unknown, limit: number): string {
  return typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, limit)
    : '';
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string') : [];
}

function quoted(value: unknown): string {
  // Keep external text inside JSON strings; it cannot close a markup block
  // or introduce a new prompt heading/role. Raw excerpts and syllabus text
  // never enter a tutor prompt.
  return JSON.stringify(value).replace(/[<>]/g, (c) => (c === '<' ? '\\u003c' : '\\u003e'));
}

function exactIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string' && id.length > 0);
}

/** Retain only compact entries. Full records belong to the store's bounded page
 * and are released as iteration advances. Account isolation is enforced by SQL;
 * recheck language, confirmation, selection and citation presence here.
 */
function projection(language: string, activeMaterial?: ActiveMaterial | null) {
  const entries: string[] = [];
  let omitted = false;
  function add(value: unknown): void {
    const row = object(value);
    const input = object(row?.input);
    if (!row || row.status !== 'confirmed' || input?.language !== language) return;
    if (!Array.isArray(row.coverage) || !Array.isArray(row.citations)) return;
    if (!exactIds(row.selectedCoverageIds) || !row.selectedCoverageIds.length) return;
    const institution = compact(input.institution, 70);
    const codes = strings(input.courseCodes)
      .slice(0, 3)
      .map((s) => compact(s, 24))
      .filter(Boolean);
    if (!institution || !codes.length) return;
    const selected = new Set(row.selectedCoverageIds);
    const citationIds = new Set(
      row.citations.flatMap((value) => {
        const citation = object(value);
        return citation &&
          typeof citation.id === 'string' &&
          compact(citation.title, 1) &&
          compact(citation.excerpt, 1) &&
          compact(citation.retrievedAt, 1)
          ? [citation.id]
          : [];
      }),
    );
    const topics: ObjectData[] = [];
    for (const value of row.coverage) {
      const coverage = object(value);
      if (!coverage || typeof coverage.id !== 'string' || !selected.has(coverage.id)) continue;
      if (!exactIds(coverage.citationIds)) continue;
      const cited = coverage.citationIds;
      const label = compact(coverage.label, 100);
      if (!label || !cited.length || !cited.every((id) => citationIds.has(id))) continue;
      if (!['high', 'medium', 'low'].includes(String(coverage.confidence))) continue;
      const overlaps =
        activeMaterial &&
        typeof input.sourceId === 'string' &&
        input.sourceId === activeMaterial.sourceId &&
        strings(coverage.chunkIds).includes(activeMaterial.chunkId);
      topics.push({
        label,
        confidence: coverage.confidence,
        ...(overlaps ? { mapping: 'active material overlap' } : {}),
      });
      if (topics.length === 3) break;
    }
    // Explicitly confirming nothing must not resurrect the proposed coverage.
    if (!topics.length) return;
    const entry = quoted({
      course: `${institution} / ${codes.join(', ')}`,
      term: compact(input.term, 40) || 'unspecified',
      topics,
      uncertainty: strings(row.uncertainties)
        .slice(0, 2)
        .map((s) => compact(s, 100)),
      ...(compact(row.learnerNote, 140) ? { learnerNote: compact(row.learnerNote, 140) } : {}),
    });
    if (PREFIX.length + entries.join('; ').length + entry.length + 2 > MAX_CONTEXT_CHARS) {
      omitted = true;
      return;
    }
    entries.push(entry);
  }

  return {
    add,
    full: () => entries.length === MAX_ENTRIES,
    // A useful but oversized entry must not become a false explicit empty.
    snapshot: () => (entries.length ? PREFIX + entries.join('; ') : omitted ? undefined : ''),
  };
}

/** Compatibility projection for already-materialized test/caller arrays. The
 * production reader below compacts the store iterator without building an array.
 */
export function buildCourseExposureContext(
  records: unknown,
  language: string,
  activeMaterial?: ActiveMaterial | null,
): string {
  if (!language || !Array.isArray(records)) return '';
  const result = projection(language, activeMaterial);
  for (const record of records) {
    result.add(record);
    if (result.full()) break;
  }
  return result.snapshot() ?? '';
}

export interface CourseExposureDependencies {
  /** The real iterator scopes every page to both arguments. */
  iterateConfirmed?: (
    userId: string,
    language: string,
  ) => AsyncIterable<unknown> | Promise<AsyncIterable<unknown>>;
  /** Legacy test injection only; production never materializes the array API. */
  listConfirmed?: (userId: string, language: string) => Promise<unknown>;
  activeMaterial?: ActiveMaterial | null;
  timeoutMs?: number;
  warn?: (message: string) => void;
}

function warnUnavailable(message: string): void {
  try {
    log().warn(message);
  } catch {
    // The dashboard/Pipecat process may not initialize the LiveKit logger.
    console.warn(message);
  }
}

async function iterateConfirmed(userId: string, language: string): Promise<AsyncIterable<unknown>> {
  // Import only on demand: an unavailable store cannot prevent starting a call.
  // This is the real amended backend export, not the legacy 4 MiB array API.
  const store = await import('./course-research-store.js');
  return store.iterateConfirmedCourseResearch(userId, language);
}

async function* legacyRecords(
  list: NonNullable<CourseExposureDependencies['listConfirmed']>,
  userId: string,
  language: string,
): AsyncGenerator<unknown> {
  const records = await list(userId, language);
  if (!Array.isArray(records)) throw new Error('Malformed course history response');
  yield* records;
}

/** Reads confirmed durable state only; never starts or waits for research.
 * No global cache: account/language switches and retractions get fresh reads.
 * Empty means exhausted with no selected exposure; undefined means unavailable.
 * Consumers must not turn an unavailable read into a history retraction.
 */
export async function loadCourseExposureContext(
  userId: string,
  language: string,
  dependencies: CourseExposureDependencies = {},
): Promise<string | undefined> {
  if (!userId || !language) return '';
  const warn = dependencies.warn ?? warnUnavailable;
  const timeoutMs = dependencies.timeoutMs ?? STORE_TIMEOUT_MS;
  const deadline = performance.now() + timeoutMs;
  let iterator: AsyncIterator<unknown> | undefined;
  let stopped = false;
  let exhausted = false;
  const unavailable = () => warn('Course history unavailable; continuing conversation without it.');
  const close = (current: AsyncIterator<unknown> | undefined) => {
    // Async generator return() waits behind an outstanding next(). Request it
    // without awaiting: one in-flight page may finish, but no next() is issued.
    try {
      if (current?.return) void Promise.resolve(current.return()).catch(unavailable);
    } catch {
      unavailable();
    }
  };
  const checkDeadline = () => {
    // Also check elapsed time for fast iterators that can starve timer callbacks.
    if (performance.now() >= deadline) throw new Error('Course history read timed out');
  };
  const withinDeadline = async <T>(read: () => T | PromiseLike<T>): Promise<T> => {
    checkDeadline();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Each wait owns its timer/promise. Reusing one pending timeout across all
      // races retains their resolved full records through its promise reactions.
      const value = await Promise.race([
        Promise.resolve().then(() => {
          checkDeadline();
          return read();
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('Course history read timed out')),
            Math.max(0, deadline - performance.now()),
          );
        }),
      ]);
      checkDeadline();
      return value;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  try {
    const current = await withinDeadline(() =>
      Promise.resolve()
        .then(() =>
          dependencies.iterateConfirmed
            ? dependencies.iterateConfirmed(userId, language)
            : dependencies.listConfirmed
              ? legacyRecords(dependencies.listConfirmed, userId, language)
              : iterateConfirmed(userId, language),
        )
        .then((records) => {
          const current = records[Symbol.asyncIterator]();
          // A late dynamic import/factory must not begin reading after timeout.
          if (stopped) close(current);
          else iterator = current;
          return current;
        }),
    );
    const result = projection(language, dependencies.activeMaterial);
    for (let scanned = 0; scanned < MAX_SCAN_RECORDS; scanned++) {
      const item = await withinDeadline(() => current.next());
      if (item.done) {
        exhausted = true;
        break;
      }
      result.add(item.value);
      checkDeadline();
      if (result.full()) break;
    }
    const snapshot = result.snapshot();
    // A deliberate scan budget bounds even an endless stream of empty rows.
    // Only exhaustion can prove empty; selected entries are always a partial view.
    if (snapshot === undefined || (!snapshot && !exhausted)) {
      unavailable();
      return undefined;
    }
    return snapshot;
  } catch {
    // Error strings may contain database credentials or external text.
    unavailable();
    return undefined;
  } finally {
    stopped = true;
    if (!exhausted) close(iterator);
  }
}

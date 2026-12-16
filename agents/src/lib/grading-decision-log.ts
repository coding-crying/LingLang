// SPDX-License-Identifier: Apache-2.0
/**
 * Complete per-word grading decision log.
 *
 * Every lexeme the processor returns gets one row: the processor's own label and claims, the exact context the
 * decision saw (learner text, tutor text, prior turns, ASR verdict), the code qualifier's verdict, every gate the word
 * passed or stopped at, the FSRS outcome if one was written, and (shadow only) the decision-model verdict.
 * Off unless LINGLANG_GRADING_DECISION_LOG=1. Logging never throws and never delays grading: it runs after the
 * grading result is already decided and its failures are swallowed with a rate-limited warning.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import type { LegacyEvidenceQualification } from './legacy-evidence-qualification.js';
import {
  criteriaShadowConfig,
  scoreCriteria,
  type CriteriaConfig,
  type CriteriaVerdict,
} from './decision-criteria.js';

export interface GradingTrail {
  /** Ordered gate notes per lexeme index. */
  stages: Record<number, string[]>;
  qualification: Record<number, LegacyEvidenceQualification>;
  targetIso?: string;
  nativeIso?: string;
}
export const newGradingTrail = (): GradingTrail => ({ stages: {}, qualification: {} });
export const noteStage = (trail: GradingTrail | undefined, index: number, stage: string): void => {
  if (!trail) return;
  (trail.stages[index] ??= []).push(stage);
};

export interface GradingLogContext {
  sessionId?: string;
  turnSeq?: number;
}

export interface GradingDecisionRow {
  id: string;
  userId: string;
  sessionId: string | null;
  turnSeq: number | null;
  lexemeIndex: number;
  targetIso: string | null;
  nativeIso: string | null;
  provenance: string | null;
  modality: string | null;
  transcriptVerification: string | null;
  item: Record<string, unknown>;
  learnerText: string | null;
  tutorRecentText: string | null;
  priorLearnerTexts: string[] | null;
  qAction: string | null;
  qReason: string | null;
  qRecycled: boolean | null;
  qGradeAs: string | null;
  qStructuredError: boolean | null;
  stages: string[];
  tracking: string | null;
  graded: boolean;
  grade: number | null;
  fsrs: Record<string, unknown> | null;
  build: string;
  flags: Record<string, string>;
}

export function gradingDecisionLogEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.LINGLANG_GRADING_DECISION_LOG === '1';
}

const FLAG_KEYS = [
  'LINGLANG_BRIDGE', 'LINGLANG_GEMINI_TRANSCRIPTION_SOURCE', 'LINGLANG_EVIDENCE_MODE', 'LINGLANG_ONBOARDING_NATIVE_STT',
  'LINGLANG_INDEPENDENT_STT_TIMEOUT_MS', 'LINGLANG_DECISION_SHADOW', 'LINGLANG_DECISION_CRITERIA_SHADOW', 'SERVICE_MODE',
] as const;
export function flagSnapshot(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of FLAG_KEYS) if (env[key]) out[key] = String(env[key]);
  return out;
}

let cachedBuild: string | undefined;
export function buildId(env: Record<string, string | undefined> = process.env): string {
  if (env.LINGLANG_BUILD_ID) return env.LINGLANG_BUILD_ID;
  if (cachedBuild) return cachedBuild;
  try {
    const raw = readFileSync(new URL('../../SOURCE', import.meta.url), 'utf8');
    cachedBuild = raw.split('\n').filter(Boolean).slice(0, 2).join(' ').slice(0, 120) || 'unknown';
  } catch {
    cachedBuild = 'dev';
  }
  return cachedBuild;
}

export interface BuildRowsInput {
  userId: string;
  lexemes: Array<Record<string, any>>;
  tutorRecentText?: string;
  provenance?: string;
  evidenceContext?: {
    learnerText?: string;
    modality?: string;
    tutorRecentText?: string;
    priorLearnerTexts?: string[];
    transcriptVerification?: string;
  };
  trail: GradingTrail;
  tracking: string[];
  updates: Array<{ lexemeIndex: number; grade: number; oldState: number; newState: number; isNew: boolean; before?: unknown; after?: unknown }>;
  context?: GradingLogContext;
  build?: string;
  flags?: Record<string, string>;
  newId?: () => string;
}

/** Pure: one row per lexeme. */
export function buildGradingDecisionRows(input: BuildRowsInput): GradingDecisionRow[] {
  const ctx = input.evidenceContext ?? {};
  const byIndex = new Map(input.updates.map((u) => [u.lexemeIndex, u]));
  const newId = input.newId ?? randomUUID;
  return input.lexemes.map((lexeme, index) => {
    const q = input.trail.qualification[index];
    const update = byIndex.get(index);
    return {
      id: newId(),
      userId: input.userId,
      sessionId: input.context?.sessionId ?? null,
      turnSeq: input.context?.turnSeq ?? null,
      lexemeIndex: index,
      targetIso: input.trail.targetIso ?? null,
      nativeIso: input.trail.nativeIso ?? null,
      provenance: input.provenance ?? null,
      modality: ctx.modality ?? null,
      transcriptVerification: ctx.transcriptVerification ?? null,
      item: { ...lexeme },
      learnerText: ctx.learnerText ?? null,
      tutorRecentText: ctx.tutorRecentText ?? input.tutorRecentText ?? null,
      priorLearnerTexts: ctx.priorLearnerTexts ?? null,
      qAction: q?.action ?? null,
      qReason: q?.reason ?? null,
      qRecycled: q ? q.recycled === true : null,
      qGradeAs: q?.gradeAs ?? null,
      qStructuredError: q ? q.structuredError : null,
      stages: input.trail.stages[index] ?? [],
      tracking: input.tracking[index] ?? null,
      graded: !!update,
      grade: update?.grade ?? null,
      fsrs: update
        ? { oldState: update.oldState, newState: update.newState, isNew: update.isNew, before: update.before ?? null, after: update.after ?? null }
        : null,
      build: input.build ?? buildId(),
      flags: input.flags ?? flagSnapshot(),
    };
  });
}

type Exec = (query: ReturnType<typeof sql>) => Promise<unknown>;

const COLUMNS = [
  'id', 'user_id', 'session_id', 'turn_seq', 'lexeme_index', 'target_iso', 'native_iso', 'provenance', 'modality',
  'transcript_verification', 'item', 'learner_text', 'tutor_recent_text', 'prior_learner_texts', 'q_action', 'q_reason',
  'q_recycled', 'q_grade_as', 'q_structured_error', 'stages', 'tracking', 'graded', 'grade', 'fsrs', 'build', 'flags',
] as const;

const json = (value: unknown) => (value === null || value === undefined ? null : JSON.stringify(value));

export async function insertGradingDecisions(rows: GradingDecisionRow[], execute: Exec): Promise<void> {
  if (!rows.length) return;
  const values = rows.map((r) => sql`(${r.id}::uuid, ${r.userId}, ${r.sessionId}, ${r.turnSeq}, ${r.lexemeIndex}, ${r.targetIso}, ${r.nativeIso},
    ${r.provenance}, ${r.modality}, ${r.transcriptVerification}, ${json(r.item)}::jsonb, ${r.learnerText}, ${r.tutorRecentText},
    ${json(r.priorLearnerTexts)}::jsonb, ${r.qAction}, ${r.qReason}, ${r.qRecycled}, ${r.qGradeAs}, ${r.qStructuredError},
    ${json(r.stages)}::jsonb, ${r.tracking}, ${r.graded}, ${r.grade}, ${json(r.fsrs)}::jsonb, ${r.build}, ${json(r.flags)}::jsonb)`);
  await execute(sql`INSERT INTO grading_decisions (${sql.raw(COLUMNS.join(', '))}) VALUES ${sql.join(values, sql`, `)}`);
}

export async function updateDecisionVerdict(id: string, verdict: CriteriaVerdict, execute: Exec): Promise<void> {
  await execute(sql`UPDATE grading_decisions SET dm = ${json(verdict)}::jsonb, dm_would_block = ${verdict.ok ? verdict.wouldBlock === true : null} WHERE id = ${id}::uuid`);
}

let lastWarnAt = 0;
function warnOnce(message: string, error: unknown): void {
  const now = Date.now();
  if (now - lastWarnAt < 60_000) return;
  lastWarnAt = now;
  console.warn(`[GradingLog] ${message}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 240));
}

const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English', fr: 'French', es: 'Spanish', pt: 'Portuguese', de: 'German', it: 'Italian', ru: 'Russian', zh: 'Mandarin',
  ja: 'Japanese', ko: 'Korean', ar: 'Arabic', nl: 'Dutch', pl: 'Polish', tr: 'Turkish', uk: 'Ukrainian', hi: 'Hindi',
};

async function mapPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]!);
  }));
}

export interface LogGradingInput extends BuildRowsInput {
  execute?: Exec;
  criteria?: CriteriaConfig | null;
  fetchImpl?: typeof fetch;
}

/**
 * Fire-and-forget entry point. Resolves when logging is finished; callers do not await it on the grading path.
 * Never throws.
 */
export async function logGradingDecisions(input: LogGradingInput): Promise<void> {
  try {
    if (!input.lexemes.length) return;
    const execute: Exec = input.execute ?? (await defaultExecute());
    const rows = buildGradingDecisionRows(input);
    await insertGradingDecisions(rows, execute);
    const criteria = input.criteria === undefined ? criteriaShadowConfig(process.env) : input.criteria;
    if (!criteria) return;
    // Score only words the qualifier could ground in the learner's text; the rest cannot be judged.
    const candidates = rows
      .filter((r) => r.learnerText?.trim() && (typeof r.item.form === 'string' || typeof r.item.lemma === 'string'))
      .filter((r) => !/^(Lexeme not grounded|No grounded learner text)/.test(r.qReason ?? ''))
      .slice(0, criteria.maxWords);
    await mapPool(candidates, 3, async (row) => {
      const verdict = await scoreCriteria(
        {
          form: String(row.item.form || row.item.lemma),
          lemma: String(row.item.lemma || row.item.form),
          languageName: LANGUAGE_NAMES[(row.targetIso ?? '').toLowerCase()] ?? row.targetIso ?? 'the target language',
          learnerText: row.learnerText!,
          tutorRecentText: row.tutorRecentText ?? undefined,
          priorLearnerTexts: row.priorLearnerTexts ?? undefined,
        },
        criteria,
        input.fetchImpl,
      );
      try {
        await updateDecisionVerdict(row.id, verdict, execute);
      } catch (error) {
        warnOnce('verdict update failed', error);
      }
    });
  } catch (error) {
    warnOnce('decision log failed', error);
  }
}

async function defaultExecute(): Promise<Exec> {
  const { db } = await import('../db/index.js');
  return (query) => db.execute(query);
}

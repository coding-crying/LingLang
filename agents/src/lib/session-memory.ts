/**
 * Lightweight cross-session memory for things a learner explicitly asks the
 * tutor to keep — currently a name for the tutor and how mistakes should be
 * corrected — plus an honest "prior session not summarized yet" fact.
 *
 * Incident 2026-11-13 (calls 542a3b6f → 550c4487): the learner named the
 * tutor "Misha" and asked to be stopped and corrected. The tutor said
 * "c'est noté", but the only durable write paths for such requests were the
 * background planner (NOTE lines → user_notes) and the processor
 * (persona_update trigger). Both were failing with HTTP 402, and user_notes
 * only ever reach the planner, never the conversation model. The next call
 * then denied having a name and claimed nothing is kept between sessions.
 *
 * Design:
 * - The conversation model (the only component that understands the
 *   learner in any language, and that was working) calls a tool when the
 *   learner explicitly asks. The write is immediate, not deferred to
 *   session close or to a background provider.
 * - Values are stored in the existing language-scoped user_persona row,
 *   which every prompt path already reads (connect-time system prompt and
 *   the realtime [COACH] style lane). No new table, no extra prompt block.
 * - A free-text value (the name) must appear in what the learner actually
 *   said; the model cannot save a name it invented.
 * - Session-only requests are honoured without writing anything.
 * - The tool result tells the model exactly what happened, including
 *   failures, so it never promises memory that was not saved.
 */
import { llm } from '@livekit/agents';
import { z } from 'zod';

export const CORRECTION_STYLES = ['immediate', 'end-of-turn', 'gentle', 'ignore'] as const;
export type CorrectionStyle = (typeof CORRECTION_STYLES)[number];

const TUTOR_NAME_PATTERN = /^[\p{L}\p{M}][\p{L}\p{M} '’.-]*$/u;
const MAX_TUTOR_NAME_LENGTH = 40;

/** Accent/case/punctuation-insensitive form used for grounding checks. */
export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Clean a model-supplied name; null when it is not a plausible short name. */
export function cleanTutorName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().replace(/^["'“”«»‹›]+|["'“”«»‹›.!?,;:]+$/gu, '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > MAX_TUTOR_NAME_LENGTH) return null;
  if (!TUTOR_NAME_PATTERN.test(name)) return null;
  if (name.split(' ').length > 4) return null;
  return name;
}

/**
 * Recent learner speech as the provider transcribed it, used only to ground
 * tool arguments (never logged or sent anywhere).
 *
 * Integration hardening 2026-11-15:
 * - A provider partial is provisional: each new partial replaces the previous
 *   one and a final replaces it, so a partial that was later corrected
 *   ("Misha" → "Mischa") cannot ground a save.
 * - Grounding only looks at the learner's latest two turns (finals within
 *   TURN_GAP_MS of each other are one turn: the realtime final and the
 *   canonical final of the same utterance) and the in-progress partial, so a
 *   name mentioned earlier in the call cannot be picked up later.
 */
export class LearnerSpeechWindow {
  private finals: Array<{ text: string; at: number }> = [];
  private partial: { text: string; at: number } | null = null;
  static readonly TURN_GAP_MS = 8_000;
  constructor(
    private readonly maxTurns = 2,
    private readonly maxAgeMs = 90_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** `final: false` marks a provisional provider partial. Default: final. */
  note(text: unknown, opts: { final?: boolean } = {}): void {
    if (typeof text !== 'string') return;
    const normalized = normalizeForMatch(text);
    const at = this.now();
    if (opts.final === false) {
      this.partial = normalized ? { text: normalized, at } : null;
      return;
    }
    this.partial = null;
    if (!normalized) return;
    this.finals.push({ text: normalized, at });
    if (this.finals.length > 16) this.finals.splice(0, this.finals.length - 16);
  }

  /** Texts belonging to the latest `maxTurns` learner turns plus the live partial. */
  private recentTexts(): string[] {
    const cutoff = this.now() - this.maxAgeMs;
    const texts: string[] = [];
    let turns = 0;
    let turnStart: number | null = null;
    for (let i = this.finals.length - 1; i >= 0; i--) {
      const entry = this.finals[i]!;
      if (entry.at < cutoff) break;
      if (turnStart === null || turnStart - entry.at > LearnerSpeechWindow.TURN_GAP_MS) {
        turns++;
        if (turns > this.maxTurns) break;
      }
      turnStart = entry.at;
      texts.push(entry.text);
    }
    if (this.partial && this.partial.at >= cutoff) texts.push(this.partial.text);
    return texts;
  }

  contains(value: string): boolean {
    const needle = normalizeForMatch(value);
    if (!needle) return false;
    return this.recentTexts().some((text) => ` ${text} `.includes(` ${needle} `));
  }

  /**
   * Provider input transcription can land slightly after the model has
   * already decided to call a tool. Wait briefly before declaring a value
   * unheard.
   */
  async waitFor(value: string, timeoutMs = 2500, pollMs = 100): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!this.contains(value)) {
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    return true;
  }
}

export const REMEMBER_KINDS = ['tutor_name', 'correction_style', 'forget_tutor_name', 'forget_correction_style'] as const;

export interface RememberPreferenceArgs {
  kind: (typeof REMEMBER_KINDS)[number];
  value: string;
  lasting: boolean;
}

export interface RememberPreferenceDeps {
  isDemoSession: boolean;
  /** Current target language code at call time (scope of the saved value). */
  language: () => string;
  languageName: () => string;
  speech: LearnerSpeechWindow;
  /** Persist into the language-scoped persona row (explicit layer). */
  save: (
    language: string,
    patch: { tutorName?: string | null; correctionStyle?: CorrectionStyle | null },
  ) => Promise<void>;
  /** Re-read preferences into the live prompt/coach lane after a save. */
  afterSave?: (language: string) => Promise<void>;
  /** True while the session that created the tool is still the live owner. */
  isCurrent?: () => boolean;
  trace: (event: string, detail?: string) => void;
  groundingTimeoutMs?: number;
}

export type RememberPreferenceResult = {
  ok: boolean;
  saved: boolean;
  note: string;
};

export async function executeRememberPreference(
  rawArgs: unknown,
  deps: RememberPreferenceDeps,
): Promise<RememberPreferenceResult> {
  const args = (rawArgs ?? {}) as Partial<RememberPreferenceArgs>;
  const kind = args.kind;
  const language = deps.language();
  const languageName = deps.languageName();

  let patch: { tutorName?: string | null; correctionStyle?: CorrectionStyle | null };
  const forget = kind === 'forget_tutor_name' || kind === 'forget_correction_style';
  if (forget) {
    // Removing a saved preference is the learner's control; no grounding needed.
    patch = kind === 'forget_tutor_name' ? { tutorName: null } : { correctionStyle: null };
  } else if (kind === 'tutor_name') {
    const name = cleanTutorName(args.value);
    if (!name) {
      deps.trace('memory.tool.rejected', 'tutor_name invalid');
      return { ok: false, saved: false, note: 'Not saved: that is not a usable name. Ask them what they want to call you.' };
    }
    // The model may not save a name it made up or misheard.
    const heard = await deps.speech.waitFor(name, deps.groundingTimeoutMs ?? 2500);
    if (!heard) {
      deps.trace('memory.tool.rejected', 'tutor_name not in recent learner speech');
      return {
        ok: false,
        saved: false,
        note: 'Not saved: that name was not in what they just said. Ask them to say the name again.',
      };
    }
    patch = { tutorName: name };
  } else if (kind === 'correction_style') {
    const style = String(args.value ?? '').trim().toLowerCase();
    if (!(CORRECTION_STYLES as readonly string[]).includes(style)) {
      deps.trace('memory.tool.rejected', `correction_style invalid`);
      return { ok: false, saved: false, note: 'Not saved: unknown correction style. Just follow what they asked.' };
    }
    patch = { correctionStyle: style as CorrectionStyle };
  } else {
    deps.trace('memory.tool.rejected', 'unknown kind');
    return { ok: false, saved: false, note: 'Not saved: only a name for you or a correction preference can be kept.' };
  }

  // The grounding wait above can span a language switch or the session
  // ending; never write into a different language than the request was in.
  if (deps.language() !== language) {
    deps.trace('memory.tool.rejected', 'language changed during request');
    return { ok: false, saved: false, note: 'Not saved: the conversation language changed. Ask again if they still want it.' };
  }

  if (deps.isDemoSession) {
    deps.trace('memory.tool.session_only', `${kind} demo`);
    if (forget) return { ok: true, saved: false, note: 'This demo saves nothing, so there is nothing to forget.' };
    return { ok: true, saved: false, note: 'This demo saves nothing. Use it for this conversation only, and do not say it will be remembered.' };
  }
  if (!forget && args.lasting !== true) {
    deps.trace('memory.tool.session_only', `${kind} transient`);
    return { ok: true, saved: false, note: 'Not saved: use it for this conversation only.' };
  }
  if (deps.isCurrent && !deps.isCurrent()) {
    deps.trace('memory.tool.rejected', 'session retired');
    return { ok: false, saved: false, note: 'Not saved.' };
  }

  try {
    await deps.save(language, patch);
  } catch (error) {
    deps.trace('memory.tool.save_failed', String(error).slice(0, 160));
    return {
      ok: false,
      saved: false,
      note: 'Saving failed. Use it for this conversation; if they ask, say it may not carry over to next time.',
    };
  }
  deps.trace(forget ? 'memory.tool.forgotten' : 'memory.tool.saved', `${kind} language=${language}`);
  if (deps.afterSave && (!deps.isCurrent || deps.isCurrent())) {
    // The value is durably saved; a failed live refresh must not be reported as a failed save.
    await deps.afterSave(language).catch((error) => deps.trace('memory.tool.refresh_failed', String(error).slice(0, 160)));
  }
  if (forget) {
    return { ok: true, saved: true, note: `Removed from their account for ${languageName}. Tell them in a few words that it is forgotten.` };
  }
  return {
    ok: true,
    saved: true,
    // Spoken disclosure: an unintended save is audible and can be undone.
    note: `Saved to their account for future ${languageName} sessions. Tell them in a few words that you will remember it next time, then carry on.`,
  };
}

export const REMEMBER_PREFERENCE_DESCRIPTION =
  'Save something the learner explicitly asks you to keep. Only two things can be saved: a name they explicitly give YOU to be called by (kind=tutor_name, value=the exact name they said) — never a name of another person, a name they reject, or one you suggested — or how they explicitly ask their mistakes to be corrected (kind=correction_style, value=immediate | end-of-turn | gentle | ignore). Never call it for your own guesses, topics, or anything they did not ask for. Set lasting=false when they limit it to now, today or this conversation; otherwise true. If they ask you to forget or stop using a saved name or correction preference, use kind=forget_tutor_name or forget_correction_style (value may be empty). Only claim it was saved when the result says saved=true.';

/**
 * One account-only system-prompt line, added only where the tool is actually
 * reachable (not demo, not Qwen realtime). Real Gemini 3.8 Live probe
 * 2026-11-15: with the tool description alone, the model agreed aloud to a
 * name and to immediate corrections but never called the tool.
 */
export const REMEMBER_PREFERENCE_RULE =
  'Memory: when the learner gives you a name to call you, or says how they want their mistakes corrected, call remember_preference in that same turn before you reply. Never say you will remember or keep something unless the tool result says saved=true.';

export function createRememberPreferenceTool(deps: RememberPreferenceDeps) {
  return llm.tool({
    name: 'remember_preference',
    description: REMEMBER_PREFERENCE_DESCRIPTION,
    parameters: z.object({
      kind: z.enum(REMEMBER_KINDS),
      value: z.string().describe('The name exactly as the learner said it, or one correction style value; empty for forget_*.'),
      lasting: z.boolean().describe('false if they limited it to now/today/this conversation; otherwise true.'),
    }),
    execute: async (args: RememberPreferenceArgs) => executeRememberPreference(args, deps),
  });
}

// ─── Prior-session state ─────────────────────────────────────────────────────

/** How long after a prior session's last archived turn its summary counts as "pending". */
export const PENDING_SUMMARY_WINDOW_MS = 15 * 60_000;

/**
 * session_summaries rows are written when the previous call closes. A learner
 * who reconnects quickly can start the next call first (observed: summary
 * written 21 s after the next call started), so the new call sees no prior
 * context at all. Detect that from the canonical transcript archive and
 * state it honestly instead of letting the model guess. Returns null when
 * there is nothing true and useful to say.
 */
export function buildPendingPriorSessionNote(input: {
  languageName: string;
  sessionStartedAt: Date;
  lastArchivedAt: Date | null;
  lastSummaryEndedAt: Date | null;
}): string | null {
  const { lastArchivedAt, lastSummaryEndedAt, sessionStartedAt } = input;
  if (!lastArchivedAt) return null;
  if (lastArchivedAt.getTime() >= sessionStartedAt.getTime()) return null;
  if (lastSummaryEndedAt && lastSummaryEndedAt.getTime() >= lastArchivedAt.getTime()) return null;
  const ageMs = sessionStartedAt.getTime() - lastArchivedAt.getTime();
  if (ageMs > PENDING_SUMMARY_WINDOW_MS) return null; // short/failed sessions: no claim either way
  const minutes = Math.max(1, Math.round(ageMs / 60_000));
  return `Their previous ${input.languageName} conversation ended about ${minutes} minute${minutes === 1 ? '' : 's'} ago; its notes were not ready when this call started, so you do not know what was said in it.`;
}

/**
 * The latest summary's hint as background, not an order.
 *
 * 2026-11-21 (frontier driver): this used to end in "Pick that up" /
 * "Start with a warmup of that before anything new" / "Continue from
 * there", and the opening cue added "resume the actual work". On a real pt
 * call the tutor opened on the previous session's English idiom and stayed
 * there. Prior context should inform the opening, not dictate it.
 */
export function formatPriorSessionHint(hint: string | null | undefined, endedAt: Date | null | undefined, now: Date): string | null {
  if (!hint?.trim()) return null;
  const gapHours = endedAt ? Math.round((now.getTime() - new Date(endedAt).getTime()) / 3_600_000) : null;
  const when = gapHours !== null && gapHours >= 24
    ? `Last session was ${Math.round(gapHours / 24)} day(s) ago`
    : gapHours !== null && gapHours >= 1
      ? `Last session was ${gapHours} hour(s) ago`
      : 'Last session just ended';
  return `${when}; its notes suggested next time: ${hint.trim()}`;
}

/** "Last session was 2 day(s) ago. In it they produced sumo with your help; could not recall laranja." */
export function formatLastCallRecap(recap: string | null | undefined, endedAt: Date | null | undefined, now: Date): string | null {
  if (!recap?.trim()) return null;
  const when = formatPriorSessionHint('x', endedAt, now)!.split(';')[0]!;
  return `${when}. In it they ${recap.trim()}`;
}

/** How far a reviewed call may end before the latest summary and still count as that same call. */
const SAME_CALL_SLACK_MS = 10 * 60_000;

/** The newest reviewed call's recap (learner record). Null when there is none, or the tables do not exist. */
export async function readLatestCallReview(userId: string, language: string): Promise<{ endedAt: Date; recap: string } | null> {
  try {
    const [{ sql }, { db }, { describeLastCall }] = await Promise.all([import('drizzle-orm'), import('../db/index.js'), import('./review/digest.js')]);
    const rows = Array.from(await db.execute(sql`
      SELECT r.digest, (SELECT max(t.occurred_at) FROM call_review_turns t WHERE t.review_id = r.id) AS ended_at
      FROM call_reviews r WHERE r.user_id = ${userId} AND r.language = ${language}
      ORDER BY ended_at DESC NULLS LAST LIMIT 1`) as any) as { digest: unknown; ended_at: Date | string | null }[];
    const row = rows[0];
    if (!row?.ended_at) return null;
    const digest = typeof row.digest === 'string' ? JSON.parse(row.digest) : row.digest;
    const recap = describeLastCall(digest);
    return recap ? { endedAt: new Date(row.ended_at), recap } : null;
  } catch {
    return null;
  }
}

/**
 * The opening turn's hidden cue (non-demo sessions). Prior-session context
 * is background the tutor may draw one light offer from; the learner can
 * take the conversation anywhere. The no-greeting-drill guard stays.
 */
export function buildOpeningCue(nativeLanguage: string, priorContext: string | null | undefined): string {
  const context = priorContext?.trim();
  const returning = context
    ? `This is a returning learner. Background from earlier, not a plan you must follow: ${context.replace(/[.\s]+$/, '')}.`
    : 'There is no useful prior-session hint.';
  // 2026-11-21 (live beta call): "ask what they want to talk about" opened
  // with "What would you like to chat about today?". Learners usually do not
  // know what to learn; the tutor leads with one small concrete direction
  // and the learner can always steer elsewhere.
  return `[system: the user has just connected. Say hello naturally in ${nativeLanguage}, but do not teach or test a basic greeting and do not ask the learner to repeat one. ${returning} Lead gently: offer one small, concrete thing to talk about that they can answer with words they already know (from that background if it fits); they can always steer elsewhere. Make that one simple move, then stop and listen. No target-language greeting drill, topic list, explanation, choices, or activity.]`;
}

export type StartupMemorySource = 'summary' | 'pending' | 'none' | 'failed';

/**
 * Prior-session context for the connect-time prompt. Realtime providers
 * freeze the system prompt at connect, so this must run before the first
 * instruction build. Bounded; any failure yields no claim rather than a
 * guess. When the latest session is still unsummarized, an older summary's
 * hint is stale and is not offered as "last session".
 */
export async function readStartupSessionMemory(input: {
  userId: string;
  language: string;
  languageName: string;
  sessionStartedAt: Date;
  timeoutMs?: number;
  readLatestSummary?: (userId: string, language: string) => Promise<{ endedAt: Date; nextSessionHint: string | null } | null>;
  readTimes?: (userId: string, language: string, before: Date) => Promise<PriorSessionTimes>;
  /** The after-call review of the latest call, when the learner record has one. */
  readLatestReview?: (userId: string, language: string) => Promise<{ endedAt: Date; recap: string } | null>;
  trace?: (event: string, detail?: string) => void;
}): Promise<{ context: string | null; source: StartupMemorySource }> {
  const readLatestSummary = input.readLatestSummary ?? (async (userId: string, language: string) => {
    const { ContextManager } = await import('./context.js');
    return (await ContextManager.getRecentSummaries(userId, language, 1))[0] ?? null;
  });
  const readTimes = input.readTimes ?? readPriorSessionTimes;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const readLatestReview = input.readLatestReview ?? readLatestCallReview;
    const [latest, times, review] = await Promise.race([
      Promise.all([
        readLatestSummary(input.userId, input.language),
        readTimes(input.userId, input.language, input.sessionStartedAt),
        readLatestReview(input.userId, input.language).catch(() => null),
      ]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('startup_memory_timeout')), input.timeoutMs ?? 2000);
      }),
    ]);
    const pending = buildPendingPriorSessionNote({
      languageName: input.languageName,
      sessionStartedAt: input.sessionStartedAt,
      lastArchivedAt: times.lastArchivedAt,
      lastSummaryEndedAt: times.lastSummaryEndedAt,
    });
    if (pending) {
      // An unsummarized latest call does not erase what was planned before it;
      // keep the older hint, but say plainly it predates the latest call.
      const older = latest?.nextSessionHint?.trim()
        ? ` From the conversation before that, you had planned to focus on: ${latest.nextSessionHint.trim()}.`
        : '';
      input.trace?.('memory.prior_session', older ? 'pending+older' : 'pending');
      return { context: pending + older, source: 'pending' };
    }
    // The reviewed record of the latest call beats its raw last note: it says what the learner
    // actually did, from a transcript both sources back. Only when it is that same latest call.
    if (review && (!latest?.endedAt || review.endedAt.getTime() >= new Date(latest.endedAt).getTime() - SAME_CALL_SLACK_MS)) {
      const recap = formatLastCallRecap(review.recap, review.endedAt, input.sessionStartedAt);
      if (recap) {
        input.trace?.('memory.prior_session', 'review');
        return { context: recap, source: 'summary' };
      }
    }
    const hint = formatPriorSessionHint(latest?.nextSessionHint, latest?.endedAt, input.sessionStartedAt);
    input.trace?.('memory.prior_session', hint ? 'summary' : 'none');
    return { context: hint, source: hint ? 'summary' : 'none' };
  } catch (error) {
    input.trace?.('memory.prior_session', `failed ${String(error).slice(0, 120)}`);
    return { context: null, source: 'failed' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface PriorSessionTimes {
  lastArchivedAt: Date | null;
  lastSummaryEndedAt: Date | null;
}

/**
 * Read-only timestamps from the canonical archive and the summary table. Only
 * learner turns count: a call where the learner never spoke is not a missing
 * conversation and must not displace an earlier summary.
 */
export async function readPriorSessionTimes(
  userId: string,
  language: string,
  before: Date,
): Promise<PriorSessionTimes> {
  const { db } = await import('../db/index.js');
  const { sql } = await import('drizzle-orm');
  const [archived, summarized] = await Promise.all([
    db.execute(sql`SELECT max(occurred_at) AS at FROM conversation_events
      WHERE user_id = ${userId} AND language = ${language} AND role = 'learner'
        AND occurred_at < ${before.toISOString()}::timestamptz`),
    db.execute(sql`SELECT max(ended_at) AS at FROM session_summaries
      WHERE user_id = ${userId} AND language_code = ${language}`),
  ]);
  const toDate = (rows: unknown): Date | null => {
    const value = (Array.from(rows as Iterable<{ at: unknown }>)[0] ?? {}).at;
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(String(value));
    return Number.isNaN(date.getTime()) ? null : date;
  };
  return { lastArchivedAt: toDate(archived), lastSummaryEndedAt: toDate(summarized) };
}

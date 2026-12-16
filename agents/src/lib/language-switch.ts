// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

/**
 * Who may change the language a live session teaches, and how.
 *
 * Incident 2026-11-12: a German beginner asked "What about Russian
 * language?" while comparing languages. The background processor read one
 * utterance, emitted language_change=ru, and the handler rewrote the
 * account to Russian and told the tutor the learner had asked to switch.
 *
 * Contract now:
 * - The conversation model, which hears the whole exchange, is the only
 *   authority for a switch: it calls set_target_language when the learner
 *   clearly asks (or confirms). That keeps the existing "explicit request
 *   switches and is saved to the account" behaviour.
 * - A processor language_change is only a candidate. It never writes the
 *   account; at most it reminds the tutor of the rule once per language.
 * - The one exception is an anonymous demo visitor's first choice
 *   (languageUndecided), where there is nothing to switch away from.
 * - The account write is compare-and-set against the value this session
 *   last saw, so a concurrent dashboard edit is never overwritten.
 */
import { llm } from '@livekit/agents';
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as z from 'zod';
import { LANGUAGES, resolveLanguageConfig } from '../config/languages.js';
import { LANGUAGE_CATALOG } from '../config/language-catalog.js';
import { users } from '../db/schema.js';

export type LanguageApplyResult =
  | { ok: true; savedToAccount: boolean; firstChoice?: boolean; accountLanguage?: string | null }
  | { ok: false; reason: 'same' | 'native' | 'unsupported' | 'failed' };

export interface LanguageTriggerContext {
  currentTarget: string;
  currentName: string;
  nativeLanguage: string | null | undefined;
  isDemoSession: boolean;
  /** Demo visitor who has not chosen a language yet. */
  languageUndecided: boolean;
  /**
   * Whether the conversation model can actually call set_target_language.
   * QwenRealtimeModel accepts tools but never forwards them to the provider.
   */
  toolAvailable?: boolean;
}

export type LanguageTriggerDecision =
  | { action: 'apply'; language: string }
  | { action: 'advise'; language: string }
  | { action: 'ignore'; reason: 'unsupported' | 'same' | 'native'; language?: string };

/** ISO code only; trigger values are model output, not learner text. */
export function normalizeLanguageCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toLowerCase();
  return code && resolveLanguageConfig(code) ? code : null;
}

const NAME_TO_CODE = (() => {
  const map = new Map<string, string>();
  for (const [code, entry] of Object.entries(LANGUAGE_CATALOG)) map.set(entry.name.toLowerCase(), code);
  for (const [code, cfg] of Object.entries(LANGUAGES)) map.set(cfg.name.toLowerCase(), code);
  return map;
})();

/**
 * A goal_change value that is exactly a language code or catalogue name
 * ("Russian"). Only used to keep such a value from becoming a topic nudge;
 * it is never an intent detector on learner speech.
 */
export function languageNamedByTopic(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (!text) return null;
  return normalizeLanguageCode(text) ?? NAME_TO_CODE.get(text) ?? null;
}

export function classifyLanguageTrigger(
  value: unknown,
  ctx: LanguageTriggerContext,
): LanguageTriggerDecision {
  const code = normalizeLanguageCode(value) ?? languageNamedByTopic(value);
  if (!code) return { action: 'ignore', reason: 'unsupported' };
  // Demo first choice: nothing to switch away from, keep the fast path.
  if (ctx.isDemoSession && ctx.languageUndecided) return { action: 'apply', language: code };
  if (code === ctx.currentTarget) return { action: 'ignore', reason: 'same', language: code };
  if (!ctx.isDemoSession && code === ctx.nativeLanguage) {
    return { action: 'ignore', reason: 'native', language: code };
  }
  return { action: 'advise', language: code };
}

/** One reminder per (current language → candidate); delayed repeats are dropped. */
export class LanguageCandidateLedger {
  #seen = new Set<string>();
  claim(currentTarget: string, candidate: string): boolean {
    const key = `${currentTarget}->${candidate}`;
    if (this.#seen.has(key)) return false;
    this.#seen.add(key);
    return true;
  }
}

export function buildLanguageCandidateNote(
  candidateCode: string,
  currentName: string,
  toolAvailable = true,
): string {
  const name = resolveLanguageConfig(candidateCode)?.name ?? candidateCode;
  const ifAsked = toolAvailable
    ? `Only if they clearly ask to learn ${name} instead, or say yes when you check, call set_target_language with "${candidateCode}".`
    : `If they clearly ask to learn ${name} instead, tell them they can change the language they are learning in the app; you cannot switch it from this conversation.`;
  // The processor sees the turn after the tutor has already answered, so the
  // note states what is actually set rather than only restating a rule.
  return `The learner mentioned ${name}. Keep teaching ${currentName}: a question or remark about ${name} is not a request to switch. This conversation is still set to ${currentName}; ${name} has not been set. ${ifAsked}`;
}

/**
 * Standing reminder placed in the instructions while a switch awaits the
 * learner's answer. A previous tool result alone is too weak for some models:
 * they hear "yes", announce the switch and never call the tool again.
 */
export function buildLanguageConfirmationNote(candidateCode: string, currentName: string): string {
  const name = resolveLanguageConfig(candidateCode)?.name ?? candidateCode;
  return `A switch from ${currentName} to ${name} is waiting for the learner's answer. Nothing has changed yet. When they next reply: if it is a clear yes, your very first action is to call confirm_language_switch, before you say anything, because only that call switches the language and telling them you switched changes nothing. If they decline or talk about something else, keep teaching ${currentName} and do not bring the switch up again.`;
}

export function buildLanguageSwitchedNote(opts: {
  newName: string;
  previousName: string;
  nativeName: string;
  firstChoice: boolean;
  /** False when a rival edit kept the saved account language. Default: saved. */
  savedToAccount?: boolean;
  /** Name of the language the account actually holds, when that is known. */
  accountName?: string | null;
}): string {
  const { newName, previousName, nativeName } = opts;
  if (opts.firstChoice) {
    // First answer of a demo, not a change of mind.
    return `They just told you they want to learn ${newName}. React with delight IN THEIR OWN LANGUAGE, then hand them exactly ONE short ${newName} phrase with its meaning in the same breath, and get them saying it. Assume they understand no ${newName} at all yet — a full sentence of it right now is noise to them, not a welcome. No more setup questions. A later question or remark about another language is not a request to switch.`;
  }
  // State only. The tutor already acknowledges the switch from the
  // set_target_language result; a "confirm" line here is re-read by the
  // planner as an unfulfilled instruction and spoken a second time.
  const scope = opts.savedToAccount === false
    ? `This is for this conversation only: their saved learning language in the app ${opts.accountName ? `is ${opts.accountName}` : 'was changed elsewhere'} and was not changed. `
    : '';
  return `You are now teaching ${newName} instead of ${previousName}; this replaces the language named in your earlier instructions. ${scope}Pitch ${newName} to their starting point for it; if they are new to ${newName}, stay mostly in ${nativeName} and offer one short phrase with its meaning at a time.`;
}

type Database = PostgresJsDatabase<Record<string, unknown>>;

/**
 * Save the new target only if the account still holds what this session
 * last saw (and it is not their native language). Returns false when the
 * learner changed it elsewhere meanwhile; that edit wins.
 */
export async function persistTargetLanguageIfUnchanged(
  database: Database,
  userId: string,
  expected: string | null,
  next: string,
  opts: { allowNative?: boolean } = {},
): Promise<boolean> {
  const rows = await database
    .update(users)
    .set({ targetLanguage: next })
    .where(
      and(
        eq(users.id, userId),
        expected === null ? isNull(users.targetLanguage) : eq(users.targetLanguage, expected),
        opts.allowNative ? undefined : ne(users.nativeLanguage, next),
      ),
    )
    .returning({ id: users.id });
  return rows.length > 0;
}

/** The account's stored target language, or undefined when it cannot be read. */
export async function readAccountTargetLanguage(
  database: Database,
  userId: string,
): Promise<string | null | undefined> {
  try {
    const rows = await database
      .select({ targetLanguage: users.targetLanguage })
      .from(users)
      .where(eq(users.id, userId));
    return rows.length ? (rows[0]!.targetLanguage ?? null) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Compare-and-set write plus, when it loses to a rival edit, a readback of
 * what the account really holds. The readback makes the outcome observable
 * (the tutor can say what the app still shows) and moves the session's
 * expected value forward, so one dashboard edit does not turn every later
 * explicit switch into a conflict. A rival edit to the very language being
 * set is a saved switch, not a conflict.
 */
export async function commitTargetLanguage(
  database: Database,
  userId: string,
  expected: string | null,
  next: string,
  opts: { allowNative?: boolean } = {},
): Promise<{ savedToAccount: boolean; accountLanguage: string | null | undefined }> {
  if (await persistTargetLanguageIfUnchanged(database, userId, expected, next, opts)) {
    return { savedToAccount: true, accountLanguage: next };
  }
  const actual = await readAccountTargetLanguage(database, userId);
  if (actual === next) return { savedToAccount: true, accountLanguage: next };
  return { savedToAccount: false, accountLanguage: actual };
}

/** A confirmation stays open for this many learner turns after it was asked. */
export const SWITCH_CONFIRMATION_TURNS = 3;

/**
 * Server-side confirmation for providers whose model has not proven it only
 * calls set_target_language on a clear request (Qwen realtime). It never reads
 * words: a switch is carried out only when the SAME language is requested
 * again after at least one further learner turn, so a single utterance that
 * merely mentions a language can never reach the account, whatever the model
 * decided. `turns` is a count of learner turns the provider committed.
 */
export class LanguageSwitchGate {
  #pending: { code: string; turn: number } | null = null;
  #busy = false;
  constructor(
    private readonly turns: () => number,
    private readonly firstChoice: () => boolean = () => false,
  ) {}

  /** 'apply' carries the switch out; 'ask' means the learner must confirm first. */
  decide(code: string): 'apply' | 'ask' | 'busy' {
    if (this.#busy) return 'busy';
    if (this.firstChoice()) {
      this.#busy = true;
      return 'apply';
    }
    const turn = this.turns();
    const pending = this.#pending;
    if (
      pending &&
      pending.code === code &&
      turn > pending.turn &&
      turn <= pending.turn + SWITCH_CONFIRMATION_TURNS
    ) {
      this.#pending = null;
      this.#busy = true;
      return 'apply';
    }
    // Same request repeated inside the turn that raised it keeps the original
    // turn: repeating a call is not a confirmation.
    if (!(pending && pending.code === code && turn <= pending.turn + SWITCH_CONFIRMATION_TURNS)) {
      this.#pending = { code, turn };
    }
    return 'ask';
  }

  finish(): void {
    this.#busy = false;
    this.#pending = null;
  }

  /**
   * The learner answered yes to the pending question. Valid only for a held
   * request, after at least one further learner turn, inside the window.
   */
  confirm():
    | { action: 'apply'; code: string }
    | { action: 'none' }
    | { action: 'wait' }
    | { action: 'busy' } {
    if (this.#busy) return { action: 'busy' };
    const pending = this.#pending;
    if (!pending) return { action: 'none' };
    const turn = this.turns();
    if (turn > pending.turn + SWITCH_CONFIRMATION_TURNS) {
      this.#pending = null;
      return { action: 'none' };
    }
    if (turn <= pending.turn) return { action: 'wait' };
    this.#pending = null;
    this.#busy = true;
    return { action: 'apply', code: pending.code };
  }

  get pendingLanguage(): string | null {
    return this.#pending?.code ?? null;
  }
}

export function setTargetLanguageDescription(
  isDemoSession: boolean,
  requireConfirmation = false,
): string {
  const when = isDemoSession
    ? 'Set the language you are teaching. Call this the instant the learner names what they want to learn, before you reply to them. Later, call it again only if they clearly ask to switch.'
    : "Switch the language you are teaching; this also changes the learning language saved in the learner's account. Call it only when the learner clearly asks to switch to learning a different language now, or says yes after you asked whether they want to switch.";
  const confirm = requireConfirmation
    ? ' The system holds the switch until the learner confirms: your first call only returns a confirmation request, so ask them (in the language they are speaking) and call confirm_language_switch only after they clearly say yes.'
    : '';
  return `${when}${confirm} A question, comparison or remark about another language is not a request: answer it and keep teaching the current language. Pass the ISO 639-1 code — most widely-spoken languages work (es, fr, pt, ru, ar, de, it, ja, ko, zh, hi, uk, pl, tr, vi, th, sv, el, he and more). If the tool comes back unsupported, tell the learner that one isn't available yet; never teach a language the tool rejected.`;
}

const FIRST_CHOICE_NOTE =
  'Language set. From now on, call this again only if they clearly ask to switch; a question or remark about another language is not a request.';

export interface SetTargetLanguageDeps {
  isDemoSession: boolean;
  /** When present, switches (except a demo's first choice) need a confirming turn. */
  gate?: LanguageSwitchGate;
  /** Called when a switch is being held for the learner's answer. */
  onAsk?: (code: string) => Promise<void>;
  /** Cheap no-write screen so a no-op never asks for confirmation. */
  screen?: (code: string) => 'same' | 'native' | null;
  apply: (code: string) => Promise<LanguageApplyResult>;
  trace: (label: string, detail: string) => void;
}

/** Tool result shown to the conversation model; exported for tests. */
export async function executeSetTargetLanguage(
  rawLanguage: unknown,
  deps: SetTargetLanguageDeps,
): Promise<Record<string, unknown>> {
  const code = String(rawLanguage ?? '').toLowerCase().trim();
  const cfg = resolveLanguageConfig(code);
  if (!cfg) {
    deps.trace('lang.tool', `${code} unsupported`);
    return {
      ok: false,
      unsupported: true,
      note: `${code} isn't available yet — ask them to pick another language.`,
    };
  }
  if (deps.screen) {
    const reason = deps.screen(code);
    if (reason) return applyResultNote({ ok: false, reason }, cfg.name, deps);
  }
  if (deps.gate) {
    const decision = deps.gate.decide(code);
    if (decision === 'busy') {
      deps.trace('lang.tool', `${code} busy`);
      return { ok: false, note: 'A language switch is already being carried out — wait for it.' };
    }
    if (decision === 'ask') {
      deps.trace('lang.tool', `${code} needs confirmation`);
      try {
        await deps.onAsk?.(code);
      } catch (error) {
        deps.trace('lang.tool', `${code} confirmation reminder failed: ${String(error).slice(0, 120)}`);
      }
      return {
        ok: false,
        needsConfirmation: true,
        switched: false,
        language: cfg.name,
        note: `NOT SWITCHED. Nothing has changed: you are still teaching the current language. Do not say or imply that you are switching. In the language they are speaking, ask them one short question: do they want to learn ${cfg.name} instead? Then wait for their answer. Only if they clearly say yes, call confirm_language_switch (saying that you switched changes nothing; only the call does); if they say no or move on, carry on with the current language.`,
      };
    }
  }
  let result: LanguageApplyResult;
  try {
    result = await deps.apply(code);
  } finally {
    deps.gate?.finish();
  }
  return applyResultNote(result, cfg.name, deps, code);
}

function applyResultNote(
  result: LanguageApplyResult,
  languageName: string,
  deps: SetTargetLanguageDeps,
  code = '',
): Record<string, unknown> {
  const cfg = { name: languageName };
  deps.trace('lang.tool', `${code} ${result.ok ? `ok saved=${result.savedToAccount}` : `rejected=${result.reason}`}`);
  if (result.ok) {
    if (result.firstChoice) {
      // Gemini keeps the choose-a-language instructions for the whole demo.
      return { ok: true, language: cfg.name, note: FIRST_CHOICE_NOTE };
    }
    if (result.savedToAccount || deps.isDemoSession) return { ok: true, language: cfg.name };
    const accountName = result.accountLanguage ? resolveLanguageConfig(result.accountLanguage)?.name : undefined;
    return {
      ok: true,
      language: cfg.name,
      savedToAccount: false,
      ...(accountName ? { accountLanguage: accountName } : {}),
      note:
        `Switched for this conversation only: their saved learning language in the app was changed elsewhere meanwhile${accountName ? ` and is now ${accountName}` : ''}, so it was left as they set it and was NOT changed to ${cfg.name}. ` +
        'Tell them so in one short line when you acknowledge the switch, so the app does not surprise them later.',
    };
  }
  switch (result.reason) {
    case 'same':
      return { ok: false, note: 'Already teaching that language — just carry on.' };
    case 'native':
      return {
        ok: false,
        note: 'That is the language they already speak, so it cannot be the one they learn. Keep teaching the current language; use more of their language in explanations if that is what they want.',
      };
    default:
      return { ok: false, note: "The switch didn't go through. Keep teaching the current language." };
  }
}

export function confirmLanguageSwitchDescription(): string {
  return "Call this right after the learner clearly says yes to your question whether they want to switch the language they are learning (your set_target_language call came back as awaiting their answer). It carries out that held switch. Do not call it for anything else, and do not call it before they have answered.";
}

/** Executes the held switch; exported for tests. */
export async function executeConfirmLanguageSwitch(
  deps: SetTargetLanguageDeps,
): Promise<Record<string, unknown>> {
  const gate = deps.gate;
  const decision = gate ? gate.confirm() : ({ action: 'none' } as const);
  if (decision.action === 'busy') {
    deps.trace('lang.confirm', 'busy');
    return { ok: false, note: 'A language switch is already being carried out — wait for it.' };
  }
  if (decision.action === 'wait') {
    deps.trace('lang.confirm', 'no learner answer yet');
    return {
      ok: false,
      note: 'The learner has not answered yet. Ask them whether they want to switch and wait for their reply; do not switch.',
    };
  }
  if (decision.action === 'none') {
    deps.trace('lang.confirm', 'nothing pending');
    return {
      ok: false,
      note: 'No language switch is waiting for confirmation. Keep teaching the current language.',
    };
  }
  const cfg = resolveLanguageConfig(decision.code);
  let result: LanguageApplyResult;
  try {
    result = await deps.apply(decision.code);
  } finally {
    gate?.finish();
  }
  return applyResultNote(result, cfg?.name ?? decision.code, deps, decision.code);
}

export function createConfirmLanguageSwitchTool(deps: SetTargetLanguageDeps) {
  return llm.tool({
    name: 'confirm_language_switch',
    description: confirmLanguageSwitchDescription(),
    parameters: z.object({}),
    execute: async () => executeConfirmLanguageSwitch(deps),
  });
}

export function createSetTargetLanguageTool(deps: SetTargetLanguageDeps) {
  return llm.tool({
    name: 'set_target_language',
    description: setTargetLanguageDescription(deps.isDemoSession, Boolean(deps.gate)),
    parameters: z.object({
      language: z
        .string()
        .describe('ISO 639-1 code of the language the learner wants to learn, e.g. "es", "ja", "de"'),
    }),
    execute: async (args: { language: string }) => executeSetTargetLanguage(args.language, deps),
  });
}

export interface LanguageTriggerDeps {
  apply: (code: string) => Promise<LanguageApplyResult>;
  advise: (note: string, code: string) => Promise<void>;
  ledger: LanguageCandidateLedger;
  log: (message: string) => void;
}

/**
 * Route a processor trigger. Returns 'not-language' for an ordinary
 * goal_change so the caller keeps its topic handling.
 */
export async function routeLanguageTrigger(
  trigger: { type: string; value?: unknown },
  ctx: LanguageTriggerContext,
  deps: LanguageTriggerDeps,
): Promise<'applied' | 'advised' | 'ignored' | 'not-language'> {
  if (trigger.type === 'goal_change') {
    const named = languageNamedByTopic(trigger.value);
    if (!named || named === ctx.currentTarget) return 'not-language';
  } else if (trigger.type !== 'language_change') {
    return 'not-language';
  }
  const decision = classifyLanguageTrigger(trigger.value, ctx);
  if (decision.action === 'ignore') {
    deps.log(`[Trigger] language candidate ignored (${decision.reason}${decision.language ? `: ${decision.language}` : ''})`);
    return 'ignored';
  }
  if (decision.action === 'apply') {
    const result = await deps.apply(decision.language);
    return result.ok ? 'applied' : 'ignored';
  }
  if (!deps.ledger.claim(ctx.currentTarget, decision.language)) {
    deps.log(`[Trigger] language candidate ${decision.language} already noted — skipping`);
    return 'ignored';
  }
  deps.log(`[Trigger] language candidate ${decision.language} — advisory only, no switch`);
  await deps.advise(
    buildLanguageCandidateNote(decision.language, ctx.currentName, ctx.toolAvailable ?? true),
    decision.language,
  );
  return 'advised';
}

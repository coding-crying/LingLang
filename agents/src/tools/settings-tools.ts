// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
//
// Tools that let the tutor manage the learner's settings and open parts of
// the app, with visual feedback in the chat (shared/chat-cards.ts).
//
// Explicit learner requests only. Every saved change is shown as a card with
// an Undo button, so an unintended change is visible and one tap to revert.
// Names and correction style stay with remember_preference (grounded on the
// learner's own words); these tools cover the rest of the persona.
import { llm } from '@livekit/agents';
import * as z from 'zod';
import {
  APP_VIEWS,
  APP_VIEW_LABELS,
  type AppView,
  type ChatCard,
  type SettingChange,
  type SettingKey,
} from '../shared/chat-cards.js';

export const ADJUSTABLE = ['tone', 'teachingMode', 'positivity', 'responseLength', 'voice'] as const;
type Adjustable = (typeof ADJUSTABLE)[number];
export type SettingsPatch = Partial<Record<Adjustable, string>>;

export const SETTING_VALUES = {
  tone: ['roast', 'warm', 'neutral', 'formal', 'drill-sergeant'],
  teachingMode: ['conversational', 'drill', 'roleplay', 'storytelling'],
  positivity: ['understated', 'balanced', 'encouraging'],
  responseLength: ['brief', 'balanced', 'detailed'],
} as const;

type Values = Partial<Record<SettingKey, string | null | undefined>>;

export interface SettingsToolDeps {
  isDemoSession: boolean;
  /** Realtime voice ids, or null when this session's speech stack has no selectable voice. */
  voices: readonly string[] | null;
  /** Short description per voice id, so the tutor can pick from "deeper" or "less chirpy". */
  voiceHints?: Record<string, string>;
  /** Change the voice on this call. Returns false when this session cannot; the voice is then heard next session. */
  switchVoice?(voice: string): boolean;
  language(): string;
  languageName(): string;
  /** Effective (merged) values the tutor is using now, session overlay included. */
  effective(language: string): Promise<Values>;
  /** The explicit layer of this language's own row (what Undo restores). */
  explicit(language: string): Promise<Values>;
  save(language: string, patch: SettingsPatch): Promise<void>;
  /** Apply for this conversation only (never written to the account). */
  overlay(patch: SettingsPatch): void;
  afterChange(language: string): Promise<void>;
  show(card: ChatCard): unknown;
  isCurrent?(): boolean;
  trace(event: string, detail?: string): void;
}

export function displayValue(key: SettingKey, value: string | null | undefined): string {
  if (!value) return 'default';
  return key === 'tone' && value === 'drill-sergeant' ? 'drill sergeant' : value;
}

export const UPDATE_SETTINGS_DESCRIPTION =
  'Change how you teach this learner when they EXPLICITLY ask for it: tone (roast | warm | neutral | formal | drill-sergeant), teachingMode (conversational | drill | roleplay | storytelling), positivity (understated | balanced | encouraging), responseLength (brief | balanced | detailed), and, when offered, voice. Only set fields they asked for; never change settings on your own guess. lasting=false when they limit it to now, today or this conversation, otherwise true. Corrections and the name they call you go through remember_preference instead. A card with an Undo button appears in their chat, so mention the change in a few words and carry on; do not read the card out.';

export async function executeUpdateSettings(
  args: SettingsPatch & { lasting: boolean },
  deps: SettingsToolDeps,
) {
  const language = deps.language();
  const languageName = deps.languageName();
  const requested: SettingsPatch = {};
  for (const key of ADJUSTABLE) {
    const value = args[key];
    if (value === undefined || value === null || value === '') continue;
    const allowed = key === 'voice' ? deps.voices ?? [] : (SETTING_VALUES[key] as readonly string[]);
    if (!allowed.includes(value)) {
      return { ok: false, changed: false, note: `Not changed: "${value}" is not a ${key} option.` };
    }
    requested[key] = value;
  }
  if (!Object.keys(requested).length) {
    return { ok: false, changed: false, note: 'Nothing to change: name the setting they asked for.' };
  }

  const current = await deps.effective(language);
  const changed = (Object.keys(requested) as Adjustable[]).filter((k) => current[k] !== requested[k]);
  if (!changed.length) {
    deps.trace('settings.tool.unchanged', Object.keys(requested).join(','));
    return { ok: true, changed: false, note: 'Already set that way. Say so briefly and carry on.' };
  }
  if (deps.isCurrent && !deps.isCurrent()) return { ok: false, changed: false, note: 'Not changed.' };

  // A voice is fixed when the call connects, so it is always saved and heard next session.
  const voice = changed.includes('voice') ? requested.voice : undefined;
  const now = changed.filter((k) => k !== 'voice');
  const sessionOnly = deps.isDemoSession || !args.lasting;
  if (deps.isDemoSession && voice) {
    return { ok: true, changed: false, note: 'This demo cannot change the voice. Say it is available with a free account.' };
  }

  const before = sessionOnly ? {} : await deps.explicit(language);
  const toChange = (keys: Adjustable[], restore: boolean): SettingChange[] =>
    keys.map((key) => ({
      key,
      from: displayValue(key, current[key]),
      to: displayValue(key, requested[key]),
      ...(restore ? { restore: before[key] ?? null } : {}),
    }));

  let voiceLive = false;
  try {
    if (now.length) {
      const patch = Object.fromEntries(now.map((k) => [k, requested[k]])) as SettingsPatch;
      if (sessionOnly) deps.overlay(patch);
      else await deps.save(language, patch);
      deps.show({ kind: 'settings_change', scope: sessionOnly ? 'session' : 'saved', languageCode: language, languageName, changes: toChange(now, !sessionOnly) });
    }
    if (voice) {
      await deps.save(language, { voice });
      voiceLive = deps.switchVoice?.(voice) === true;
      deps.show({ kind: 'settings_change', scope: voiceLive ? 'saved' : 'next_session', languageCode: language, languageName, changes: toChange(['voice'], true) });
    }
  } catch (error) {
    deps.trace('settings.tool.save_failed', String(error).slice(0, 160));
    return { ok: false, changed: false, note: 'Saving failed. Adapt for this conversation; do not say it was saved.' };
  }
  deps.trace(sessionOnly ? 'settings.tool.session' : 'settings.tool.saved', changed.join(','));
  await deps.afterChange(language).catch((error) => deps.trace('settings.tool.refresh_failed', String(error).slice(0, 160)));

  const parts = [
    now.length ? (sessionOnly ? 'Applied for this conversation only.' : `Saved for their ${languageName} sessions.`) : '',
    voice && voiceLive ? 'The voice is saved and changes on this call a moment after you finish this reply. Say only a few words now; you will be told when the new voice is on.' : '',
    voice && !voiceLive ? 'The new voice starts from their next session; this call keeps the current one.' : '',
  ].filter(Boolean);
  return { ok: true, changed: true, note: `${parts.join(' ')} Confirm in a few words and carry on in the new style.` };
}

export async function executeShowSettings(deps: SettingsToolDeps) {
  const language = deps.language();
  const values = await deps.effective(language);
  const keys: SettingKey[] = ['tone', 'correctionStyle', 'teachingMode', 'positivity', 'responseLength', 'tutorName'];
  if (deps.voices) keys.push('voice');
  deps.show({
    kind: 'settings_overview',
    languageName: deps.languageName(),
    rows: [
      { key: 'language', value: deps.languageName() },
      ...keys.map((key) => ({ key, value: displayValue(key, values[key]) })),
    ],
  });
  deps.trace('settings.tool.shown');
  return { ok: true, note: 'Their settings are on screen. Summarise in one sentence at most, and offer to change anything.' };
}

export function executeOpenView(view: AppView, deps: Pick<SettingsToolDeps, 'show' | 'trace' | 'isDemoSession'>) {
  if (deps.isDemoSession) return { ok: false, note: 'The demo has no app views. Answer in words.' };
  if (!(APP_VIEWS as readonly string[]).includes(view)) return { ok: false, note: 'Unknown view.' };
  deps.show({ kind: 'navigate', view });
  deps.trace('ui.tool.open_view', view);
  return { ok: true, note: `${APP_VIEW_LABELS[view]} is now open on their screen; the conversation continues. Mention it in a few words.` };
}

/** One account-only line, so realtime models actually call the tools (cf. REMEMBER_PREFERENCE_RULE). */
export const SETTINGS_TOOLS_RULE =
  'Requested tone, teaching mode, encouragement, reply length or voice: call update_tutor_settings before replying this turn; claim changes only on changed=true. Read settings: show_tutor_settings. Navigate to words, library, settings, voices, languages or course: open_app_view.';

export function createSettingsTools(deps: SettingsToolDeps) {
  // Always present so the schema has one shape; validated against deps.voices in execute.
  const voiceHelp = deps.voices?.length
    ? `Only when they ask for a different voice. Pick the closest to what they asked for; one of ${deps.voices.map((id) => (deps.voiceHints?.[id] ? `${id} (${deps.voiceHints[id]})` : id)).join(', ')}. ${deps.switchVoice ? 'Changes on this call a moment after your reply, and is kept.' : 'Applies from the next session.'}`
    : 'Not available in this session; leave empty.';
  return [
    llm.tool({
      name: 'update_tutor_settings',
      description: UPDATE_SETTINGS_DESCRIPTION,
      parameters: z.object({
        tone: z.enum(SETTING_VALUES.tone).optional(),
        teachingMode: z.enum(SETTING_VALUES.teachingMode).optional(),
        positivity: z.enum(SETTING_VALUES.positivity).optional(),
        responseLength: z.enum(SETTING_VALUES.responseLength).optional(),
        voice: z.string().optional().describe(voiceHelp),
        lasting: z.boolean().describe('false if they limited it to now/today/this conversation; otherwise true.'),
      }),
      execute: async (args: SettingsPatch & { lasting: boolean }) => executeUpdateSettings(args, deps),
    }),
    llm.tool({
      name: 'show_tutor_settings',
      description: 'Show the learner their current tutor settings as a card in the chat. Use when they ask what their settings are or how you are set up.',
      parameters: z.object({}),
      execute: async () => executeShowSettings(deps),
    }),
    llm.tool({
      name: 'open_app_view',
      description: `Open part of the app on the learner's screen while you keep talking, only when they ask to see it: ${APP_VIEWS.map((v) => `${v} (${APP_VIEW_LABELS[v]})`).join(', ')}.`,
      parameters: z.object({ view: z.enum(APP_VIEWS) }),
      execute: async ({ view }: { view: AppView }) => executeOpenView(view, deps),
    }),
  ];
}
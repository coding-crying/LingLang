// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
//
// Chat cards: the visual side of the tutor's tools (settings changes,
// settings overview, onboarding welcome, session recap, navigation, and the
// learner record: what the tutor knows about the learner across calls).
//
// The wire format is a small typed union, validated on both ends. The browser
// turns a validated card into OpenUI Lang with chatCardToOpenUI() and renders
// it with the shared component library (frontend/src/components/ChatCard.tsx).
// The model never writes OpenUI Lang itself: tools take typed arguments, the
// server builds the card, and every string is length-capped and escaped by
// JSON.stringify, so a card can only ever be one of these known shapes.

export const SETTING_KEYS = [
  'tone', 'correctionStyle', 'teachingMode', 'positivity', 'responseLength', 'voice', 'tutorName', 'language',
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

export const SETTING_LABELS: Record<SettingKey, string> = {
  tone: 'Tone',
  correctionStyle: 'Corrections',
  teachingMode: 'Teaching style',
  positivity: 'Encouragement',
  responseLength: 'Reply length',
  voice: 'Tutor voice',
  tutorName: 'Tutor name',
  language: 'Practising',
};

/** Views the tutor may open for the learner. Never the debug tab. */
export const APP_VIEWS = ['words', 'library', 'settings', 'voices', 'languages', 'course'] as const;
export type AppView = (typeof APP_VIEWS)[number];
export const APP_VIEW_LABELS: Record<AppView, string> = {
  words: 'Your words',
  library: 'Library',
  settings: 'Tutor settings',
  voices: 'Tutor voices',
  languages: 'Languages',
  course: 'Course',
};

export interface SettingChange {
  key: SettingKey;
  from: string;
  to: string;
  /**
   * How Undo restores the explicit layer for this key: the previous explicit
   * value, or null to drop the explicit value and inherit again. Absent when
   * the change cannot be undone from the card.
   */
  restore?: string | null;
}

export type ChatCard =
  | {
      kind: 'settings_change';
      /** saved: on the account now; session: this conversation only; next_session: saved, heard next call. */
      scope: 'saved' | 'session' | 'next_session';
      languageCode: string;
      languageName: string;
      changes: SettingChange[];
    }
  | { kind: 'settings_overview'; languageName: string; rows: { key: SettingKey; value: string }[] }
  | { kind: 'welcome'; title: string; intro: string; steps: string[]; say: string[]; sayLabel: string }
  | {
      kind: 'recap';
      languageName: string;
      words: { lemma: string; meaning: string; outcome: 'new' | 'reviewed' | 'practise' }[];
      phrase: { text: string; meaning: string } | null;
      next: string;
    }
  | { kind: 'navigate'; view: AppView }
  | {
      kind: 'learner_record';
      languageName: string;
      /** "A1 · beginner", "Just starting". */
      level: string;
      /** Where the level comes from, in a few words. */
      levelNote: string;
      /** Calls the after-call review has read; 0 means only the level is known. */
      calls: number;
      counts: { own: number; helped: number; total: number };
      /** Recurring grammar slips: plain-language label and "5 times in 3 calls". */
      patterns: { label: string; note: string }[];
      /** Words said only with help so far. */
      practise: string[];
    };

export interface ChatCardEvent {
  id: number;
  turnSeq: number;
  card: ChatCard;
}

const str = (v: unknown, max: number, allowEmpty = true): v is string =>
  typeof v === 'string' && v.length <= max && (allowEmpty || v.trim().length > 0);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): v is T =>
  typeof v === 'string' && (list as readonly string[]).includes(v);
const LANG = /^(all|[a-z]{2,3})$/;

/** Strict validation; anything unexpected is dropped, never partially rendered. */
export function parseChatCard(raw: unknown): ChatCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  switch (v.kind) {
    case 'settings_change': {
      if (!oneOf(v.scope, ['saved', 'session', 'next_session'] as const)) return null;
      if (!str(v.languageCode, 8) || !LANG.test(v.languageCode) || !str(v.languageName, 60, false)) return null;
      if (!Array.isArray(v.changes) || v.changes.length < 1 || v.changes.length > 6) return null;
      const changes: SettingChange[] = [];
      for (const c of v.changes as Record<string, unknown>[]) {
        if (!c || !oneOf(c.key, SETTING_KEYS) || !str(c.from, 80) || !str(c.to, 80, false)) return null;
        if ('restore' in c && c.restore !== null && !str(c.restore, 80)) return null;
        changes.push({ key: c.key, from: c.from, to: c.to, ...('restore' in c ? { restore: c.restore as string | null } : {}) });
      }
      return { kind: 'settings_change', scope: v.scope, languageCode: v.languageCode, languageName: v.languageName, changes };
    }
    case 'settings_overview': {
      if (!str(v.languageName, 60, false) || !Array.isArray(v.rows) || v.rows.length > 10) return null;
      const rows: { key: SettingKey; value: string }[] = [];
      for (const r of v.rows as Record<string, unknown>[]) {
        if (!r || !oneOf(r.key, SETTING_KEYS) || !str(r.value, 80, false)) return null;
        rows.push({ key: r.key, value: r.value });
      }
      return { kind: 'settings_overview', languageName: v.languageName, rows };
    }
    case 'welcome': {
      if (!str(v.title, 80, false) || !str(v.intro, 240, false) || !str(v.sayLabel, 40, false)) return null;
      const list = (x: unknown, n: number, max: number) =>
        Array.isArray(x) && x.length <= n && x.every((s) => str(s, max, false)) ? (x as string[]) : null;
      const steps = list(v.steps, 4, 120);
      const say = list(v.say, 6, 60);
      if (!steps || !say) return null;
      return { kind: 'welcome', title: v.title, intro: v.intro, steps, say, sayLabel: v.sayLabel };
    }
    case 'recap': {
      if (!str(v.languageName, 60, false) || !str(v.next, 200) || !Array.isArray(v.words) || v.words.length > 8) return null;
      const words: { lemma: string; meaning: string; outcome: 'new' | 'reviewed' | 'practise' }[] = [];
      for (const w of v.words as Record<string, unknown>[]) {
        if (!w || !str(w.lemma, 60, false) || !str(w.meaning, 80) || !oneOf(w.outcome, ['new', 'reviewed', 'practise'] as const)) return null;
        words.push({ lemma: w.lemma, meaning: w.meaning, outcome: w.outcome });
      }
      let phrase: { text: string; meaning: string } | null = null;
      if (v.phrase !== null && v.phrase !== undefined) {
        const p = v.phrase as Record<string, unknown>;
        if (!p || !str(p.text, 160, false) || !str(p.meaning, 160)) return null;
        phrase = { text: p.text, meaning: p.meaning };
      }
      if (!words.length && !phrase) return null;
      return { kind: 'recap', languageName: v.languageName, words, phrase, next: v.next };
    }
    case 'navigate':
      return oneOf(v.view, APP_VIEWS) ? { kind: 'navigate', view: v.view } : null;
    case 'learner_record': {
      if (!str(v.languageName, 60, false) || !str(v.level, 40, false) || !str(v.levelNote, 120)) return null;
      const count = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= 100_000;
      if (!count(v.calls)) return null;
      const c = v.counts as Record<string, unknown> | null;
      if (!c || !count(c.own) || !count(c.helped) || !count(c.total)) return null;
      if (!Array.isArray(v.patterns) || v.patterns.length > 3) return null;
      const patterns: { label: string; note: string }[] = [];
      for (const p of v.patterns as Record<string, unknown>[]) {
        if (!p || !str(p.label, 80, false) || !str(p.note, 80)) return null;
        patterns.push({ label: p.label, note: p.note });
      }
      if (!Array.isArray(v.practise) || v.practise.length > 6 || !v.practise.every((w) => str(w, 60, false))) return null;
      return {
        kind: 'learner_record', languageName: v.languageName, level: v.level, levelNote: v.levelNote, calls: v.calls as number,
        counts: { own: c.own as number, helped: c.helped as number, total: c.total as number }, patterns, practise: v.practise as string[],
      };
    }
    default:
      return null;
  }
}

export function parseChatCardEvent(raw: unknown): ChatCardEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(v.id) || (v.id as number) < 1 || !Number.isSafeInteger(v.turnSeq)) return null;
  const card = parseChatCard(v.card);
  return card ? { id: v.id as number, turnSeq: v.turnSeq as number, card } : null;
}

const q = (s: string) => JSON.stringify(s);

const SCOPE_NOTES = {
  saved: (lang: string) => `Saved for your ${lang} sessions`,
  session: () => 'Just for this conversation',
  next_session: (lang: string) => `Saved; you will hear it from your next ${lang} session`,
} as const;

/**
 * OpenUI Lang for one card. Positional arguments must match the component
 * signatures in frontend/src/components/ChatCard.tsx (CHAT_CARD_COMPONENTS).
 */
export function chatCardToOpenUI(card: ChatCard): string {
  switch (card.kind) {
    case 'settings_change': {
      const undoable = card.scope !== 'session' && card.changes.every((c) => 'restore' in c);
      const changes = card.changes.map((c) => `Change(${q(SETTING_LABELS[c.key])}, ${q(c.from)}, ${q(c.to)})`);
      return `root = SettingsChange(${q(SCOPE_NOTES[card.scope](card.languageName))}, [${changes.join(', ')}], ${undoable})`;
    }
    case 'settings_overview': {
      const rows = card.rows.map((r) => `Setting(${q(SETTING_LABELS[r.key])}, ${q(r.value)})`);
      return `root = SettingsOverview(${q(`Your ${card.languageName} tutor`)}, [${rows.join(', ')}])`;
    }
    case 'welcome':
      return `root = Welcome(${q(card.title)}, ${q(card.intro)}, [${card.steps.map(q).join(', ')}], [${card.say.map(q).join(', ')}], ${q(card.sayLabel)})`;
    case 'recap': {
      const words = card.words.map((w) => `RecapWord(${q(w.lemma)}, ${q(w.meaning)}, ${q(w.outcome)})`);
      return `root = Recap(${q(`Today in ${card.languageName}`)}, [${words.join(', ')}], ${q(card.phrase?.text ?? '')}, ${q(card.phrase?.meaning ?? '')}, ${q(card.next)})`;
    }
    case 'navigate':
      return `root = Navigate(${q(APP_VIEW_LABELS[card.view])}, ${q(card.view)})`;
    case 'learner_record': {
      const stats = card.calls
        ? [
            `Stat(${q('Said on your own')}, ${q(String(card.counts.own))}, ${q('in two or more calls')})`,
            `Stat(${q('Only with help so far')}, ${q(String(card.counts.helped))}, ${q('words I gave you first')})`,
          ]
        : [];
      const patterns = card.patterns.map((p) => `Trouble(${q(p.label)}, ${q(p.note)})`);
      const footnote = card.calls
        ? `From ${card.calls} ${card.calls === 1 ? 'call' : 'calls'} I have reviewed. It updates a few minutes after each call.`
        : 'I review each call a few minutes after it ends; this fills in after your first one.';
      return `root = LearnerRecord(${q(`You in ${card.languageName}`)}, ${q(card.level)}, ${q(card.levelNote)}, [${stats.join(', ')}], [${patterns.join(', ')}], [${card.practise.map(q).join(', ')}], ${q(footnote)})`;
    }
  }
}

/** Per-session emitter: monotonically numbered, closed with the session. */
export class ChatCards {
  private id = 0;
  private closed = false;
  constructor(private turn: () => number, private emit: (event: ChatCardEvent) => void) {}
  show(card: ChatCard): ChatCardEvent | null {
    if (this.closed) return null;
    const valid = parseChatCard(card);
    if (!valid) return null;
    const event = { id: ++this.id, turnSeq: this.turn(), card: valid };
    this.emit(event);
    return event;
  }
  close() { this.closed = true; }
}

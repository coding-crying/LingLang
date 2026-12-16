// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
//
// End-of-session recap: what the learner practised, shown as a chat card when
// they wrap up or the call ends, plus the same "next time" hint the next
// session's greeting resumes from. Built only from what the memory writer
// actually recorded this session (processor SRS updates and grounded usage
// errors), never from model claims.
import type { ChatCard } from '../shared/chat-cards.js';

type Outcome = 'new' | 'reviewed' | 'practise';
const RANK: Record<Outcome, number> = { practise: 3, new: 2, reviewed: 1 };

export interface RecapProcessorResult {
  analysis?: { lexemes?: Array<{ lemma: string; form?: string; nativeGloss?: string }> } | null;
  srsUpdates?: Array<{ lexemeId: string; grade: number; isNew?: boolean; lexemeIndex?: number }>;
  structuredErrors?: Array<{ lemma: string }>;
}

/**
 * The single "next time" line, shared by the stored session summary (read by
 * the next greeting) and the recap card, so they never disagree. Null for a
 * clean session: a hint must name something worth returning to.
 */
export function computeNextSessionHint(stats: { allHints: string[]; allErrors: Array<{ lemma: string }> }): string | null {
  const hints = [...new Set(stats.allHints.map((h) => h.trim()).filter(Boolean))];
  if (hints.length) return hints.slice(-3).join('; ');
  const trouble = [...new Set(stats.allErrors.map((e) => e.lemma))].slice(-3);
  return trouble.length ? `words that gave trouble: ${trouble.join(', ')}` : null;
}

export class SessionRecap {
  private words = new Map<string, { lemma: string; meaning: string; outcome: Outcome; at: number }>();
  private tick = 0;
  private shown = false;

  noteProcessorResult(result: RecapProcessorResult): void {
    const lexemes = result.analysis?.lexemes ?? [];
    for (const update of result.srsUpdates ?? []) {
      const source = update.lexemeIndex != null ? lexemes[update.lexemeIndex] : undefined;
      // Lexeme ids are `lang:lemma:POS[:suffix]`; the analysed lemma wins when present.
      const lemma = source?.lemma?.trim() || update.lexemeId.split(':')[1] || '';
      if (!lemma) continue;
      const outcome: Outcome = update.grade <= 1 ? 'practise' : update.isNew ? 'new' : 'reviewed';
      this.note(lemma, source?.nativeGloss ?? '', outcome);
    }
    for (const error of result.structuredErrors ?? []) this.note(error.lemma, '', 'practise');
  }

  private note(lemma: string, meaning: string, outcome: Outcome) {
    const key = lemma.toLowerCase();
    const prev = this.words.get(key);
    // A word keeps its most important outcome this session (practise > new > reviewed).
    if (prev && RANK[prev.outcome] > RANK[outcome]) {
      if (!prev.meaning && meaning) prev.meaning = meaning;
      return;
    }
    this.words.set(key, { lemma, meaning: meaning || prev?.meaning || '', outcome, at: ++this.tick });
  }

  get size() { return this.words.size; }

  /** The card, or null when nothing was recorded (no empty recaps). */
  buildCard(languageName: string, next: string | null, phrase: { text: string; meaning: string } | null = null): ChatCard | null {
    const words = [...this.words.values()]
      .sort((a, b) => RANK[b.outcome] - RANK[a.outcome] || b.at - a.at)
      .slice(0, 6)
      .map(({ lemma, meaning, outcome }) => ({ lemma: lemma.slice(0, 60), meaning: meaning.slice(0, 80), outcome }));
    if (!words.length && !phrase) return null;
    return { kind: 'recap', languageName, words, phrase, next: (next ?? '').slice(0, 200) };
  }

  /** Show the recap at most once per session. */
  showOnce(show: (card: ChatCard) => unknown, languageName: string, next: string | null, phrase: { text: string; meaning: string } | null = null): boolean {
    if (this.shown) return false;
    const card = this.buildCard(languageName, next, phrase);
    if (!card) return false;
    this.shown = true;
    show(card);
    return true;
  }
}

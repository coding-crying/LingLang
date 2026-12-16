// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

/** Read-only, versioned observations. Never an input to scheduling or mastery. */
export interface SrsSelectionWord {
  lexemeId: string | null;
  lemma: string;
  translation: string | null;
  reason: 'due_review' | 'prior_claim' | 'curriculum' | 'new_word' | 'word_finding';
  dueAt: string | null;
  stability: number | null;
}
export interface SrsSelection {
  version: 1;
  selectionId: string;
  selectedAt: string;
  language: string;
  words: SrsSelectionWord[];
  /** Only true once the corresponding instruction update has succeeded. */
  delivered: boolean;
  /** Candidates omitted by the actual bounded instruction/coach payload. */
  omittedWords?: SrsSelectionWord[];
  deliveryPath?: 'initial_instructions' | 'instruction_update' | 'coach_note' | 'coach_tool';
}
export interface SrsOutcome {
  version: 1;
  id: string;
  turnSeq: number;
  itemId: string | null;
  selectionId: string | null;
  lexemeId: string;
  lemma: string;
  form: string;
  language: string;
  quote: string;
  kind: 'recalled' | 'practised' | 'used' | 'needs_practice' | 'uncertain';
  reason: string;
  wasDue: boolean;
  selected: boolean;
  /** An observed successful write, not inferred from the model's answer. */
  persisted: boolean;
  grade: number | null;
  before: { dueAt: string | null; stability: number | null; reps: number | null };
  after: { dueAt: string | null; stability: number | null; reps: number | null };
  occurredAt: string;
}
export interface SrsOutcomes {
  version: 1;
  outcomes: SrsOutcome[];
}

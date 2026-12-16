// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
/** Shared types for the planner's after-call review (learner record, part 1). */

/** How the review settled what a learner turn said. */
export type Heard = 'agreed' | 'reheard' | 'reconciled' | 'single' | 'unusable';

/** One archived conversation_events row, as the review reads it. */
export interface RawEvent {
  seq: number;
  role: 'tutor' | 'learner';
  status: string;
  turnId: string;
  text: string;
  source: string;
  provisionalCaption?: boolean;
  singleCaptionClaim?: boolean;
  occurredAt: string;
  interrupted: boolean | null;
}

/** The readings of one learner turn: the realtime model's caption, the independent recogniser, the after-call re-hearing. */
export interface LearnerTurnSources {
  /** Retained for dispute checks, not independent construction support. */
  captionRejected?: boolean;
  caption: string | null;
  stt: string | null;
  reheard: string | null;
}

export interface CallTurn {
  id: string;
  role: 'tutor' | 'learner';
  text: string;
  occurredAt: string;
  heard?: Heard;
  sources?: LearnerTurnSources;
}

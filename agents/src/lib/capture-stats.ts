// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { voice } from '@livekit/agents';
import type { SessionCaptureStats } from './session-summary.js';

interface CaptureEvent {
  newState?: unknown;
  isFinal?: unknown;
  transcript?: unknown;
  text?: unknown;
}

interface CaptureEventSource {
  on(event: string, listener: (ev: CaptureEvent) => void): unknown;
}

/**
 * Counts learner speech activity and final transcripts on an AgentSession —
 * counts only, never text, so it is safe for anonymous demo sessions.
 * Kept out of tutor-event-driven.ts so source-level tests that locate the
 * tutor's own UserInputTranscribed listener still find exactly that one.
 */
export function trackLearnerCapture(session: CaptureEventSource, stats: SessionCaptureStats): void {
  session.on(voice.AgentSessionEventTypes.UserStateChanged, (ev: CaptureEvent) => {
    if (ev?.newState === 'speaking') stats.learnerSpeechStarts++;
  });
  session.on(voice.AgentSessionEventTypes.UserInputTranscribed, (ev: CaptureEvent) => {
    if (ev?.isFinal && String(ev.transcript || ev.text || '').trim()) stats.learnerTranscripts++;
  });
}

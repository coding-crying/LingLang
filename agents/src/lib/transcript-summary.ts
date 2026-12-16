// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

import type { IndependentSttRejection } from './realtime-independent-stt.js';

// One decision per archive attempt, NOT one per unique utterance or committed DB row.
// Additional non-row decisions (merges, dedup, retirement) explain UI retractions.
// Speech-gated segments can still be noise; no detector here verifies genuine speech.
const groups = {
  'raw-gemini': 'captionPlaceholders',
  'raw-qwen': 'captionPlaceholders',
  'duplicate-turn': 'duplicates',
  'duplicate-audio': 'duplicates',
  'merged-into-independent-stt': 'duplicates',
  'merged-into-native-caption': 'duplicates',
  'silent-span': 'likelyNoise',
  'tutor-echo': 'likelyNoise',
  'too-short': 'likelyNoise',
  'language-mismatch': 'languageMismatch',
  'register-failed': 'possibleSpeechLoss',
  'audio-uri-missing': 'possibleSpeechLoss',
  'queue-full': 'possibleSpeechLoss',
  'queue-expired': 'possibleSpeechLoss',
  timeout: 'possibleSpeechLoss',
  error: 'possibleSpeechLoss',
  closed: 'possibleSpeechLoss',
  'empty-transcript': 'uncertain',
  'audio-placeholder': 'uncertain',
  'scope-retired': 'retired',
  unknown: 'uncertain',
} as const satisfies Record<IndependentSttRejection['reason'], string> & Record<string, string>;

type Reason = keyof typeof groups;

export function safeTranscriptReason(reason: unknown): Reason {
  return typeof reason === 'string' && Object.hasOwn(groups, reason) ? reason as Reason : 'unknown';
}

export class TranscriptSummary {
  private readonly reasons: Partial<Record<Reason, number>> = {};
  private readonly totals = {
    captionPlaceholders: 0, duplicates: 0, likelyNoise: 0, languageMismatch: 0,
    possibleSpeechLoss: 0, uncertain: 0, retired: 0,
  };
  private rejectedRows = 0;

  record(reason: Reason | null): void {
    // Never copy arbitrary provider strings (including inherited property names).
    const key = safeTranscriptReason(reason);
    this.reasons[key] = (this.reasons[key] ?? 0) + 1;
    this.totals[groups[key]]++;
    if (key !== 'duplicate-turn' && key !== 'scope-retired' &&
        key !== 'merged-into-independent-stt' && key !== 'merged-into-native-caption') {
      this.rejectedRows++;
    }
  }

  snapshot() {
    return { rejectedRows: this.rejectedRows, ...this.totals, reasons: { ...this.reasons } };
  }
}

// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { REALTIME_VOICES } from '../config/voices.js';
export const PERSONA_FIELDS = [
  'tone',
  'correctionStyle',
  'teachingMode',
  'personaOverride',
  'extraInstructions',
  'voice',
  'positivity',
  'responseLength',
  'feedbackGuidance',
  'tutorName',
] as const;
export type PersonaValues = Partial<Record<(typeof PERSONA_FIELDS)[number], string | null>>;
export interface PersonaLayers {
  explicit: PersonaValues;
  inferred: PersonaValues;
}
const enums: Record<string, readonly string[]> = {
  positivity: ['understated', 'balanced', 'encouraging'],
  responseLength: ['brief', 'balanced', 'detailed'],
  tone: ['roast', 'warm', 'neutral', 'formal', 'drill-sergeant'],
  correctionStyle: ['immediate', 'gentle', 'ignore', 'end-of-turn'],
  teachingMode: ['conversational', 'drill', 'roleplay', 'storytelling'],
  voice: REALTIME_VOICES.map((voice) => voice.id),
};
export function validatePersonaPatch(raw: unknown): PersonaValues {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('Invalid preference patch');
  const values = raw as Record<string, unknown>;
  const out: PersonaValues = {};
  for (const key of PERSONA_FIELDS) {
    if (!(key in values)) continue;
    const value = values[key];
    if (value === null || value === '') {
      out[key] = null;
      continue;
    }
    if (
      typeof value !== 'string' ||
      value.length > 2000 ||
      (enums[key] && !enums[key]!.includes(value))
    )
      throw new Error(`Invalid ${key}`);
    if (key === 'tutorName' && (value.trim().length > 40 || !/^[\p{L}\p{M}][\p{L}\p{M} '’.-]*$/u.test(value.trim())))
      throw new Error('Invalid tutorName');
    out[key] = value.trim() || null;
  }
  return out;
}
export function parseSupervisorPersona(text: string): PersonaValues {
  if (text.trim().startsWith('{')) return validatePersonaPatch(JSON.parse(text));
  const raw: Record<string, string> = {};
  const fields = [
    ...text.matchAll(
      /(?:^|,\s*)(tone|correctionStyle|teachingMode|personaOverride|extraInstructions)\s*=\s*/g,
    ),
  ];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    raw[field[1]!] = text
      .slice(field.index! + field[0].length, fields[i + 1]?.index ?? text.length)
      .trim();
  }
  return validatePersonaPatch(raw);
}
export function resolvePersonaLayers(
  global: PersonaLayers,
  specific: PersonaLayers,
  options: { toneMustBeChosen?: boolean } = {},
): PersonaValues {
  const merged: PersonaValues = { ...global.inferred, ...specific.inferred, ...global.explicit, ...specific.explicit };
  // Small contract: a tone is the learner's own choice or absent. A tone the
  // planner guessed ("warm") used to replace the tutor's whole character; it
  // stays stored and listed as picked-up, it just no longer speaks for them.
  if (options.toneMustBeChosen) {
    const chosen = specific.explicit.tone ?? global.explicit.tone ?? null;
    if (chosen) merged.tone = chosen; else delete merged.tone;
  }
  return merged;
}

// Default style is replaceable. Explicit tone does not inherit contradictory wit.
export const DEFAULT_PERSONA_LINE = `Be an attentive, quick-witted conversation partner who happens to teach languages. Match the learner's rhythm and interests; be playful when welcome, never mock confusion. Avoid canned praise and compulsory questions or repetition. Say when you did not understand.`;

/** The two generic opening lines of a persona block; the small contract supplies its own character and drops these. */
export const GENERIC_PERSONA_LINES: readonly string[] = [DEFAULT_PERSONA_LINE, 'Be an attentive language tutor.'];

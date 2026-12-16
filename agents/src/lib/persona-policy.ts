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
): PersonaValues {
  return { ...global.inferred, ...specific.inferred, ...global.explicit, ...specific.explicit };
}

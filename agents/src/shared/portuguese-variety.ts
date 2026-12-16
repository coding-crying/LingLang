// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
export type PortugueseVariety = 'pt-PT' | 'pt-BR';
export const isPortugueseVariety = (value: unknown): value is PortugueseVariety =>
  value === 'pt-PT' || value === 'pt-BR';
export const portugueseVarietyName = (value: PortugueseVariety) =>
  value === 'pt-BR' ? 'Brazilian Portuguese' : 'European Portuguese';
export interface LanguagePreferences {
  version: 1;
  userId: string;
  portugueseVariety: PortugueseVariety;
}
export function languagePreferencesFromMetadata(
  metadata: string | undefined,
  userId: string,
): LanguagePreferences | null {
  try {
    const data = JSON.parse(metadata || '{}');
    const p = data?.languagePreferences;
    return data?.userId === userId &&
      p?.userId === userId &&
      p?.version === 1 &&
      isPortugueseVariety(p.portugueseVariety)
      ? { version: 1, userId, portugueseVariety: p.portugueseVariety }
      : null;
  } catch {
    return null;
  }
}

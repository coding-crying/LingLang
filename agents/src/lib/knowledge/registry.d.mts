// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
export const englishToPortuguese: readonly Readonly<{
  english: string; portuguese: string; pattern: string | null; caution?: string;
}>[];
export interface LanguagePack {
  readonly version: 1;
  readonly revision: number;
  readonly language: string;
  readonly supported: boolean;
  readonly concepts: ReadonlySet<string>;
  match(text: string): {
    id: string; form: string; subject: string | null; slot: string; negative: boolean; question: boolean;
  }[];
  senses(text: string): string[];
  suggest(from: string, to: string, word: string): string[];
  transfer(from: string, to: string, word: string): {
    source: string; target: string; relation: 'predicts' | 'contrasts'; kind: 'suggestion'; recall: false;
  }[];
}
export const portuguese: {
  version: number; revision: number; language: string; concepts: string[]; edges: string[][];
};
export function registry(input: unknown): LanguagePack;
export function packFor(locale: string): LanguagePack;

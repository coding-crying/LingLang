// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { englishToPortuguese } from './registry.mjs';

export interface TransferContext { reviewedCalls: number; anchors: readonly string[] }

const patterns = [...new Set(englishToPortuguese.map(p => p.pattern).filter(Boolean))];
const families = patterns.map(pattern => englishToPortuguese.filter(p => p.pattern === pattern));

export function transferHint(input: TransferContext, native: string, target: string, level: string,
  known: readonly { lemma: string }[] = []) {
  if (native !== 'English' || target !== 'Portuguese' || !['pre_a1','a1','a2'].includes(level)) return;
  // Rotate transparent examples only. A private anchor selects a public row;
  // never interpolate the anchor or infer that an earlier example was learned.
  const index = Number.isSafeInteger(input.reviewedCalls) && input.reviewedCalls >= 0 ? input.reviewedCalls : 0;
  const family = families[index % families.length]!;
  let pair = family[Math.floor(index / families.length) % family.length]!;
  for (const word of input.anchors) {
    const key = word.normalize('NFC').trim().toLowerCase();
    const hit = englishToPortuguese.find(p => p.portuguese === key || p.english === key);
    if (hit) {
      pair = hit;
      break;
    }
    if (key === 'infeção' || key === 'infecção') {
      pair = englishToPortuguese.find(p => p.english === 'information')!;
      break;
    }
  }
  if (pair.caution) return `If relevant, note one exception: ${pair.caution}. No drill.`;
  const familiar = new Set(known.map(w => w.lemma.normalize('NFC').trim().toLowerCase()));
  if (familiar.has(pair.portuguese)) {
    const sibling = englishToPortuguese.find(p => p.pattern === pair.pattern && !familiar.has(p.portuguese));
    if (!sibling) return;
    pair = sibling;
  }
  return `If relevant, offer one English shortcut: ${pair.pattern} often works (${pair.english} → ${pair.portuguese}). Not universal; use only this example. No drill.`;
}

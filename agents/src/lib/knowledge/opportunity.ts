// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type { projectConstructions } from './construction-state.js';
import { packFor } from './registry.mjs';

// The reader supplies the current source generation independently of the cached
// projection. Rotate on any replacement or deletion, not just new sessions.
type Scope = { userId: string; language: string; generation: string };
export interface OpportunityPlan {
  enabled?: boolean;
  allowPractice?: boolean;
  current: Scope;
  nowMs: number;
  topicLemma: string;
  /** Distinct independently used pairs, newest first. No quotes or source IDs. */
  recent?: readonly { id: string; slot: string }[];
  englishCue?: string;
  surfaceCue?: 'gostar_de' | 'querer_infinitive';
  snapshot: Scope & {
    asOfMs: number;
    constructions: Readonly<ReturnType<typeof projectConstructions>>;
  };
}

// Render only curated, compatible fillers, never free-form topic or review data.
export const activities = new Set(['viajar', 'ler', 'cozinhar', 'dançar', 'nadar', 'correr',
  'comer', 'beber', 'estudar', 'aprender', 'falar', 'praticar', 'jogar', 'trabalhar',
  'cantar', 'andar', 'caminhar', 'dormir', 'escrever', 'jantar', 'almoçar', 'descansar']);
const objects = new Map(Object.entries({
  ajuda: 'ajuda', água: 'água', chave: 'uma chave', informação: 'informação',
  bilhete: 'um bilhete', café: 'um café', livro: 'um livro', mapa: 'um mapa',
  quarto: 'um quarto', táxi: 'um táxi', tempo: 'tempo', dinheiro: 'dinheiro', comida: 'comida',
}));
export const isFiller = (word: string) => activities.has(word) || objects.has(word);
const frames = [
  ['gostar_de', 'gosto de'], ['querer_infinitive', 'quero'], ['ir_infinitive', 'vou'],
  ['ter_de_infinitive', 'tenho de'], ['precisar_de_noun', 'preciso de'],
] as const;
const themes = new Map<string, string[]>([
  ['travel', ['viajar','bilhete','mapa','quarto','táxi']], ['work', ['trabalhar','tempo']],
  ['academic', ['estudar','ler','escrever','livro']], ['media', ['ler','livro']],
  ['study', ['estudar','livro']], ['reading', ['ler','livro']], ['cooking', ['cozinhar','comida']],
  ['food', ['comer','comida','jantar']], ['coffee', ['café']], ['swimming', ['nadar']],
]);

export function selectOpportunity(
  plan: OpportunityPlan,
  known: readonly { lemma: string }[],
  nativeLanguage: string,
  goals = '',
) {
  const { snapshot, current, nowMs, topicLemma: topic } = plan;
  if (plan.enabled !== true || plan.allowPractice === false ||
      !current.userId || !current.generation || current.language !== 'pt' ||
      snapshot.language !== current.language || snapshot.userId !== current.userId ||
      snapshot.generation !== current.generation || !Number.isSafeInteger(nowMs) ||
      !Number.isSafeInteger(snapshot.asOfMs) || snapshot.asOfMs < 0 ||
      nowMs < snapshot.asOfMs || nowMs - snapshot.asOfMs >= 86_400_000) return;
  const familiar = new Set(known.map(w => w.lemma.normalize('NFC').toLowerCase()));
  if (!familiar.has(topic)) {
    if (nativeLanguage !== 'English' || !plan.englishCue) return;
    const suggestions = packFor('pt').suggest('en', 'pt', plan.englishCue);
    if (suggestions.includes(topic)) return `If it fits, model “${topic}” as a possible new word.`;
    return;
  }
  if (!isFiller(topic)) return;
  const tokens = goals.slice(0,512).normalize('NFC').toLowerCase().match(/\p{L}+/gu) ?? [];
  const targets = tokens.flatMap(t => themes.get(t) ?? [t]);
  const recent = plan.recent ?? [];
  // Rank meaning before repair. Only closed vocabulary survives the intersection.
  const slots = new Set(goals.trim() ? targets : [
    ...recent.map(r => r.slot), topic, ...(plan.recent ? familiar : []),
  ]);
  const available = [...slots].filter(s => familiar.has(s) && isFiller(s));
  for (const slot of available) {
    const noun = objects.get(slot);
    let reuse: string | undefined;
    for (const [tag, form] of frames) {
      if ((tag === 'precisar_de_noun') !== !!noun) continue;
      const id = `pt:construction:${tag}`;
      const row = snapshot.constructions.find(c => c.id === id);
      const phrase = `${form} ${noun ?? slot}`;
      if (row && !row.independent && (row.failures || row.assisted)) {
        return `If it fits, model “${phrase}” without asking for repetition.`;
      }
      if (!row?.independent && !(plan.surfaceCue === tag && !snapshot.constructions.length)) continue;
      const varied = row?.productiveVariation && row.independentSessions > 1 && row.novelSlots && row.distinctContexts > 1;
      let hint = `If it fits, weave “${phrase}” into the conversation.`;
      if (varied && plan.recent) {
        // New relative to retained independent uses, not necessarily unseen.
        const used = new Set(recent.filter(r => r.id === id).map(r => r.slot));
        const next = available.find(s => objects.has(s) === !!noun && !used.has(s));
        if (next) hint = `If it fits, try a new slot in passing: “${form} ${objects.get(next) ?? next}”.`;
      } else if (varied) {
        // Aggregate-only callers cannot check for an unused filler.
        hint = `If it fits, model a contrast like “não ${phrase}”.`;
      }
      if (recent.find(r => r.slot === slot)?.id === id) reuse = hint;
      else reuse ??= hint;
    }
    if (reuse) return reuse;
  }
}

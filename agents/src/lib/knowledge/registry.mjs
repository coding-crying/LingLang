// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { matchPortuguese, portugueseSenses } from './pt.mjs';

// Pattern labels describe reviewed examples; they are never rewrite rules.
const tion = '-tion → -ção';
const ity = '-ity → -idade';
export const englishToPortuguese = Object.freeze([
  ['information', 'informação', tion],
  ['communication', 'comunicação', tion],
  ['education', 'educação', tion],
  ['nation', 'nação', tion],
  ['celebration', 'celebração', tion],
  ['conversation', 'conversação', tion],
  ['possibility', 'possibilidade', ity],
  ['university', 'universidade', ity],
  ['reality', 'realidade', ity],
  ['community', 'comunidade', ity],
  ['opportunity', 'oportunidade', ity],
  ['quality', 'qualidade', ity],
  ['actually', 'atualmente', null, 'atualmente means currently, not actually'],
  ['library', 'livraria', null, 'livraria is a bookshop, not a library'],
  ['pretend', 'pretender', null, 'pretender usually means to intend, not to pretend'],
  ['parents', 'parentes', null, 'parentes means relatives; parents are pais'],
  ['invitation', 'convite', null, 'invitation is convite, outside the -ção shortcut'],
  ['ability', 'habilidade', null, 'ability can be habilidade; the stem changes too'],
].map(([english, portuguese, pattern, caution]) =>
  Object.freeze({ english, portuguese, pattern, caution })));

// Public language facts only. Version describes the schema; revision pins content and rules.
export const portuguese = {
  version: 1, revision: 3, language: 'pt',
  concepts: [
    'pt:construction:gostar_de', 'pt:construction:querer_infinitive',
    'pt:construction:ir_infinitive', 'pt:construction:precisar_de_noun', 'pt:construction:ter_de_infinitive',
    'pt:ir', 'pt:precisar', 'pt:ter', 'pt:noun',
    'pt:gostar', 'pt:querer', 'pt:de', 'pt:infinitive',
    'pt:sense:banco_finance', 'pt:sense:banco_seat',
    ...englishToPortuguese.flatMap(p => [`en:${p.english}`, `pt:${p.portuguese}`]),
  ],
  edges: [
    ['pt:construction:gostar_de', 'contains', 'pt:gostar'],
    ['pt:construction:gostar_de', 'contains', 'pt:de'],
    ['pt:construction:querer_infinitive', 'contains', 'pt:querer'],
    ['pt:construction:querer_infinitive', 'contains', 'pt:infinitive'],
    ['pt:construction:ir_infinitive', 'contains', 'pt:ir'],
    ['pt:construction:ir_infinitive', 'contains', 'pt:infinitive'],
    ['pt:construction:precisar_de_noun', 'contains', 'pt:precisar'],
    ['pt:construction:precisar_de_noun', 'contains', 'pt:de'],
    ['pt:construction:precisar_de_noun', 'contains', 'pt:noun'],
    ['pt:construction:ter_de_infinitive', 'contains', 'pt:ter'],
    ['pt:construction:ter_de_infinitive', 'contains', 'pt:de'],
    ['pt:construction:ter_de_infinitive', 'contains', 'pt:infinitive'],
    ['pt:sense:banco_finance', 'contrasts', 'pt:sense:banco_seat'],
    ...englishToPortuguese.map(p => [
      `en:${p.english}`, p.pattern ? 'predicts' : 'contrasts', `pt:${p.portuguese}`,
    ]),
  ],
};

const concept = z.string().regex(/^[a-z]{2,3}:(?:(?:construction|sense):)?[\p{L}\p{M}]+(?:_[\p{L}\p{M}]+)*$/u)
  .refine(id => id === id.normalize('NFC').toLowerCase());
const schema = z.object({
  version: z.literal(1), revision: z.number().int().positive().safe(),
  language: z.string().regex(/^[a-z]{2,3}$/), concepts: z.array(concept).min(1),
  edges: z.array(z.tuple([concept, z.enum(['contains', 'predicts', 'contrasts']), concept])),
}).strict();

export function registry(input) {
  const { version, revision, language, concepts, edges } = schema.parse(input);
  const ids = new Set(concepts);
  const local = id => id.startsWith(`${language}:`);
  if (ids.size !== concepts.length || !concepts.some(local)) throw Error('Invalid pack concepts');
  const seen = new Set();
  const links = [];
  for (const [source, relation, target] of edges) {
    const pair = `${source}|${target}`;
    if (!ids.has(source) || !ids.has(target) || !local(target) || source === target || seen.has(pair)) {
      throw Error('Invalid or conflicting relation');
    }
    seen.add(pair);
    if (local(source)) {
      const valid = relation === 'contains'
        ? source.startsWith(`${language}:construction:`) && target.split(':').length === 2
        : relation === 'contrasts' && [source, target].every(id => id.startsWith(`${language}:sense:`));
      if (!valid) throw Error('Invalid local relation');
    } else {
      if (relation === 'contains' || [source, target].some(id => id.split(':').length !== 2)) {
        throw Error('Invalid transfer');
      }
      links.push({ source, target, relation });
    }
  }
  function transfer(from, to, word) {
    if (to !== language || !/^[a-z]{2,3}$/.test(from)) return [];
    const key = `${from}:${word.normalize('NFC').trim().toLowerCase()}`;
    return links.filter(link => link.source === key)
      .map(link => ({ ...link, kind: 'suggestion', recall: false }));
  }
  return Object.freeze({
    version, revision, language, supported: true, transfer,
    get concepts() { return new Set(ids); },
    match(text) {
      return language === 'pt' ? matchPortuguese(text).filter(hit => ids.has(hit.id)) : [];
    },
    senses(text) {
      return language === 'pt' ? portugueseSenses(text).filter(id => ids.has(id)) : [];
    },
    suggest(from, to, word) {
      return transfer(from, to, word).filter(link => link.relation === 'predicts')
        .map(link => link.target.split(':')[1]);
    },
  });
}

const packs = new Map([['pt', registry(portuguese)]]);
const empty = () => [];
export function packFor(locale) {
  const language = /^([a-z]{2,3})(?:-[a-z]{2})?$/i.exec(locale)?.[1].toLowerCase();
  return packs.get(language) ?? {
    supported: false, language: language ?? '', version: 1, revision: 0, concepts: new Set(),
    match: empty, senses: empty, suggest: empty, transfer: empty,
  };
}

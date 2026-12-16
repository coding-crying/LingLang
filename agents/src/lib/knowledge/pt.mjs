// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
const forms = (s) => new Set(s.split(' '));
// Structural ir, not future intent (vamos can be an invitation). Exclude
// the preterite shared with ser and require an adjacent infinitive.
const go = forms('vou vais vai vamos ides vão ia ias íamos íeis iam');
const need = forms('preciso precisas precisa precisamos precisais precisam precisei precisaste precisou precisámos precisaram precisava precisavas precisávamos precisavam precisaria precisariam');
const have = forms('tenho tens tem temos tendes têm tinha tinhas tínhamos tinham tive tiveste teve tivemos tiveram teria terias teríamos teriam');
const copulas = forms('é era foi seria parece será');
// Closed noun slots: normalize number without guessing from arbitrary text.
const objects = new Map();
for (const [article, indefinite, list] of [
  ['do', 'um', 'livro bilhete café documento mapa carro amigo médico quarto minuto copo filme autocarro táxi dinheiro tempo trabalho pão'],
  ['da', 'uma', 'ajuda água chave informação casa caneta mesa cadeira passagem resposta pessoa amiga música comida roupa praia'],
]) {
  for (const lemma of list.split(' ')) {
    objects.set(lemma, { lemma, article, indefinite });
    const plural = ({ informação: 'informações', pão: 'pães' })[lemma] ?? `${lemma}s`;
    objects.set(plural, { lemma, article: `${article}s`, indefinite: indefinite === 'um' ? 'uns' : 'umas' });
  }
}
const like = forms('gosto gostas gosta gostamos gostais gostam gostei gostaste gostou gostámos gostaram gostava gostavas gostávamos gostavam gostaria gostarias gostaríamos gostariam gostar');
const want = forms('quero queres quer queremos quereis querem quis quiseste quisemos quiseram queria querias queríamos queriam querer quiser quiserem quererei quererá');
// A suffix alone also accepts açúcar, lugar and mulher. Prefer abstention.
const infinitives = forms('ir vir ser estar ter fazer poder ver ler dar pôr sair dormir comer beber viajar estudar aprender falar praticar jogar trabalhar morar comprar vender visitar conhecer ouvir cantar dançar correr andar nadar caminhar cozinhar jantar almoçar descansar ficar voltar tentar experimentar pedir pagar ajudar escrever abrir fechar chamar passar entender assistir encontrar brincar tomar levar usar perguntar chegar mudar gostar querer');
const fillers = forms('ah eh hum hmm tipo bem realmente muito mesmo mais também tanto bastante só ainda agora então');
const negators = forms('não nunca jamais');
const de = forms('de do da dos das deste desta desse dessa daquele daquela disso disto daquilo');
const determiners = forms('o os a as um uns uma umas meu minha seu sua esse essa este esta');
const subjects = forms('eu tu ele ela você nós vós eles elas vocês');
const nouns = new Map(Object.entries({ cafés: 'café', praias: 'praia', livros: 'livro', filmes: 'filme', gatos: 'gato', cães: 'cão', músicas: 'música' }));

export function portugueseSenses(text) {
  const phrase = ` ${text.normalize('NFC').toLowerCase()
    .replace(/[.!?;:\n]/gu, ' | ').replace(/[^\p{L}\p{M}|]+/gu, ' ')} `;
  const seat = / banco (?:do parque|da praça|de madeira) /.test(phrase);
  const finance = / (?:conta no banco|banco central|empréstimo do banco) /.test(phrase);
  if (seat === finance) return [];
  return [seat ? 'pt:sense:banco_seat' : 'pt:sense:banco_finance'];
}

// These are local surface features, not proof of agreement, intent or success.
export function matchPortuguese(text) {
  const hits = [];
  for (const sentence of text.normalize('NFC').toLowerCase().match(/[^.!?;:\n]+[.!?;:]?/gu) ?? []) {
    const tokens = [...sentence.matchAll(/[\p{L}\p{M}\p{N}]+/gu)];
    const words = tokens.map(t => t[0]);
    for (const [i, form] of words.entries()) {
      const frame = go.has(form) ? 'ir_infinitive' : have.has(form) ? 'ter_de_infinitive' :
        need.has(form) ? 'precisar_de_noun' : null;
      if (!frame && !like.has(form) && !want.has(form)) continue;
      let before = i - 1;
      let negative = false;
      while (fillers.has(words[before]) || negators.has(words[before])) {
        negative ||= negators.has(words[before]);
        before--;
      }
      const prior = words[before];
      if (form === 'gosto' && (determiners.has(prior) || ['tem', 'tinha', 'com'].includes(prior))) continue;
      const group = prior === 'gente' && words[before - 1] === 'a';
      const subject = group ? 'a gente' : subjects.has(prior) ? prior : null;
      let j = i + 1;
      if (frame) {
        let slot;
        if (need.has(form)) {
          if (form === 'preciso' && copulas.has(prior)) continue;
          const prep = words[j++];
          const article = prep === 'de' && ['um', 'uma', 'uns', 'umas'].includes(words[j]) ? words[j++] : null;
          const noun = objects.get(words[j]);
          if (!noun || (prep !== 'de' && prep !== noun.article) || (article && article !== noun.indefinite)) continue;
          slot = noun.lemma;
        } else {
          if (have.has(form) && words[j++] !== 'de') continue;
          if (!infinitives.has(words[j])) continue;
          slot = words[j];
        }
        const surface = sentence.slice(tokens[i].index, tokens[j].index + words[j].length);
        if (surface.replace(/\s+/gu, ' ') !== words.slice(i, j + 1).join(' ')) continue;
        hits.push({ id: `pt:construction:${frame}`, form, subject, negative,
          question: sentence.endsWith('?'), slot });
        continue;
      }
      while (j <= i + 3 && fillers.has(words[j])) j++;
      const liking = like.has(form);
      if (liking) {
        if (!de.has(words[j])) continue;
        if (!['disso', 'disto', 'daquilo'].includes(words[j])) j++;
        if (determiners.has(words[j])) j++;
        if (!words[j] || ['e', 'mas', 'que', 'de', 'não'].includes(words[j])) continue;
      } else if (!infinitives.has(words[j])) continue;
      const tag = liking ? 'gostar_de' : 'querer_infinitive';
      hits.push({ id: `pt:construction:${tag}`, form, subject, negative,
        question: sentence.endsWith('?'), slot: nouns.get(words[j]) ?? words[j] });
    }
  }
  return hits;
}

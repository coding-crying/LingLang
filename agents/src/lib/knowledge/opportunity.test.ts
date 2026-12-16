// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildInstructions } from '../../config/prompts/base.js';
import { MOVE_ON_HINT, sessionContinuity } from '../session-summary.js';
import { buildLearnerPromptContext } from '../tutor-prompt-context.js';

const scope = { userId: 'private-canary', language: 'pt', generation: 'review-set-1' };
const row = {
  id: 'pt:construction:gostar_de', independent: 0, independentSessions: 0,
  assisted: 0, failures: 1, distinctSlots: 0, novelSlots: 0, distinctContexts: 0, productiveVariation: false,
};
const plan = {
  enabled: true, current: scope, nowMs: 100, topicLemma: 'viajar',
  snapshot: { ...scope, asOfMs: 90, constructions: [row] },
};
const view = { demandWords: [], activeChunk: null, knownWords: [{ lemma: 'viajar', translation: 'travel' }] };
const base = {
  targetLanguage: 'Portuguese', nativeLanguage: 'English', userLevel: 'a1', persona: '',
  frontier: { state: 'balance' as const, dueWords: '', newWords: '' },
};
const control = buildLearnerPromptContext(view, base);

test('learner stop retracts earlier practice in retained continuity', () => {
  const hint = (content: string) => sessionContinuity({ nativeLanguage: 'en', targetLanguage: 'pt',
    turns: [{ role: 'user', content: 'Can we practice endings?' }, { role: 'user', content }],
  }).nextSessionHint;
  assert.match(hint('Where is the bus stop?')!, /Optional practice/);
  for (const text of ['Stop!', 'Could we stop now?', 'Please stop correcting me.', 'Pare, por favor.', 'Can we just chat?']) {
    assert.equal(hint(text), MOVE_ON_HINT, text);
    const ctx = { ...base, previousSessionContext: hint(text)! };
    assert.equal(buildLearnerPromptContext(view, ctx, undefined, plan).goalUpdate, undefined);
  }
});

test('stop and redirects suppress both opening paths, including transfer alone', () => {
  const transfer = { anchors: ['qualidade'], reviewedCalls: 1 };
  for (const previousSessionContext of ['Stop.', 'Please stop correcting me.', 'Pare, por favor.',
    'Can we just chat?', 'Change the topic please']) {
    const ctx = { ...base, previousSessionContext };
    for (const candidate of [plan, undefined]) {
      const rendered = buildLearnerPromptContext(view, ctx, undefined, candidate, transfer);
      assert.equal(rendered.goalUpdate, undefined, previousSessionContext);
      assert.equal(buildInstructions(rendered), buildInstructions(buildLearnerPromptContext(view, ctx)));
    }
  }
  assert.match(buildLearnerPromptContext(view, { ...base, previousSessionContext: 'At the bus stop.' },
    undefined, plan).goalUpdate!, /Opening only/);
  const later = { ...base, adaptive: { sessionPhase: 'warmup' as const, turnCount: 1 } };
  assert.equal(buildLearnerPromptContext(view, later, undefined, undefined, transfer).goalUpdate, undefined);
});

test('a stretch varies the slot, not polarity, only after grounded variation', () => {
  const id = 'pt:construction:ir_infinitive';
  const varied = {...row,id,failures:0,independent:2,independentSessions:2,distinctSlots:2,
    distinctContexts:2,novelSlots:1,productiveVariation:true};
  const v = {...view,knownWords:['viajar','ler','estudar'].map(lemma=>({lemma,translation:''}))};
  const render = (r:typeof varied,slots:string[]) => buildLearnerPromptContext(v,base,undefined,
    {...plan,recent:slots.map(slot=>({id,slot})),snapshot:{...plan.snapshot,constructions:[r]}}).goalUpdate!;
  assert.match(render(varied,['ler','estudar']),/new slot.*“vou viajar”/);
  assert.match(render(varied,['ler','estudar','viajar']),/weave “vou ler”/);
  assert.match(render({...varied,productiveVariation:false},['ler','estudar']),/weave “vou ler”/);
  assert.match(render({...varied,independent:0,assisted:1},[]),/model “vou viajar”/);
});

test('opening idea disappears on learner input, confusion or a change of subject, without transfer fallback', () => {
  for (const change of [
    {adaptive:{sessionPhase:'warmup' as const,turnCount:1}},
    {previousSessionContext:'Learner asked to move on; start fresh'},
    {previousSessionContext:'Learner was confused'}, {previousSessionContext:'Change the topic please'},
    {previousSessionContext:'Optional practice: sports'},
  ]) {
    const ctx = {...base,...change};
    assert.deepEqual(buildLearnerPromptContext(view,ctx,undefined,plan,{anchors:[],reviewedCalls:0}),
      buildLearnerPromptContext(view,ctx));
  }
});

test('independent variation displaces an old repair with a new context, not another drill', () => {
  const varied = { ...row, independent: 2, independentSessions: 2, distinctSlots: 2,
    novelSlots: 1, distinctContexts: 2, productiveVariation: true };
  const choices = [varied, { ...row, id: 'pt:construction:querer_infinitive', failures: 0, assisted: 1 }];
  const render = (constructions: typeof choices) => buildLearnerPromptContext(view, base, undefined,
    { ...plan, snapshot: { ...plan.snapshot, constructions } }).goalUpdate;
  assert.match(render([varied])!, /não gosto de viajar/);
  assert.match(render([{ ...varied, productiveVariation: false }])!, /weave “gosto de viajar”/);
  assert.match(render(choices)!, /quero viajar/);
  assert.equal(render(choices), render([...choices].reverse()));
  assert.doesNotMatch(render(choices)!, /gosto/);
});

test('transfer only suggests a relevant unfamiliar cognate; false friends never predict', () => {
  const hint = { ...plan, topicLemma: 'educação', englishCue: 'education' };
  const result = buildLearnerPromptContext(view, base, undefined, hint);
  assert.match(result.goalUpdate!, /educação/);
  assert.equal(result.knownWords, control.knownWords);
  for (const candidate of [
    { ...hint, topicLemma: 'livraria', englishCue: 'library' },
    { ...hint, topicLemma: 'informação' }, { ...hint, englishCue: undefined },
  ]) assert.deepEqual(buildLearnerPromptContext(view, base, undefined, candidate), control);
  const familiar = { ...view, knownWords: [{ lemma: 'educação', translation: 'education' }] };
  assert.equal(buildLearnerPromptContext(familiar, base, undefined, hint).goalUpdate, undefined);
});

test('beginner: one optional model in the actual tutor prompt, no private state', () => {
  const result = buildLearnerPromptContext(view, base, undefined, plan);
  const prompt = buildInstructions(result);
  assert.match(prompt, /If it fits, model “gosto de viajar” without asking for repetition/);
  assert.equal(prompt.split('gosto de viajar').length, 2);
  assert.doesNotMatch(prompt, /private-canary|review-set-1|gostar_de/);
  assert.deepEqual({ ...control, goalUpdate: result.goalUpdate }, result);
});

test('disabled, superseded, expired, wrong scope or no relevant opportunity: byte parity', () => {
  for (const change of [
    { enabled: false }, { enabled: undefined }, { topicLemma: 'ler' },
    { current: { ...scope, generation: 'replacement' } },
    { current: { ...scope, userId: 'other' } },
    { current: { ...scope, language: 'es' } },
    { nowMs: 89 }, { nowMs: NaN }, { nowMs: 86_400_100 },
    { snapshot: { ...plan.snapshot, constructions: [] } },
  ]) {
    const result = buildLearnerPromptContext(view, base, undefined, { ...plan, ...change });
    assert.deepEqual(result, control);
    assert.equal(buildInstructions(result), buildInstructions(control));
  }
});

test('explicit preferences, learner requests and existing planner angle win', () => {
  const veto = { ...plan, allowPractice: false };
  assert.deepEqual(buildLearnerPromptContext(view, base, undefined, veto), control);
  for (const override of [
    { goalUpdate: 'Keep talking about lunch' }, { openRequest: 'Explain this' },
    { frontier: { ...base.frontier, sessionRequest: 'Just chat' } },
    { targetLanguage: 'Spanish' },
  ]) {
    const context = { ...base, ...override };
    assert.deepEqual(buildLearnerPromptContext(view, context, undefined, plan),
      buildLearnerPromptContext(view, context));
  }
});

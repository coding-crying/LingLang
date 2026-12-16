import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLearnerPromptContext } from '../tutor-prompt-context.js';
import { buildInstructions } from '../../config/prompts/base.js';
import { englishToPortuguese, packFor, portuguese } from './registry.mjs';

const base = {targetLanguage:'Portuguese',nativeLanguage:'English',userLevel:'a1',persona:'',
  frontier:{state:'balance' as const,dueWords:'',newWords:''}};
const view = {demandWords:[],activeChunk:null,knownWords:[]};
const offer = (calls:number, anchors:string[]=[])=>({reviewedCalls:calls,anchors});
test('beginner sees a pattern without requesting one or having known activity verbs',()=>{
  const ctx=buildLearnerPromptContext(view,base,undefined,undefined,offer(0));
  assert.match(buildInstructions(ctx), /-tion → -ção/);
  assert.doesNotMatch(ctx.goalUpdate!,/idade/);
  assert.equal(ctx.knownWords,'');
  const next=buildLearnerPromptContext(view,base,undefined,undefined,offer(1));
  assert.match(next.goalUpdate!,/-ity → -idade/);
  assert.match(buildLearnerPromptContext(view,base,undefined,undefined,offer(0,['possibilidade'])).goalUpdate!,/possibilidade/);
  assert.match(buildLearnerPromptContext(view,base,undefined,undefined,offer(0,['infeção'])).goalUpdate!,/informação/);
});
test('a familiar anchor can cue a fresh approved sibling, never a made-up form', () => {
  const knownWords = [{ lemma:'informação', translation:'information' }];
  const ctx = buildLearnerPromptContext({...view,knownWords},base,undefined,undefined,offer(0,['informação']));
  assert.match(ctx.goalUpdate!, /communication → comunicação/);
  assert.equal(ctx.knownWords,'informação');
  const all = englishToPortuguese.map(p => ({lemma:p.portuguese,translation:p.english}));
  assert.equal(buildLearnerPromptContext({...view,knownWords:all},base,undefined,undefined,offer(0)).goalUpdate,undefined);
});

test('two private histories select only public examples and leave no shared state', () => {
  const before = JSON.stringify(portuguese);
  const render = (anchor:string, marker:string) => buildLearnerPromptContext(view,base,
    undefined,undefined,offer(0,[marker,anchor.normalize('NFD')]));
  const a = render('celebração','private-a-tion');
  const b = render('qualidade','private-b-ity');
  assert.match(buildInstructions(a), /celebration → celebração/);
  assert.match(buildInstructions(b), /quality → qualidade/);
  assert.doesNotMatch(buildInstructions(a), /private-|qualidade/);
  assert.doesNotMatch(buildInstructions(b), /private-|celebração/);
  assert.deepEqual(render('celebração','another'),a);
  for (const p of englishToPortuguese) {
    const cue = render(p.portuguese,'private').goalUpdate!;
    assert.ok(cue.includes(p.caution ?? `${p.english} → ${p.portuguese}`));
    assert.deepEqual(packFor('pt').suggest('en','pt',p.english), p.pattern ? [p.portuguese] : []);
    assert.equal(cue.includes('English shortcut'), !!p.pattern);
  }
  assert.equal(JSON.stringify(portuguese),before);
});

test('saved onboarding goal takes precedence over either source of transfer', () => {
  const teaching = {languageCode:'pt',estimate:{level:'a1',source:'manual',confidence:1},
    onboarding:{languageCode:'pt',goals:['travel'],goalDetails:'order food',studyDetails:null,selfRatedLevel:null}} as const;
  const scope = {language:'pt',userId:'fixture',generation:'one'};
  const plan = {enabled:true,current:scope,nowMs:1,topicLemma:'qualidade',englishCue:'quality',
    snapshot:{...scope,asOfMs:1,constructions:[]}};
  const inputs = {...teaching,onboarding:{...teaching.onboarding,goals:['travel']}};
  assert.deepEqual(buildLearnerPromptContext(view,base,inputs,plan,offer(0)),
    buildLearnerPromptContext(view,base,inputs));
});

test('optional transfer yields to requests, goals, unsupported pairs and existing lessons',()=>{
  for(const change of [{nativeLanguage:'Spanish'},{targetLanguage:'Spanish'},
    {nativeLanguage:'French'},{targetLanguage:'Russian'},{userLevel:'c1'},
    {openRequest:'Just listen'},{goalUpdate:'Focus on ordering'}, {frontier:{...base.frontier,sessionRequest:'Free conversation'}}]){
    const ctx={...base,...change};
    assert.deepEqual(buildLearnerPromptContext(view,ctx,undefined,undefined,offer(0)),buildLearnerPromptContext(view,ctx));
  }
});

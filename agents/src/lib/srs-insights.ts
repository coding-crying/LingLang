// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type { SrsOutcome, SrsOutcomes, SrsSelection, SrsSelectionWord } from '../shared/srs-insights.js';
import { containsLexicalForm } from './lexical-grounding.js';
import { qualifyLegacyEvidence, type LegacyLexemeEvidence } from './legacy-evidence-qualification.js';
// LiveKit runs each room in its own job process (like trace.setSessionId).
// Freeze the authenticated dispatch snapshot once, before registering callbacks.
// An explicit false overrides the legacy env flag; that flag remains useful only
// to standalone synthetic writer harnesses without a live session.
let sessionEnabled: boolean | undefined;
export function setSrsInsightsSessionEnabled(enabled: boolean): void { sessionEnabled = enabled; }
export const srsInsightsEnabled = (): boolean => sessionEnabled ?? process.env.SRS_INSIGHTS_ENABLED === '1';
export function createSrsSelection(language:string,words:SrsSelectionWord[],delivered=false,selectedAt=new Date()):SrsSelection {
  return {version:1,selectionId:randomUUID(),selectedAt:selectedAt.toISOString(),language,words:words.map(w=>({...w})),delivered};
}
/** Only count explicit serialized vocabulary entries in the actual payload.
 * Coach packets are bounded: candidate lists may never reach the voice model. */
export function selectionForPayload(selection:SrsSelection,payload:string,path:SrsSelection['deliveryPath']):SrsSelection {
  const included=(w:SrsSelectionWord)=>payload.includes(`${w.lemma} (${w.translation??''})`);
  const candidates=[...selection.words,...(selection.omittedWords??[])];
  return {...selection,words:candidates.filter(included),omittedWords:candidates.filter(w=>!included(w)),deliveryPath:path};
}
export interface SrsWriteReceipt {
  lexemeId:string;lemma:string;form:string;language:string;quote:string;turnSeq:number|null;itemId:string|null;
  selected:boolean;selectionId:string|null;wasDue:boolean;persisted:boolean;grade:number|null;
  before:SrsOutcome['before'];after:SrsOutcome['after'];occurredAt:string;
  qualification:'independent'|'assisted'|'uncertain'|'grammar_error'|'exposure';
}
const emptySchedule=():SrsOutcome['before']=>({dueAt:null,stability:null,reps:null});
export function qualifySrsReceipt(receipt:SrsWriteReceipt,selected:SrsSelectionWord|undefined):SrsOutcome|null {
  if(!Number.isInteger(receipt.turnSeq)||!receipt.itemId||!receipt.quote?.trim()||!containsLexicalForm(receipt.quote,receipt.form,receipt.language))return null;
  const matched=!!selected && selected.lexemeId===receipt.lexemeId;
  const earnedDue=receipt.wasDue && Number(receipt.before.reps)>0 && !!receipt.before.dueAt && Date.parse(receipt.before.dueAt)<=Date.parse(receipt.occurredAt);
  const successfulWrite=receipt.persisted && Number(receipt.grade)>=2 && Number(receipt.grade)<=4 && Number(receipt.after.reps)>Number(receipt.before.reps);
  const kind:SrsOutcome['kind']=receipt.qualification==='independent' && successfulWrite
    ? earnedDue?'recalled':'used'
    : receipt.qualification==='exposure'||receipt.qualification==='assisted'?'practised':'uncertain';
  return {...receipt,version:1,id:`${receipt.turnSeq}:${receipt.itemId}:${receipt.lexemeId}`,turnSeq:receipt.turnSeq!,kind,reason:
    kind==='recalled'?'Active assessor accepted this due word; no supplied answer was detected. Not a mastery claim.':
    kind==='practised'?'Used with support or after the tutor supplied the word. Not independent recall.':
    kind==='used'?'Accepted use recorded; this was not an earned due review.':'Evidence is insufficient or includes an error; no recall credit displayed.',
    selected:matched,selectionId:matched?receipt.selectionId:null,wasDue:earnedDue,before:{...receipt.before},after:{...receipt.after}};
}
interface ObservedUpdate {
  lexemeId:string;lexemeIndex?:number;grade:number;before?:SrsOutcome['before'];after?:SrsOutcome['after'];occurredAt?:string;
}
export interface SrsOutcomeInput {
  language:string;nativeLanguage?:string;quote:string;turnSeq:number;itemId:string;sessionKey:string;
  selection:SrsSelection|null;lexemes:LegacyLexemeEvidence[];updates:ObservedUpdate[];tracking:string[];
  tutorRecentText?:string;singleTurn:boolean;sourceVerified:boolean;persistenceFailed?:boolean;
}
/** Observe active-writer outputs only. Never calls a model or writes learning state. */
export function buildSrsOutcomes(input:SrsOutcomeInput):SrsOutcomes {
  if(!srsInsightsEnabled()||!input.singleTurn||!input.sourceVerified||!input.quote?.trim())return {version:1,outcomes:[]};
  const outcomes:SrsOutcome[]=[];const seen=new Set<string>();
  input.lexemes.forEach((item,index)=>{
    if(item.language && item.language!==input.language)return;
    const form=item.form||item.lemma;
    if(!form||!containsLexicalForm(input.quote,form,input.language))return;
    const update=input.updates.find(u=>u.lexemeIndex===index);
    const lexemeId=update?.lexemeId??`${input.language}:${item.lemma.trim().toLowerCase()}:${(item.pos||'GENERAL').toUpperCase()}`;
    if(seen.has(lexemeId))return;seen.add(lexemeId);
    const qualified=qualifyLegacyEvidence(item,{learnerText:input.quote,tutorRecentText:input.tutorRecentText,targetIso:input.language,nativeIso:input.nativeLanguage});
    const persisted=!!update?.before && !!update.after && !!update.occurredAt && !input.persistenceFailed;
    const before=update?.before??emptySchedule();const after=persisted?update!.after!:emptySchedule();
    const qualification:SrsWriteReceipt['qualification']=input.persistenceFailed?'uncertain':
      item.grammarRule || item.performance==='wrong_use'?'grammar_error':
      qualified.action==='exposure' && input.tracking[index]==='exposed'?'exposure':
      item.performance==='scaffolded'||qualified.recycled?'assisted':
      qualified.action==='review' && input.tracking[index]==='tracked' && persisted?'independent':'uncertain';
    const selected=input.selection?.delivered ? input.selection.words.find(w=>w.lexemeId===lexemeId) : undefined;
    const receipt=qualifySrsReceipt({lexemeId,lemma:item.lemma,form,language:input.language,quote:input.quote,
      turnSeq:input.turnSeq,itemId:input.itemId,selected:!!selected,selectionId:input.selection?.selectionId??null,
      wasDue:!!before.dueAt&&Date.parse(before.dueAt)<=Date.parse(update?.occurredAt??''),persisted,grade:persisted?update!.grade:null,
      before,after,occurredAt:update?.occurredAt??new Date().toISOString(),qualification},selected);
    if(receipt)outcomes.push({...receipt,id:`${input.sessionKey}:${receipt.id}`});
  });
  return {version:1,outcomes};
}

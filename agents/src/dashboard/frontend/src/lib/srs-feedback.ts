// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type { SrsOutcome, SrsSelection } from '../../../../shared/srs-insights.js';
import { containsLexicalForm } from '../../../../lib/lexical-grounding.js';

export interface SrsEvidence {
  outcome: SrsOutcome;
  label: 'Recalled' | 'Practised';
  animate: boolean;
}
export interface SrsTranscriptIdentity {
  sessionId: string | null;
  itemId: string | null;
  turnSeq: number | null;
  text: string;
}
export interface SrsFeedbackState {
  sessionId: string | null;
  sessionStartedAt: number;
  selection: SrsSelection | null;
  selections: Record<string, SrsSelection>;
  evidenceByItem: Record<string, SrsEvidence[]>;
  pending: SrsOutcome[];
  outcomes: SrsOutcome[];
  transcripts: Record<string, SrsTranscriptIdentity>;
  seenIds: string[];
  liveIds: string[];
  mountTs: number;
}
export const createSrsFeedbackState = (mountTs = Date.now(), sessionId: string | null = null): SrsFeedbackState => ({
  sessionId, sessionStartedAt: 0, selection: null, selections: {}, evidenceByItem: {},
  pending: [], outcomes: [], transcripts: {}, seenIds: [], liveIds: [], mountTs,
});
const sameQuote = (quote: string, text: string) => quote.trim().normalize('NFC') === text.trim().normalize('NFC');
const itemKey = (itemId: string) => `user-item-${itemId}`;
/** Source offsets, never substring highlights inside a different word. */
export function srsFormSpans(text:string,form:string,language='en'): {start:number;end:number}[] {
  if(!form)return [];
  const escaped=form.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  let boundaries:Set<number>|null=null;
  if(/\p{Script=Han}/u.test(form)) {
    try {
      boundaries=new Set<number>();
      for(const part of new Intl.Segmenter(language==='en'?'zh':language,{granularity:'word'}).segment(text)) {
        if(part.isWordLike){boundaries.add(part.index);boundaries.add(part.index+part.segment.length);}
      }
    } catch {return [];}
  }
  const spans:{start:number;end:number}[]=[];
  for(const match of text.matchAll(new RegExp(escaped,'giu'))) {
    const start=match.index,end=start+match[0].length;
    const previous=Array.from(text.slice(0,start)).pop()??'',next=Array.from(text.slice(end))[0]??'';
    if(boundaries ? boundaries.has(start)&&boundaries.has(end) : !/[\p{L}\p{M}\p{N}_]/u.test(previous)&&!/[\p{L}\p{M}\p{N}_]/u.test(next))spans.push({start,end});
  }
  return spans;
}
const validDate = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
function isSnapshot(v: unknown): boolean {
  return object(v) && (v.dueAt === null || validDate(v.dueAt)) &&
    (v.stability === null || (typeof v.stability === 'number' && Number.isFinite(v.stability) && v.stability >= 0)) &&
    (v.reps === null || (Number.isInteger(v.reps) && Number(v.reps) >= 0));
}
function isOutcome(value: unknown): value is SrsOutcome {
  if (!object(value)) return false;
  return value.version === 1 && ['id','lemma','form','quote','language','lexemeId','reason'].every(k=>typeof value[k] === 'string') &&
    typeof value.itemId === 'string' && value.itemId.length > 0 && Number.isInteger(value.turnSeq) && Number(value.turnSeq) >= 0 &&
    isSnapshot(value.before) && isSnapshot(value.after) && validDate(value.occurredAt) &&
    (value.grade === null || (Number.isInteger(value.grade) && Number(value.grade) >= 1 && Number(value.grade) <= 4)) &&
    ['recalled','practised','used','uncertain','needs_practice'].includes(String(value.kind)) &&
    typeof value.persisted === 'boolean' && typeof value.wasDue === 'boolean' && typeof value.selected === 'boolean';
}
function isSelection(value: unknown): value is SrsSelection {
  if (!object(value) || value.version !== 1 || typeof value.selectionId !== 'string' || !validDate(value.selectedAt) || typeof value.delivered !== 'boolean' || !Array.isArray(value.words)) return false;
  const validWord = (w: unknown) => object(w) && typeof w.lemma === 'string' && typeof w.reason === 'string' &&
    (w.translation === null || typeof w.translation === 'string') && (w.dueAt === null || validDate(w.dueAt)) &&
    (w.stability === null || (typeof w.stability === 'number' && Number.isFinite(w.stability)));
  return value.words.every(validWord) && (value.omittedWords === undefined || (Array.isArray(value.omittedWords) && value.omittedWords.every(validWord)));
}
function isGrounded(outcome: SrsOutcome, transcript: SrsTranscriptIdentity, state: SrsFeedbackState): boolean {
  if (transcript.sessionId !== state.sessionId || outcome.turnSeq !== transcript.turnSeq || outcome.itemId !== transcript.itemId || !sameQuote(outcome.quote, transcript.text)) return false;
  try { if (!containsLexicalForm(outcome.quote, outcome.form, outcome.language)) return false; } catch { return false; }
  if (outcome.kind === 'recalled') {
    const {before,after}=outcome;
    if (!outcome.persisted || !outcome.wasDue || !Number.isInteger(outcome.grade) || Number(outcome.grade)<2 || Number(outcome.grade)>4 ||
      !Number.isInteger(before.reps) || Number(before.reps)<=0 || !Number.isInteger(after.reps) || Number(after.reps)<=Number(before.reps) ||
      !validDate(before.dueAt) || Date.parse(before.dueAt)>Date.parse(outcome.occurredAt) || !validDate(after.dueAt)) return false;
    // A spontaneous due-word recall is useful even if not selected. If selected,
    // verify against THAT delivered snapshot, not a later refreshed queue.
    if (outcome.selected) {
      const selection=outcome.selectionId ? state.selections[outcome.selectionId] : null;
      return !!selection?.delivered && selection.words.some(w=>w.lexemeId===outcome.lexemeId && w.reason==='due_review');
    }
    return true;
  }
  return outcome.kind === 'practised';
}
function addOutcome(state: SrsFeedbackState, outcome: SrsOutcome, transcript: SrsTranscriptIdentity): SrsFeedbackState {
  if (state.seenIds.includes(outcome.id) || !isGrounded(outcome, transcript, state)) return state;
  const key=itemKey(outcome.itemId!);
  // Duplicate receipts for the same word in one turn are one learning moment.
  if ((state.evidenceByItem[key] ?? []).some(e=>e.outcome.lexemeId===outcome.lexemeId)) return {...state,seenIds:[...state.seenIds,outcome.id]};
  const evidence: SrsEvidence={outcome,label:outcome.kind==='recalled'?'Recalled':'Practised',animate:state.liveIds.includes(outcome.id)};
  return {...state,seenIds:[...state.seenIds,outcome.id],evidenceByItem:{...state.evidenceByItem,[key]:[...(state.evidenceByItem[key]??[]),evidence]}};
}
function resolvePending(state: SrsFeedbackState): SrsFeedbackState {
  let next=state;
  for (const outcome of state.pending) {
    const transcript=outcome.itemId ? next.transcripts[outcome.itemId] : undefined;
    if (transcript) next=addOutcome(next,outcome,transcript);
  }
  return {...next,pending:next.pending.filter(o=>!next.seenIds.includes(o.id))};
}
/** Read-only observations. Malformed, legacy and cross-session records fail neutral. */
export function applySrsEvent(state: SrsFeedbackState, evt: {type:string;ts:number;sessionId?:string;data:unknown}, transcript?:SrsTranscriptIdentity): SrsFeedbackState {
  if (evt.type === 'session.start') {
    if (!evt.sessionId) return state;
    if (state.sessionId===evt.sessionId && evt.ts<=state.sessionStartedAt) return state;
    return {...createSrsFeedbackState(state.mountTs,evt.sessionId),sessionStartedAt:evt.ts};
  }
  if (evt.type === 'srs.animation.end') {
    return {...state,liveIds:[],evidenceByItem:Object.fromEntries(Object.entries(state.evidenceByItem).map(([key,items])=>[key,items.map(e=>({...e,animate:false}))]))};
  }
  if (!evt.sessionId || (state.sessionId && evt.sessionId!==state.sessionId)) return state;
  if (evt.type==='srs.selection') {
    if(!isSelection(evt.data))return state;
    const value=evt.data;
    const existing=state.selections[value.selectionId];
    // A late undelivered record must not downgrade an acknowledged delivery.
    const selection=existing?.delivered && !value.delivered ? existing : value;
    return resolvePending({...state,sessionId:evt.sessionId,
      selection:!state.selection || Date.parse(selection.selectedAt)>=Date.parse(state.selection.selectedAt)?selection:state.selection,
      selections:{...state.selections,[selection.selectionId]:selection}});
  }
  if(evt.type==='srs.outcomes') {
    if(!object(evt.data)||evt.data.version!==1||!Array.isArray(evt.data.outcomes))return state;
    let next={...state,sessionId:evt.sessionId};
    for(const outcome of evt.data.outcomes) {
      if(!isOutcome(outcome)||next.outcomes.some(o=>o.id===outcome.id))continue;
      const live=evt.ts>=state.mountTs && Date.parse(outcome.occurredAt)>=state.mountTs;
      next={...next,outcomes:[...next.outcomes,outcome],pending:[...next.pending,outcome],liveIds:live?[...next.liveIds,outcome.id]:next.liveIds};
    }
    return resolvePending(next);
  }
  if(evt.type==='user.transcript.rejected' && object(evt.data) && typeof evt.data.itemId==='string') {
    const id=evt.data.itemId;const evidenceByItem={...state.evidenceByItem}; delete evidenceByItem[itemKey(id)];
    const transcripts={...state.transcripts};delete transcripts[id];
    return {...state,evidenceByItem,transcripts,pending:state.pending.filter(o=>o.itemId!==id)};
  }
  if(evt.type==='user.transcript' && transcript?.itemId && transcript.sessionId===evt.sessionId) {
    const existing=state.transcripts[transcript.itemId];
    if(existing && existing.turnSeq===transcript.turnSeq && existing.text===transcript.text)return state;
    const key=itemKey(transcript.itemId);
    const retained=(state.evidenceByItem[key]??[]).filter(e=>e.outcome.turnSeq===transcript.turnSeq && sameQuote(e.outcome.quote,transcript.text));
    const evidenceByItem={...state.evidenceByItem};
    if(retained.length) evidenceByItem[key]=retained; else delete evidenceByItem[key];
    return resolvePending({...state,sessionId:evt.sessionId,evidenceByItem,transcripts:{...state.transcripts,[transcript.itemId]:transcript}});
  }
  return state;
}
export function isScheduleChange(outcome:SrsOutcome):boolean {return outcome.persisted && outcome.before.dueAt!==outcome.after.dueAt;}

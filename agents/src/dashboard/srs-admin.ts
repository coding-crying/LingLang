// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type {Request,Response} from 'express';
import {readRecentEvents,type AgentEvent} from '../lib/trace.js';
const allowed=new Set(['session.start','srs.selection','srs.outcomes','user.transcript','user.transcript.rejected']);
/** Explicit admin gate; never relax the learner's session-scoped SSE endpoint. */
export function createSrsAdminHandler(read:()=>AgentEvent[]=()=>readRecentEvents(1024*1024)) {
  return (req:Request,res:Response)=>{
    if((req as Request & {user?:{id:string;isAdmin?:boolean}}).user?.isAdmin!==true)return res.status(403).json({error:'Forbidden'});
    res.setHeader('Cache-Control','no-store');
    const sessions=new Map<string,{sessionId:string;startedAt:number|null;lastAt:number;events:AgentEvent[]}>();
    for(const event of read()) {
      if(!event||typeof event.sessionId!=='string'||!Number.isFinite(event.ts)||!allowed.has(event.type))continue;
      let session=sessions.get(event.sessionId);
      if(!session||event.type==='session.start')session={sessionId:event.sessionId,startedAt:event.type==='session.start'?event.ts:null,lastAt:event.ts,events:[]};
      session.events.push(event);session.lastAt=event.ts;sessions.set(event.sessionId,session);
    }
    const recent=[...sessions.values()].filter(s=>s.events.some(e=>e.type==='srs.selection'||e.type==='srs.outcomes')).sort((a,b)=>b.lastAt-a.lastAt).slice(0,20);
    return res.json({sessions:recent,coverage:'Recent event-file window only (up to 1 MiB / 20 sessions). Not a complete or durable history.'});
  };
}

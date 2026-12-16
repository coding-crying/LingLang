// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import {useEffect,useMemo,useState} from 'react';
import {apiFetch} from '../lib/api';
import {applyStreamEvent,initialConversationState,type RawStreamEvent} from '../hooks/useConversationStream';
import {createSrsFeedbackState} from '../lib/srs-feedback';
import {SrsAdminInspector} from '../tabs/VoiceTab';
interface Session {sessionId:string;startedAt:number|null;lastAt:number;events:RawStreamEvent[]}
export default function AdminSrsPanel() {
  const [sessions,setSessions]=useState<Session[]>([]),[sessionId,setSessionId]=useState(''),[snapshotId,setSnapshotId]=useState('');
  const [coverage,setCoverage]=useState(''),[error,setError]=useState('');
  useEffect(()=>{
    let cancelled=false,busy=false;
    async function load(){if(busy)return;busy=true;try{const response=await apiFetch('/api/admin/srs-insights');if(!response.ok)throw new Error(response.status===403?'Admin access required.':`SRS observations unavailable (${response.status}).`);const data=await response.json();if(!cancelled){setSessions(data.sessions??[]);setCoverage(data.coverage??'');setError('');}}catch(e){if(!cancelled)setError(String(e));}finally{busy=false;}}
    void load();const timer=window.setInterval(load,3000);return()=>{cancelled=true;window.clearInterval(timer);};
  },[]);
  const selected=sessions.find(s=>s.sessionId===sessionId)??sessions[0];
  const state=useMemo(()=>selected?.events.reduce(applyStreamEvent,{...initialConversationState,srs:createSrsFeedbackState(Date.now(),selected.sessionId)})??initialConversationState,[selected]);
  const snapshots=Object.values(state.srs.selections);
  const snapshot=state.srs.selections[snapshotId]??state.srs.selection;
  return <section className="dbg-section srs-admin-browser" aria-label="SRS process inspector">
    <h2>SRS process</h2>
    <p>Read-only selection and review evidence across learners. Submission is not proof of teaching or durable recall.</p>
    {error&&<p role="alert">{error}</p>}
    {!error&&!selected&&<p>No recent SRS observations. Instrumentation is off by default; older reviews are not reconstructed.</p>}
    {!!selected&&<>
      <label>Conversation <select aria-label="SRS conversation" value={selected.sessionId} onChange={e=>{setSessionId(e.target.value);setSnapshotId('');}}>{sessions.map(s=><option key={s.sessionId} value={s.sessionId}>{s.sessionId} · {new Date(s.lastAt).toLocaleString()}</option>)}</select></label>
      {!!snapshots.length&&<label>Selection snapshot <select aria-label="SRS selection snapshot" value={snapshot?.selectionId??''} onChange={e=>setSnapshotId(e.target.value)}>{snapshots.map(s=><option key={s.selectionId} value={s.selectionId}>{new Date(s.selectedAt).toLocaleString()} · {s.deliveryPath??'pending'} · {s.words.length} words</option>)}</select></label>}
      <SrsAdminInspector key={selected.sessionId} selection={snapshot} outcomes={state.srs.outcomes} evidence={state.srs.evidenceByItem}/>
    </>}
    <small>{coverage}</small>
  </section>;
}

import { useEffect, useState } from 'react';
import { apiEventSource } from '../lib/api';

type Event = { id?: string; ts: number; sessionId: string; type: string; data: Record<string, unknown> };
const visible = new Set(['agent.collaboration', 'user.transcript', 'agent.reply', 'trace.gap']);
export function appendCollaboration(events: Event[], event: Event, sessionId: string): Event[] {
  if (!event || event.sessionId !== sessionId || !visible.has(event.type) || !event.data) return events;
  if (event.id && events.some((e) => e.id === event.id)) return events;
  return [...events, event].slice(-200);
}

/** An event ledger, not arrival-order turn inference: late agent results keep
 * their invocation IDs. A submitted context packet is not proof of model use. */
export default function CollaborationTrace({ sessionId }: { sessionId: string | null }) {
  const [events, setEvents] = useState<Event[]>([]);
  const [status, setStatus] = useState('Waiting for a session');
  useEffect(() => {
    setEvents([]);
    if (!sessionId) { setStatus('Waiting for a session'); return; }
    let current = true;
    setStatus('Connecting');
    const stream = apiEventSource(`/api/events?sessionId=${encodeURIComponent(sessionId)}`);
    stream.onopen = () => { if (current) setStatus('Live'); };
    stream.onerror = () => { if (current) setStatus('Disconnected or unauthorized — reconnecting'); };
    stream.onmessage = (message) => {
      if (!current) return;
      try {
        const event = JSON.parse(message.data) as Event;
        setEvents((previous) => appendCollaboration(previous, event, sessionId));
      } catch { setStatus('Invalid trace record'); }
    };
    return () => { current = false; stream.close(); };
  }, [sessionId]);
  return <section className="dbg-panel" aria-label="Agent collaboration">
    <div className="dbg-panel-header"><h2>Agent collaboration</h2><span role="status">{status}</span></div>
    <div className="dbg-body">
      <p className="dbg-sub-note">Conversation → processor findings → planner guidance → tutor context. Public model outputs only; hidden reasoning is unavailable. Queued, cached and submitted are distinct. Submission does not prove the tutor followed guidance.</p>
      <div className="dbg-meta">{sessionId ?? 'No active session'} · last 200 events · long fields disclose truncation</div>
      {!events.length && <p>No collaboration events received in this view yet.</p>}
      <div style={{ maxHeight: '65vh', overflow: 'auto' }}>
        {events.map((event, index) => <details key={event.id ?? `${event.ts}-${index}`} className="dbg-section">
          <summary>{event.type === 'trace.gap' ? '⚠ Trace history incomplete' : `${String(event.data.agent ?? event.type)} · ${String(event.data.stage ?? 'output')}`} {typeof event.data.runId === 'string' && <code>{event.data.runId}</code>}</summary>
          <pre className="dbg-pre" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(event.data, null, 2)}</pre>
        </details>)}
      </div>
    </div>
  </section>;
}

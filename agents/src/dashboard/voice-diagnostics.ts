import { Router } from 'express';

const STAGES = new Set([
  'microphone', 'microphone-ready', 'microphone-failed', 'microphone-timeout',
  'token', 'token-ready', 'token-failed', 'token-timeout',
  'room', 'room-connected', 'room-failed', 'room-disconnected', 'room-timeout',
  'tutor', 'tutor-timeout', 'tutor-recovering', 'tutor-recovery-dispatched', 'tutor-recovery-failed',
  'ready', 'audio-published', 'failed', 'ended',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
interface ConnectionDiagnostic { userId: string; attemptId: string; stage: string }

/** Operational stages only, never raw errors/URLs/tokens/transcripts/audio.
 * Authentication determines ownership; telemetry is not authoritative usage. */
export function createVoiceDiagnosticsRouter(
  record: (event: ConnectionDiagnostic) => void = event => {
    console.log(JSON.stringify({ type: 'voice.connection', at: new Date().toISOString(), ...event }));
  },
): Router {
  const router = Router();
  const budget = new Map<string, { count: number; until: number }>();
  router.post('/', (req, res) => {
    const userId = (req as typeof req & { user?: { id: string } }).user?.id;
    if (!userId) { res.status(401).json({ error: 'Authentication required' }); return; }
    const body = req.body;
    if (!body || Array.isArray(body) || typeof body !== 'object'
      || Object.keys(body).length !== 2 || typeof body.attemptId !== 'string'
      || !UUID.test(body.attemptId) || !STAGES.has(body.stage)) {
      res.status(400).json({ error: 'Invalid connection diagnostic' }); return;
    }
    const now = Date.now();
    for (const [key, value] of budget) if (value.until <= now) budget.delete(key);
    if (!budget.has(userId) && budget.size >= 2048) { res.sendStatus(429); return; }
    const entry = budget.get(userId) ?? { count: 0, until: now + 60_000 };
    if (entry.count >= 60) { res.sendStatus(429); return; }
    entry.count++;
    budget.set(userId, entry);
    record({ userId, attemptId: body.attemptId, stage: body.stage });
    res.sendStatus(204);
  });
  return router;
}

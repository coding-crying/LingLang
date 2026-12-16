import { Router } from 'express';
import type { TelemetryIdMode } from './config.js';
import { pseudonymousUid, sanitizeEvent } from './events.js';
import type { StoredEvent } from './events.js';
import type { TelemetryStore } from './store.js';

export interface TelemetryRouterOptions {
  enabled: boolean;
  idMode: TelemetryIdMode;
  secret?: string;
  store: TelemetryStore;
  now?: () => number;
}

const MAX_BATCH = 50;
const PER_MINUTE = 120;

/**
 * Mounted behind the blanket session auth, like /api/voice/diagnostics. Authentication only
 * decides which pseudonymous key (if any) an event carries; the client never names a user.
 * When disabled nothing is stored and the client is told so by /config.
 */
export function createTelemetryRouter(opts: TelemetryRouterOptions): Router {
  const router = Router();
  const now = opts.now ?? Date.now;
  const budget = new Map<string, { count: number; until: number }>();

  router.get('/config', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ enabled: opts.enabled });
  });

  router.post('/', async (req, res) => {
    const userId = (req as typeof req & { user?: { id: string } }).user?.id;
    if (!userId) { res.status(401).json({ error: 'Authentication required' }); return; }
    if (!opts.enabled) { res.sendStatus(204); return; }
    const body = req.body as { events?: unknown; build?: unknown } | undefined;
    if (!body || typeof body !== 'object' || !Array.isArray(body.events) || body.events.length > MAX_BATCH) {
      res.status(400).json({ error: 'Invalid telemetry batch' }); return;
    }
    const t = now();
    for (const [key, value] of budget) if (value.until <= t) budget.delete(key);
    if (!budget.has(userId) && budget.size >= 2048) { res.sendStatus(429); return; }
    const entry = budget.get(userId) ?? { count: 0, until: t + 60_000 };
    if (entry.count + body.events.length > PER_MINUTE) { res.sendStatus(429); return; }
    entry.count += body.events.length;
    budget.set(userId, entry);

    const uid = opts.idMode === 'hashed' ? pseudonymousUid(userId, opts.secret ?? '') : null;
    const accepted: StoredEvent[] = [];
    for (const raw of body.events) {
      const event = sanitizeEvent(typeof raw === 'object' && raw ? { ...(raw as object), build: body.build } : raw, { uid, now: t });
      if (event) accepted.push(event);
    }
    try {
      await opts.store.insertMany(accepted);
    } catch {
      // Telemetry must never turn into a user-facing error.
    }
    res.sendStatus(204);
  });

  return router;
}

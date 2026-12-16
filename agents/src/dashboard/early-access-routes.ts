// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type { Express, Request } from 'express';
import { earlyAccessStatus, earlyAccessStore, type EarlyAccessStore } from '../lib/early-access.js';
function owner(req: Request): string | undefined {
  return (req as Request & { user?: { id: string } }).user?.id;
}
export function installEarlyAccessRoutes(app: Express, store: EarlyAccessStore = earlyAccessStore, env: Record<string, string | undefined> = process.env): void {
  app.get('/api/me/early-access', async (req, res) => {
    const userId = owner(req);
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    res.setHeader('Cache-Control', 'no-store');
    try { res.json(earlyAccessStatus(await store.getEnabled(userId), env)); }
    catch { res.status(503).json({ error: 'Early access settings are temporarily unavailable. Please retry.' }); }
  });
  app.put('/api/me/early-access', async (req, res) => {
    const userId = owner(req);
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    res.setHeader('Cache-Control', 'no-store');
    if (!req.body || typeof req.body.enabled !== 'boolean' || Object.keys(req.body).some(key => key !== 'enabled')) {
      return res.status(400).json({ error: 'Send only enabled: true or false' });
    }
    try {
      await store.setEnabled(userId, req.body.enabled);
      // Read persisted truth; never acknowledge a write based only on the request.
      res.json(earlyAccessStatus(await store.getEnabled(userId), env));
    } catch { res.status(503).json({ error: 'Could not save early access settings. Please retry.' }); }
  });
}

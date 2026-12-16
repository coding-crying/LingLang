// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type { Express, Request } from 'express';
import {
  QWEN_REALTIME_READY_ENV,
  qwenRealtimeStatus,
  readUserQwenRealtimeEnabled,
  writeUserQwenRealtimeEnabled,
} from '../lib/qwen-realtime-preference.js';

export { QWEN_REALTIME_READY_ENV } from '../lib/qwen-realtime-preference.js';

export interface QwenRealtimePreferenceStore {
  getEnabled(userId: string): Promise<boolean>;
  setEnabled(userId: string, enabled: boolean): Promise<void>;
}

const defaultStore: QwenRealtimePreferenceStore = {
  getEnabled: readUserQwenRealtimeEnabled,
  setEnabled: writeUserQwenRealtimeEnabled,
};

function authedUserId(req: Request): string | null {
  return (req as Request & { user?: { id: string } }).user?.id ?? null;
}

function canAccessQwenPreference(req: Request, targetUserId: string): boolean {
  const requester = authedUserId(req);
  return requester === 'will' && targetUserId === 'will';
}

export function installQwenRealtimeRoutes(
  app: Express,
  store: QwenRealtimePreferenceStore = defaultStore,
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): void {
  app.get('/api/users/:userId/qwen-realtime', async (req, res) => {
    const requester = authedUserId(req);
    if (!requester) return res.status(401).json({ error: 'Authentication required' });
    const userId = String(req.params.userId ?? '');
    if (!canAccessQwenPreference(req, userId)) return res.status(403).json({ error: 'Forbidden' });
    try {
      const enabled = await store.getEnabled(userId);
      res.json(qwenRealtimeStatus(userId, enabled, env));
    } catch (error) {
      res.status(500).json({ error: String(error) });
    }
  });

  app.put('/api/users/:userId/qwen-realtime', async (req, res) => {
    const requester = authedUserId(req);
    if (!requester) return res.status(401).json({ error: 'Authentication required' });
    const userId = String(req.params.userId ?? '');
    if (!canAccessQwenPreference(req, userId)) return res.status(403).json({ error: 'Forbidden' });
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be boolean' });
    }
    const status = qwenRealtimeStatus(userId, enabled, env);
    if (enabled && !status.canEnable) {
      return res.status(409).json({ error: status.helper, ...status });
    }
    try {
      await store.setEnabled(userId, enabled);
      res.json(qwenRealtimeStatus(userId, enabled, env));
    } catch (error) {
      res.status(500).json({ error: String(error) });
    }
  });
}

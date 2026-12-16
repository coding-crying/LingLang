// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type { Express } from 'express';
import { type PortugueseVarietyStore, portugueseVarietyStore } from '../lib/portuguese-variety.js';
import { isPortugueseVariety } from '../shared/portuguese-variety.js';

export function installPortugueseVarietyRoutes(
  app: Express,
  store: PortugueseVarietyStore = portugueseVarietyStore,
) {
  const path = '/api/me/portuguese-variety';
  app.get(path, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!req.user?.id) return res.status(401).json({ error: 'Authentication required' });
    try {
      return res.json({ variety: await store.get(req.user.id), appliesTo: 'next-conversation' });
    } catch {
      return res.status(503).json({ error: 'Portuguese settings unavailable. Please retry.' });
    }
  });
  app.put(path, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!req.user?.id) return res.status(401).json({ error: 'Authentication required' });
    if (!req.body || Object.keys(req.body).length !== 1 || !isPortugueseVariety(req.body.variety))
      return res.status(400).json({ error: 'Choose pt-PT or pt-BR.' });
    try {
      await store.set(req.user.id, req.body.variety);
      return res.json({ variety: await store.get(req.user.id), appliesTo: 'next-conversation' });
    } catch {
      return res.status(503).json({ error: 'Could not save Portuguese settings. Please retry.' });
    }
  });
}

// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type { EarlyAccessStatus, SessionFeatures } from '../shared/early-access.js';
import { stableSessionFeatures } from '../shared/early-access.js';
type Env = Record<string, string | undefined>;
export interface EarlyAccessStore {
  getEnabled(userId: string): Promise<boolean>;
  setEnabled(userId: string, enabled: boolean): Promise<void>;
}
export function srsBetaAvailable(env: Env = process.env): boolean {
  return env.LINGLANG_SRS_BETA_READY === 'true' && !!env.LINGLANG_BETA_AGENT_NAME?.trim();
}
export function earlyAccessStatus(enabled: boolean, env: Env = process.env): EarlyAccessStatus {
  const available = srsBetaAvailable(env);
  return { enabled, appliesTo: 'next-conversation', features: [{
    id: 'srs-feedback', title: 'SRS feedback & animations',
    description: 'See words selected for review, grounded practice and recall feedback, and review details. Does not change scoring or your voice model.',
    available, enabled: enabled && available,
  }] };
}
export function resolveSessionFeatures(userId: string, enabled: boolean, env: Env = process.env): SessionFeatures {
  return { ...stableSessionFeatures(userId), srsFeedback: enabled && srsBetaAvailable(env) };
}
/** A separate table avoids overwriting speech-provider secrets/preferences. */
export const earlyAccessStore: EarlyAccessStore = {
  async getEnabled(userId) {
    const { db } = await import('../db/index.js');
    const { sql } = await import('drizzle-orm');
    const rows = await db.execute(sql`SELECT beta_enabled FROM user_feature_preferences WHERE user_id = ${userId}`);
    return rows[0]?.beta_enabled === true;
  },
  async setEnabled(userId, enabled) {
    const { db } = await import('../db/index.js');
    const { sql } = await import('drizzle-orm');
    await db.execute(sql`INSERT INTO user_feature_preferences (user_id, beta_enabled) VALUES (${userId}, ${enabled})
      ON CONFLICT (user_id) DO UPDATE SET beta_enabled = EXCLUDED.beta_enabled, updated_at = now()`);
  },
};

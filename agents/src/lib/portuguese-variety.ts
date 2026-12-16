// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { type PortugueseVariety, isPortugueseVariety } from '../shared/portuguese-variety.js';

export interface PortugueseVarietyStore {
  get(userId: string): Promise<PortugueseVariety>;
  set(userId: string, variety: PortugueseVariety): Promise<void>;
}
/** Explicit pt-scoped preference, outside inferred-persona fields. Never changes SRS keys. */
export const portugueseVarietyStore: PortugueseVarietyStore = {
  async get(userId) {
    const { db } = await import('../db/index.js');
    const { sql } = await import('drizzle-orm');
    const rows = await db.execute(
      sql`SELECT explicit_preferences->>'portugueseVariety' AS variety FROM user_persona WHERE user_id=${userId} AND language_code='pt'`,
    );
    return isPortugueseVariety(rows[0]?.variety) ? rows[0].variety : 'pt-PT';
  },
  async set(userId, variety) {
    const { db } = await import('../db/index.js');
    const { sql } = await import('drizzle-orm');
    await db.execute(sql`INSERT INTO user_persona (user_id,language_code,explicit_preferences)
      VALUES (${userId},'pt',jsonb_build_object('portugueseVariety',${variety}::text))
      ON CONFLICT (user_id,language_code) DO UPDATE
      SET explicit_preferences=COALESCE(user_persona.explicit_preferences,'{}'::jsonb) || EXCLUDED.explicit_preferences,updated_at=now()`);
  },
};

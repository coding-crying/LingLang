// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { type SQL, sql } from 'drizzle-orm';

/** Read only the existence of confirmation, not potentially large research evidence.
 * No-book history cannot stand in for this source's experience intake. Recheck
 * current source ownership/language, including after a retry or source change.
 */
export async function getMaterialResearchIntake(
  userId: string,
  sourceIds: string[],
  execute: (query: SQL) => Promise<readonly Record<string, unknown>[]> = async (query) => {
    const { db } = await import('../db/index.js');
    return db.execute(query);
  },
): Promise<Map<string, { confirmed: boolean }>> {
  if (!sourceIds.length) return new Map();
  const rows = await execute(sql`
    SELECT s.id, bool_or(r.status = 'confirmed') AS confirmed
    FROM content_sources s JOIN course_research r ON r.source_id = s.id
      AND r.user_id = ${userId} AND r.language = s.language
    WHERE s.owner_id = ${userId}
      AND s.id IN (${sql.join(
        sourceIds.map((id) => sql`${id}`),
        sql`, `,
      )})
    GROUP BY s.id`);
  return new Map(rows.map((row) => [String(row.id), { confirmed: row.confirmed === true }]));
}

/** Intake is optional. This is neither mastery nor a reconciled legacy profile.
 * Explicit empty research confirmations count; queued/ready/failed work does not.
 */
export function materialReadiness(
  profileStatus: string | undefined,
  research?: { confirmed: boolean },
) {
  const experienceIntake = research?.confirmed
    ? 'course_research'
    : profileStatus === 'complete' || profileStatus === 'skipped'
      ? 'legacy_profile'
      : 'optional';
  return {
    experienceIntake,
    needsProfile: experienceIntake === 'optional',
    hasCourseResearch: !!research,
  };
}

import {
  type FeedbackInput,
  type FeedbackSnapshot,
  feedbackSnapshot,
} from '../shared/tutor-feedback.js';

export interface TutorFeedbackStore {
  get(userId: string, language: string): Promise<FeedbackSnapshot>;
  set(userId: string, language: string, value: FeedbackInput): Promise<void>;
  notify(userId: string, language: string): Promise<'sent' | 'no_session' | 'unavailable'>;
}
export const tutorFeedbackStore: TutorFeedbackStore = {
  async get(userId, language) {
    const { db } = await import('../db/index.js');
    const { sql } = await import('drizzle-orm');
    const rows = await db.execute(
      sql`SELECT language_code AS "languageCode", explicit_preferences AS "explicitPreferences", inferred_preferences AS "inferredPreferences" FROM user_persona WHERE user_id=${userId} AND language_code IN (${language},'all')`,
    );
    return feedbackSnapshot(Array.from(rows) as any, language);
  },
  async set(userId, language, input) {
    const { db } = await import('../db/index.js');
    const { sql } = await import('drizzle-orm');
    const updates = {
      ...input.preferences,
      ...(input.usefulness !== undefined
        ? { feedbackReview: { usefulness: input.usefulness, at: new Date().toISOString() } }
        : {}),
    };
    // Atomic JSON patch: preserve variety, voice, global choices, inferred state and unrelated feedback.
    await db.execute(sql`INSERT INTO user_persona (user_id,language_code,explicit_preferences,source)
      VALUES (${userId},${language},${JSON.stringify(updates)}::jsonb,'ui')
      ON CONFLICT (user_id,language_code) DO UPDATE SET
        explicit_preferences=(COALESCE(user_persona.explicit_preferences,'{}'::jsonb) - ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(input.reset)}::jsonb))) || EXCLUDED.explicit_preferences,
        updated_at=now()`);
    const { invalidateLearnerView } = await import('./learner-view.js');
    invalidateLearnerView(userId, language);
  },
  async notify(userId, language) {
    const { RoomServiceClient, DataPacket_Kind } = await import('livekit-server-sdk');
    const client = new RoomServiceClient(
      process.env.LIVEKIT_URL!,
      process.env.LIVEKIT_API_KEY!,
      process.env.LIVEKIT_API_SECRET!,
    );
    const ownNames = ['cloud', 'local'].map((mode) => `linglang-${userId}-${mode}`);
    const rooms = (await client.listRooms(ownNames)).filter((room) => room.numParticipants > 0);
    if (!rooms.length) return 'no_session';
    // Notification carries no instructions. Worker re-reads its own DB-owned preferences.
    const data = new TextEncoder().encode(JSON.stringify({ userId, language }));
    await Promise.all(
      rooms.map((room) =>
        client.sendData(room.name, data, DataPacket_Kind.RELIABLE, { topic: 'linglang.feedback' }),
      ),
    );
    return 'sent';
  },
};

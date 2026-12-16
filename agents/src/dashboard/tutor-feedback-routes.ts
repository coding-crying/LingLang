import type { Express } from 'express';
import { isSupportedTargetLanguage } from '../lib/language-selection.js';
import { type TutorFeedbackStore, tutorFeedbackStore } from '../lib/tutor-feedback.js';
import { validateFeedback } from '../shared/tutor-feedback.js';

export function installTutorFeedbackRoutes(
  app: Express,
  store: TutorFeedbackStore = tutorFeedbackStore,
) {
  for (const method of ['get', 'put'] as const)
    app[method]('/api/me/tutor-feedback', async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const userId = (req as any).user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Sign in required' });
        return;
      }
      const language = req.query.language;
      if (
        typeof language !== 'string' ||
        !/^[a-z]{2,3}$/.test(language) ||
        !isSupportedTargetLanguage(language)
      ) {
        res.status(400).json({ error: 'Choose a supported learning language' });
        return;
      }
      let value;
      if (method === 'put') {
        try {
          value = validateFeedback(req.body);
        } catch (e) {
          res.status(400).json({ error: e instanceof Error ? e.message : 'Invalid feedback' });
          return;
        }
      }
      try {
        if (value) await store.set(userId, language, value);
        const snapshot = await store.get(userId, language);
        const delivery =
          value && (Object.keys(value.preferences).length || value.reset.length)
            ? await store.notify(userId, language).catch(() => 'unavailable' as const)
            : undefined;
        res.json({
          ...snapshot,
          ...(value ? { saved: true, delivery: delivery ?? 'not_needed' } : {}),
        });
      } catch {
        res.status(503).json({ error: 'Tutor feedback is unavailable. Please retry.' });
      }
    });
}

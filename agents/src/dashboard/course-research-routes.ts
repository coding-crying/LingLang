// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type { Express, Request, Response } from 'express';
import { logCourseResearchError } from '../lib/course-research-logger.js';
import { type CourseResearchStore, courseResearchStore } from '../lib/course-research-store.js';
import {
  researchCursor,
  researchId,
  researchLanguage,
  researchObject,
  validateResearchConfirmation,
  validateResearchInput,
  validateResearchRetry,
} from '../lib/course-research-validation.js';

type RouteStore = Pick<CourseResearchStore, 'create' | 'list' | 'get' | 'retry' | 'confirm'>;

export function installCourseResearchRoutes(
  app: Express,
  store: RouteStore = courseResearchStore,
): void {
  function route(action: (req: Request, userId: string) => Promise<unknown>, success = 200) {
    return async (req: Request, res: Response): Promise<void> => {
      res.setHeader('Cache-Control', 'no-store');
      const userId = (req as Request & { user?: { id: string } }).user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Sign in required' });
        return;
      }
      try {
        const result = await action(req, userId);
        if (result === null) {
          res.status(404).json({ error: 'Course research not found' });
          return;
        }
        res.status(success).json(result);
      } catch (error) {
        const status =
          error && typeof error === 'object' && 'statusCode' in error
            ? Number(error.statusCode)
            : 503;
        if ([400, 404, 409, 429].includes(status) && error instanceof Error) {
          res.status(status).json({ error: error.message });
        } else {
          logCourseResearchError(error);
          res
            .status(503)
            .json({ error: 'Course research is temporarily unavailable. Please retry.' });
        }
      }
    };
  }

  // Storage commits before returning 202. The durable worker polls the queue independently.
  app.post(
    '/api/course-research',
    route((req, owner) => store.create(owner, validateResearchInput(req.body)), 202),
  );
  app.get(
    '/api/course-research',
    route(async (req, owner) => {
      const query = researchObject(req.query, ['language', 'sourceId', 'cursor']);
      const language = researchLanguage(query.language);
      const sourceId = query.sourceId === undefined ? undefined : researchId(query.sourceId);
      const cursor = query.cursor === undefined ? undefined : researchCursor(query.cursor);
      return store.list(owner, language, sourceId, cursor);
    }),
  );
  app.get(
    '/api/course-research/:id',
    route((req, owner) => store.get(owner, researchId(req.params.id))),
  );
  app.post(
    '/api/course-research/:id/retry',
    route((req, owner) =>
      store.retry(owner, researchId(req.params.id), validateResearchRetry(req.body)),
    ),
  );
  app.post(
    '/api/course-research/:id/confirm',
    route((req, owner) =>
      store.confirm(owner, researchId(req.params.id), validateResearchConfirmation(req.body)),
    ),
  );
}

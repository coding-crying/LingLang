// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { logCourseResearchError } from './course-research-logger.js';
import { buildCourseResearchEvidence } from './course-research-mapping.js';
import { retrieveCourseDocuments } from './course-research-retrieval.js';
import {
  type CourseResearchStore,
  CourseResearchStoreError,
  courseResearchStore,
} from './course-research-store.js';

type WorkerStore = Pick<CourseResearchStore, 'claimNext' | 'updateRun' | 'getSourceMetadata'>;

export interface CourseResearchWorkerOptions {
  store?: WorkerStore;
  retrieve?: typeof retrieveCourseDocuments;
  logError?: (error: unknown) => void;
  /** Deployment preview: retain intake without running unapproved attribution. */
  automaticAttribution?: boolean;
}

export function createCourseResearchWorker(options: CourseResearchWorkerOptions = {}) {
  const store = options.store ?? courseResearchStore;
  const retrieve = options.retrieve ?? retrieveCourseDocuments;
  const logError = options.logError ?? logCourseResearchError;
  // Retrieval has a strict request/page/parse budget below this lease duration.
  const leaseMs = 180_000;
  let active: Promise<boolean> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function work(): Promise<boolean> {
    const claim = await store.claimNext(leaseMs);
    if (!claim) return false;
    const { record, userId, runToken } = claim;
    try {
      const automaticAttribution =
        options.automaticAttribution ??
        // eslint-disable-next-line turbo/no-undeclared-env-vars
        process.env.COURSE_RESEARCH_AUTOMATIC_ATTRIBUTION !== 'false';
      if (!automaticAttribution) {
        await store.updateRun(record.id, runToken, {
          status: 'needs_input',
          stage: 'Automatic course lookup paused for this preview',
          summary:
            'Your course details are saved. You can keep talking or choose material sections manually.',
          coverage: [],
          citations: [],
          uncertainties: [
            'Automatic syllabus attribution is not available in this test release. No course coverage has been inferred.',
          ],
          questions: [],
          error: null,
        });
        return true;
      }
      if (
        !(await store.updateRun(
          record.id,
          runToken,
          { stage: 'Retrieving public syllabus evidence', status: 'researching' },
          leaseMs,
        ))
      )
        return true;
      const retrieved = await retrieve(record.input);
      if (
        !(await store.updateRun(
          record.id,
          runToken,
          { stage: 'Extracting cited topics and checking textbook sections' },
          leaseMs,
        ))
      )
        return true;
      const source = record.input.sourceId
        ? await store.getSourceMetadata(userId, record.input.sourceId, record.input.language)
        : null;
      if (record.input.sourceId && !source)
        throw new Error('Course research source is no longer accessible');
      const evidence = buildCourseResearchEvidence(
        record.input,
        retrieved.documents,
        source?.chunks ?? [],
      );
      const uncertainties = [...new Set([...retrieved.uncertainties, ...evidence.uncertainties])];
      if (source && !source.chunks.length) {
        uncertainties.push(
          'Textbook sections are not available yet. Retry after material processing finishes to map these topics.',
        );
      }
      const ready = evidence.coverage.length > 0;
      const questions = [...evidence.questions];
      if (!ready && !questions.some((question) => /syllabus|paste|URL/i.test(question))) {
        questions.push('Can you provide a public HTTPS syllabus URL or paste the course topics?');
      }
      await store.updateRun(record.id, runToken, {
        ...evidence,
        uncertainties,
        questions,
        status: ready ? 'ready' : 'needs_input',
        stage: ready ? 'Ready for your review' : 'More syllabus evidence needed',
        error: null,
      });
    } catch (error) {
      logError(error);
      // No raw provider exception/URL/secret is persisted or reflected to clients.
      await store.updateRun(record.id, runToken, {
        status: 'failed',
        stage: 'Research interrupted',
        error:
          error instanceof CourseResearchStoreError && error.statusCode === 422
            ? 'This material exceeds the 1,000-chunk metadata limit. Choose a smaller material or start course history without a textbook.'
            : 'Research could not finish. Retry, or provide a public syllabus URL or pasted course topics.',
      });
    }
    return true;
  }

  async function runOnce(): Promise<boolean> {
    if (active) return false;
    active = work();
    try {
      return await active;
    } finally {
      active = undefined;
    }
  }

  return {
    runOnce,
    start(intervalMs = 2000): void {
      if (timer) return;
      const poll = () => {
        void runOnce().catch(logError);
      };
      timer = setInterval(poll, Math.max(250, intervalMs));
      timer.unref();
      poll();
    },
    async stop(): Promise<void> {
      if (timer) clearInterval(timer);
      timer = undefined;
      await active;
    },
  };
}

export function startCourseResearchWorker() {
  const worker = createCourseResearchWorker();
  worker.start();
  return worker;
}

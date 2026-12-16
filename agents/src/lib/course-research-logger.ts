// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { pino } from 'pino';

// The dashboard does not initialize the voice SDK logger. Use the same Pino
// backend without initializing or changing the global voice agent logger.
const logger = pino({ name: 'course-research' });

export function logCourseResearchError(error: unknown): void {
  // Provider errors can contain credential-bearing URLs or pasted learner text.
  logger.error(
    { errorType: error instanceof Error ? error.name : 'UnknownError' },
    'Course research operation failed',
  );
}

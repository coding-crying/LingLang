// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import type { CourseResearchConfirmation, CourseResearchInput } from '../shared/course-research.js';
import { isSupportedTargetLanguage } from './language-selection.js';

export class CourseResearchValidationError extends Error {
  readonly statusCode = 400;
}

function invalid(message: string): never {
  throw new CourseResearchValidationError(message);
}

export function researchObject(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Expected an object');
  const object = value as Record<string, unknown>;
  if (Object.keys(object).some((key) => !allowed.includes(key))) invalid('Unknown field');
  return object;
}

function text(value: unknown, field: string, max: number, multiline = false): string {
  if (typeof value !== 'string' || value.length > max) invalid(`Invalid ${field}`);
  if ((multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(value)) {
    invalid(`Invalid ${field}`);
  }
  return value.trim();
}

export function researchLanguage(value: unknown): string {
  if (!isSupportedTargetLanguage(value)) invalid('Choose a supported learning language');
  return value;
}

export function researchId(value: unknown): string {
  const id = text(value, 'ID', 160);
  if (!id) invalid('ID is required');
  return id;
}

function courses(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 8) {
    invalid('Provide between one and eight course codes');
  }
  const result = value.map((code: unknown) => text(code, 'course code', 80));
  if (result.some((code) => !/[\p{L}\p{N}]/u.test(code))) {
    invalid('Course codes must contain letters or numbers');
  }
  return [...new Set(result)];
}

const RETRY_FIELDS = ['term', 'institution', 'courseCodes', 'syllabusUrl', 'syllabusText'] as const;
export type CourseResearchRetry = Partial<Pick<CourseResearchInput, (typeof RETRY_FIELDS)[number]>>;

export function validateResearchRetry(value: unknown): CourseResearchRetry {
  const body = researchObject(value, RETRY_FIELDS);
  const result: CourseResearchRetry = {};
  if ('institution' in body) {
    result.institution = text(body.institution, 'institution', 200);
    if (!result.institution) invalid('Institution is required');
  }
  if ('courseCodes' in body) result.courseCodes = courses(body.courseCodes);
  if ('term' in body) result.term = text(body.term, 'term', 80) || undefined;
  if ('syllabusText' in body) {
    result.syllabusText = text(body.syllabusText, 'syllabus text', 60_000, true) || undefined;
  }
  if ('syllabusUrl' in body) {
    const url = text(body.syllabusUrl, 'syllabus URL', 2048);
    if (url) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        invalid('Enter a public HTTPS syllabus URL');
      }
      if (
        parsed.protocol !== 'https:' ||
        parsed.username ||
        parsed.password ||
        (parsed.port && parsed.port !== '443')
      ) {
        invalid('Enter a public HTTPS syllabus URL without credentials or custom ports');
      }
    }
    result.syllabusUrl = url || undefined;
  }
  return result;
}

export function validateResearchInput(value: unknown): CourseResearchInput {
  const body = researchObject(value, ['language', 'sourceId', ...RETRY_FIELDS]);
  const { language, sourceId, ...rest } = body;
  const fields = validateResearchRetry(rest);
  if (!fields.institution || !fields.courseCodes)
    invalid('Institution and course codes are required');
  return {
    ...fields,
    language: researchLanguage(language),
    institution: fields.institution,
    courseCodes: fields.courseCodes,
    ...(sourceId === undefined ? {} : { sourceId: researchId(sourceId) }),
  };
}

export function researchRevision(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  ) {
    invalid('A valid expectedRevision is required for every confirmation');
  }
  return value;
}

export function researchCursor(value: unknown): string {
  return text(value, 'cursor', 1024);
}

export function validateResearchConfirmation(value: unknown): CourseResearchConfirmation {
  const body = researchObject(value, ['selectedCoverageIds', 'learnerNote', 'expectedRevision']);
  if (!Array.isArray(body.selectedCoverageIds) || body.selectedCoverageIds.length > 80) {
    invalid('Select coverage explicitly, including an empty list if none applies');
  }
  const ids = body.selectedCoverageIds.map(researchId);
  if (new Set(ids).size !== ids.length) invalid('Coverage IDs must be unique');
  return {
    expectedRevision: researchRevision(body.expectedRevision),
    selectedCoverageIds: ids,
    ...('learnerNote' in body
      ? { learnerNote: text(body.learnerNote, 'learner note', 2000, true) }
      : {}),
  };
}

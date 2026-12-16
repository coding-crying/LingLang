// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

export type CourseResearchStatus =
  | 'queued'
  | 'researching'
  | 'needs_input'
  | 'ready'
  | 'confirmed'
  | 'failed';

export interface CourseResearchInput {
  language: string;
  institution: string;
  courseCodes: string[];
  term?: string;
  sourceId?: string;
  syllabusUrl?: string;
  syllabusText?: string;
}

export interface CourseCitation {
  id: string;
  url: string | null;
  title: string;
  excerpt: string;
  retrievedAt: string;
}

export interface CourseCoverage {
  id: string;
  label: string;
  description: string;
  citationIds: string[];
  chunkIds: string[];
  confidence: 'high' | 'medium' | 'low';
}

export interface CourseResearchRecord {
  id: string;
  /** Opaque server revision. Changes on every mutation; never derive from updatedAt. */
  revision: string;
  input: CourseResearchInput;
  status: CourseResearchStatus;
  stage: string;
  summary: string;
  citations: CourseCitation[];
  coverage: CourseCoverage[];
  uncertainties: string[];
  questions: string[];
  selectedCoverageIds: string[];
  learnerNote: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CourseResearchConfirmation {
  /** Required for every confirmation, including an explicit empty selection. */
  expectedRevision: string;
  selectedCoverageIds: string[];
  learnerNote?: string;
}

export interface CourseResearchPage {
  /** Complete records; follow nextCursor to retrieve older records. */
  items: CourseResearchRecord[];
  nextCursor?: string;
}

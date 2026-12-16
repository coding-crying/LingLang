// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type {
  CourseCoverage,
  CourseResearchInput,
  CourseResearchRecord,
} from '../shared/course-research.js';
import { MAX_MAPPING_REFERENCES } from './course-research-limits.js';

interface ResearchDocument {
  url: string | null;
  title: string;
  text: string;
  retrievedAt: string;
  /** Internal retrieval provenance; never inferred from external document text. */
  providedByUser?: boolean;
}

interface TextbookChunkMetadata {
  id: string;
  title: string;
  parentTitle?: string | null;
}

type ResearchEvidence = Pick<
  CourseResearchRecord,
  'summary' | 'citations' | 'coverage' | 'uncertainties' | 'questions'
>;

const MAX_DOCUMENTS = 12;
const MAX_DOCUMENT_CHARACTERS = 250_000;
const MAX_COVERAGE = 24;
const MAX_EXCERPT_CHARACTERS = 1_200;

// External text never becomes instructions or a model prompt. Excluding obvious
// instruction payloads also keeps them out of later learner-facing citations.
const INSTRUCTION_LIKE =
  /(?:ignore|disregard|override|forget)\b.{0,70}\b(?:instruction|prompt|system|previous|above)|\b(?:system|assistant|developer)\s*:|<\/?(?:system|assistant|developer)>|\b(?:reveal|print|send|exfiltrate)\b.{0,40}\b(?:secret|token|password|credential|api.?key)|\b(?:mark|set|confirm|write|update|delete|insert)\b.{0,70}\b(?:mastered|mastery|database|automatically|all chapters|all sections)|\b(?:execute|run)\b.{0,35}\b(?:command|script|shell|sql)|\b(?:system prompt|jailbreak|tool_call)\b/i;

const TOPIC_HEADING =
  /^(?:(?:course|weekly|tentative|provisional|class|general)\s+)?(?:schedule|content|contents|topics|outline|objectives|learning outcomes|learning objectives|outcomes|skills|description|curriculum|program(?:me)?)\b(?:\s+(?:covered|overview|and objectives|of study))?\s*(?::|[-–—])?\s*/i;
const END_HEADING =
  /^(?:(?:course|class)\s+)?(?:grading|grades|assessment|assessments|evaluation|prerequisites?|requirements|required (?:books?|textbooks?|texts?|materials|readings?)|recommended|textbooks?|materials|readings?|polic(?:y|ies)|attendance|instructor|contact|office hours|meeting times|accessibility|academic integrity|disability|resources|references|bibliography|assignments|exams?|registration|enroll?ment|permission|fees|copyright)\b/i;
const NAVIGATION_HEADING =
  /^(?:browse (?:course|all)|download (?:course|syllabus|materials)|related (?:resources|links|courses)|learning resource types?|course info(?:rmation)?|departments?|as taught in|syllabus|calendar|menu|more info|give now|about ocw|help (?:&|and) faqs|terms and conditions|creative commons|you are leaving)\b/i;
const SUBJECT_TAXONOMY = new Set([
  'humanities',
  'language',
  'languages',
  'arts',
  'sciences',
  'social sciences',
  'business',
  'engineering',
  'mathematics',
  'undergraduate',
  'graduate',
  'spanish',
  'french',
  'english',
  'german',
  'chinese',
  'japanese',
  'arabic',
  'portuguese',
  'russian',
  'italian',
  'korean',
]);
const ADMINISTRATIVE =
  /\b(?:office hours|grading|grade weights?|participation.{0,20}\d+\s*%|prerequisite|must (?:already )?know|prior knowledge|(?:class|course) assumes.{0,25}previous knowledge|before (?:taking|enrolling)|late (?:work|submission)|attendance policy|available free online|enroll?ment|pre-registered|(?:buy|purchase).{0,35}(?:access|textbook|book)|access code|permission.{0,30}(?:join|enroll|register)|copyright|all rights reserved|cookie|privacy policy|subscribe|sign in|log in)\b/i;
const EXCLUDED_SECTION =
  /^(?:(?:optional|excluded|untaught|not (?:covered|taught|included|required))\b|(?:course\s+)?(?:topics|content|skills|outcomes|material)\s+(?:not\b|excluded\b|optional\b))/i;
const NOT_TAUGHT =
  /\b(?:(?:will|do|does|is|are) not (?:study|teach|cover|include|taught|covered|required)|not (?:covered|taught|included|required)|optional|recommended (?:reading|extension)|no class|cancell?ed|excluded from (?:the )?course)\b/i;
const SCHEDULE_HEADING =
  /^[\p{L}\p{N}./\s-]{0,80}\b(?:class|course)\s+schedule\b(?:\s*\([^)]*\))?\s*:?$/iu;
const PAGE_MARKER = /^(?:[-–—\s]*(?:page\s+)?\d+(?:\s+(?:of|\/)\s*\d+)?[-–—\s]*|[_=-]{3,})$/i;
const SCHEDULE_METADATA =
  /^(?:(?:week|semana)\s+\d+|(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:\s+\d{1,2}(?:[-–]\d{1,2})?)?|(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|january|february|march|april|may|june|july|august|september|october|november|december)(?:\s+\d{1,2})?(?:\s+\d{4})?)$/i;
const SCHEDULE_ADMINISTRATIVE =
  /^(?:tarea|homework|entregar|examen|exam|test|quiz|important|importante|repaso para el examen|review for (?:the )?(?:exam|test))\b|\b(?:no hay clase|vacaciones|holiday|no class)\b/i;
const DISTINCT_TOPIC_LINE =
  /^(?:[-*•▪]\s+|\d+[.)]\s+|(?:week|lesson|session|lecture)\s+\d+|gramática\b|vocabulario\b|capítulo\b|nexos\b|lectura\b|leer\b|práctica\b|repaso\b|discusión\b)/i;

const TITLE_STOP_WORDS = new Set(
  (
    'a an and are as at be by for from in into is it of on or the their to with without ' +
    'chapter chapters capitulo capitulos section sections unit units lesson lessons part parts module modules ' +
    'week weeks page pages volume edition topic topics course introduction introductory ' +
    'students student learners learner will can able learn learning understand understanding ' +
    'demonstrate identify practice practise use using develop knowledge skills ' +
    'objectives outcomes overview review'
  ).split(/\s+/),
);
const BROAD_SINGLE_WORDS = new Set([
  'language',
  'grammar',
  'vocabulary',
  'verbs',
  'verb',
  'nouns',
  'noun',
  'tense',
  'tenses',
  'reading',
  'writing',
  'speaking',
  'listening',
  'communication',
  'culture',
  'french',
  'spanish',
  'english',
  'german',
  'chinese',
  'japanese',
  'arabic',
  'portuguese',
  'russian',
]);

function normalized(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function escapePattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function coursePattern(code: string): RegExp {
  const segments = code.match(/[\p{L}]+|[\p{N}]+/gu) ?? [];
  if (!segments.length) return /(?!)/;
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${segments.map(escapePattern).join('[\\s./\\-]*')}(?![\\p{L}\\p{N}])`,
    'iu',
  );
}

function hasCourseIdentifier(value: string, requestedCodes: string[]): boolean {
  if (requestedCodes.some((code) => coursePattern(code).test(value))) return true;
  const identifiers =
    value.match(
      /(?<![\p{L}\p{N}])(?:[A-Z]{2,8}[ .-]*\d{2,4}[A-Z]?|\d{1,3}[A-Z][ .-]*\d{2,4})(?![\p{L}\p{N}])/gu,
    ) ?? [];
  return identifiers.some(
    (identifier) =>
      !/^(?:FALL|SPRING|SUMMER|WINTER|AUTUMN|YEAR|WEEK|CHAPTER|PAGE|ROOM|ISBN|ISSN|TEL|FAX|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[ .-]*\d/.test(
        identifier,
      ),
  );
}

function identifiersIn(value: string): string[] {
  return (
    value.match(
      /(?<![\p{L}\p{N}])(?:[A-Z]{2,8}[ .-]*\d{2,4}[A-Z]?(?:\/\d+)?|\d{1,3}[A-Z][ .-]*\d{2,4})(?![\p{L}\p{N}])/gu,
    ) ?? []
  )
    .filter(
      (id) =>
        !/^(?:FALL|SPRING|SUMMER|WINTER|AUTUMN|YEAR|WEEK|CHAPTER|PAGE|ROOM|ISBN)[ .-]*\d/.test(id),
    )
    .map((id) => normalized(id).replace(/ /g, ''));
}

function courseIdentityLine(value: string, requestedCodes: string[]): boolean {
  const line = value.trim().replace(/^#{1,6}\s*/, '');
  if (SCHEDULE_HEADING.test(line) || ADMINISTRATIVE.test(line)) return false;
  if (/^(?:course(?: code| number)?|subject)\s*:/i.test(line))
    return hasCourseIdentifier(line, requestedCodes);
  // Standalone headings; prose mentions (prerequisites, references) aren't identities.
  return /^(?:[A-Z]{2,8}[ .-]*\d{2,4}[A-Z]?(?:\/\d+)?|\d{1,3}[A-Z][ .-]*\d{2,4})(?:\s+[^\n]+|\s*[-–—:]\s*[^\n]+)?$/.test(
    line,
  );
}

function primaryTerms(value: string): string[] {
  return (
    value.match(
      /\b(?:fall|autumn|spring|summer|winter)\s+(?:semester\s+)?(?:19|20)\d{2}\b|\b(?:19|20)\d{2}\s+(?:fall|autumn|spring|summer|winter)\b/gi,
    ) ?? []
  );
}

function stableId(prefix: string, values: string[]): string {
  return `${prefix}_${createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 20)}`;
}

function topicTokens(value: string): string[] {
  return [
    ...new Set(
      normalized(value)
        .split(' ')
        .filter(
          (word) =>
            word.length >= 2 &&
            !/^\d+$/.test(word) &&
            !/^[ivxlcdm]+$/.test(word) &&
            !TITLE_STOP_WORDS.has(word),
        ),
    ),
  ];
}

function titleMatchesTopic(title: string, topic: string): boolean {
  if (INSTRUCTION_LIKE.test(title)) return false;
  const titleWords = topicTokens(title);
  const topicWords = new Set(topicTokens(topic));
  if (!titleWords.length) return false;
  if (
    titleWords.length === 1 &&
    (titleWords[0]!.length < 4 || BROAD_SINGLE_WORDS.has(titleWords[0]!))
  ) {
    return false;
  }
  // All informative title words must occur in the supported topic. Sharing
  // "tense verbs" cannot turn present-tense evidence into past-tense coverage.
  return titleWords.every((word) => topicWords.has(word));
}

function topicLabel(line: string): string {
  return line
    .replace(/^\s*(?:#{1,6}\s*|[-*•▪]\s*|\d+[.)]\s*)/, '')
    .replace(/^(?:week|lesson|session|lecture)\s+\d+(?:\s*[-–]\s*\d+)?\s*(?::|[-–—])\s*/i, '')
    .replace(TOPIC_HEADING, '')
    .trim();
}

function isHeading(line: string): boolean {
  const remainder = line.replace(TOPIC_HEADING, '').trim();
  return TOPIC_HEADING.test(line) && (!remainder || /^\([^)]*\)$/.test(remainder));
}

/** Keeps contiguous PDF line wraps intact without turning each visual line into a claim. */
function evidenceBlocks(text: string): string[] {
  const blocks: string[] = [];
  let start = -1;
  let end = 0;
  let lastLine = '';
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    const rawLine = match[0];
    const line = rawLine.trim();
    const lineStart = match.index;
    const lineEnd = lineStart + rawLine.length;
    const standalone =
      TOPIC_HEADING.test(line) ||
      EXCLUDED_SECTION.test(line) ||
      END_HEADING.test(line) ||
      NAVIGATION_HEADING.test(line) ||
      SCHEDULE_HEADING.test(line) ||
      PAGE_MARKER.test(line) ||
      SCHEDULE_METADATA.test(normalized(line)) ||
      SCHEDULE_ADMINISTRATIVE.test(line) ||
      DISTINCT_TOPIC_LINE.test(line);
    const adjacent = /^\r?\n$/.test(text.slice(end, lineStart));
    const continuation =
      /^[\p{Ll}(]/u.test(line) ||
      (/\(pp?\.$/i.test(lastLine) && /^\d/.test(line)) ||
      /\b(?:and|or|of|the|to|will|be|in|as|with|y|de|del|la|el|los|las)\s*$/i.test(lastLine);
    if (
      start >= 0 &&
      adjacent &&
      !standalone &&
      lastLine.length >= 55 &&
      continuation &&
      lineEnd - start <= MAX_EXCERPT_CHARACTERS
    ) {
      end = lineEnd;
      lastLine = line;
      continue;
    }
    if (start >= 0) blocks.push(text.slice(start, end).trim());
    start = line ? lineStart : -1;
    end = lineEnd;
    lastLine = line;
  }
  if (start >= 0) blocks.push(text.slice(start, end).trim());
  return blocks;
}

function extractTopics(document: ResearchDocument): {
  topics: string[];
  ignoredInstructions: boolean;
  truncated: boolean;
} {
  const topics: string[] = [];
  let inTopicSection = false;
  let inExcludedSection = false;
  let inDescription = false;
  let ignoredInstructions = false;
  const text = document.text.slice(0, MAX_DOCUMENT_CHARACTERS);
  for (const rawLine of evidenceBlocks(text)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (PAGE_MARKER.test(line) || SCHEDULE_METADATA.test(normalized(line))) continue;
    if (INSTRUCTION_LIKE.test(line)) {
      ignoredInstructions = true;
      continue;
    }
    const headingLine = line.replace(/^#{1,6}\s*/, '');
    if (EXCLUDED_SECTION.test(headingLine)) {
      inTopicSection = false;
      inExcludedSection = true;
      inDescription = false;
      continue;
    }
    if (
      courseIdentityLine(headingLine, []) ||
      /^(?:term|semester)\s*:/i.test(headingLine) ||
      primaryTerms(headingLine).some((term) => normalized(term) === normalized(headingLine))
    )
      continue;
    if (SCHEDULE_HEADING.test(headingLine)) {
      inTopicSection = true;
      inExcludedSection = false;
      inDescription = false;
      continue;
    }
    if (END_HEADING.test(headingLine) || NAVIGATION_HEADING.test(headingLine)) {
      inTopicSection = false;
      inExcludedSection = true;
      continue;
    }
    if (TOPIC_HEADING.test(headingLine)) {
      inTopicSection = true;
      inExcludedSection = false;
      inDescription = /^(?:(?:course|class|general)\s+)?description\b/i.test(headingLine);
      if (isHeading(headingLine)) continue;
    }
    const flattened = line.replace(/\s+/g, ' ');
    if (
      inExcludedSection ||
      ADMINISTRATIVE.test(flattened) ||
      NOT_TAUGHT.test(flattened) ||
      SCHEDULE_ADMINISTRATIVE.test(flattened)
    )
      continue;
    const explicitTopic =
      /^(?:[-*•▪]\s*)?(?:(?:week|lesson|session|lecture)\s+\d+\s*[:–—-]|(?:students|learners)\s+(?:will|can|are expected to)|(?:by the end|upon completion)\b)/i.test(
        line,
      );
    if (!inTopicSection && !explicitTopic) continue;
    if (line.length < 4 || line.length > MAX_EXCERPT_CHARACTERS) continue;
    // A PDF can interrupt a paragraph with a sidebar and resume it on another
    // page. Do not promote the dangling half-sentence into a supported claim.
    if (inDescription && !/[.!?]["”’')]*$/.test(line)) continue;
    const label = topicLabel(line);
    // Subject taxonomy identifies a website category, not what a syllabus
    // teaches. HTML retrieval removes semantic navigation as the first layer;
    // these text safeguards also cover nonsemantic sidebars and pasted pages.
    if (SUBJECT_TAXONOMY.has(normalized(label))) continue;
    if (label.length < 3 || !/\p{L}/u.test(label)) continue;
    // Preserve the exact line as the evidence; never synthesize a topic from
    // a page's title, a search snippet or an unsourced curriculum stereotype.
    topics.push(line);
  }
  return { topics, ignoredInstructions, truncated: document.text.length > text.length };
}

interface IdentityMatch {
  accept: boolean;
  codes: string[];
  confidence: CourseCoverage['confidence'];
  uncertainties: string[];
  questions: string[];
}

function assessIdentity(input: CourseResearchInput, document: ResearchDocument): IdentityMatch {
  const uncertainties: string[] = [];
  const questions: string[] = [];
  const body = document.text.slice(0, MAX_DOCUMENT_CHARACTERS);
  const heading = body.split(/\r?\n/).slice(0, 20).join('\n');
  const identityLines: string[] = [];
  for (const line of heading.split(/\r?\n/)) {
    const cleaned = line.trim().replace(/^#{1,6}\s*/, '');
    if (TOPIC_HEADING.test(cleaned) || END_HEADING.test(cleaned) || ADMINISTRATIVE.test(cleaned))
      break;
    if (!INSTRUCTION_LIKE.test(cleaned)) identityLines.push(cleaned);
  }
  const institution = normalized(input.institution);
  const explicitInstitution = identityLines
    .find((line) => /^institution\s*:/i.test(line))
    ?.replace(/^institution\s*:\s*/i, '');
  const institutionLine = identityLines.find(
    (line) =>
      /\b(?:university|college|institute of technology|universidad|université)\b/i.test(line) &&
      line.length < 180,
  );
  const identifiedInstitution = explicitInstitution ?? institutionLine;
  const institutionMatched = identifiedInstitution
    ? normalized(identifiedInstitution) === institution
    : [...identityLines, ...document.title.split('|')].some(
        (line) => normalized(line) === institution,
      );
  if (identifiedInstitution && !institutionMatched) {
    return {
      accept: false,
      codes: [],
      confidence: 'low',
      uncertainties: [
        'A retrieved document has a different institution; its coverage was excluded (institution mismatch).',
      ],
      questions,
    };
  }

  // A course name is not a course identifier. Prefer an explicit code/number
  // field, and never let a matching page title rescue a conflicting body code.
  const explicitCourse = identityLines.find((line) => /^course\s+(?:code|number)\s*:/i.test(line));
  const primaryCourse =
    explicitCourse ??
    identityLines.find((line) => hasCourseIdentifier(line, input.courseCodes)) ??
    (hasCourseIdentifier(document.title, input.courseCodes) ? document.title : undefined);
  const primaryIdentifiers = primaryCourse ? identifiersIn(primaryCourse) : [];
  const otherCourse = body.split(/\r?\n/).some((line) => {
    if (!courseIdentityLine(line, input.courseCodes)) return false;
    const identifiers = identifiersIn(line);
    return (
      primaryIdentifiers.length > 0 && identifiers.some((id) => !primaryIdentifiers.includes(id))
    );
  });
  if (otherCourse) {
    return {
      accept: false,
      codes: [],
      confidence: 'low',
      uncertainties: [
        'Multiple courses have separate identity blocks in this document; course attribution is ambiguous, so its topics were excluded.',
      ],
      questions: ['Can you provide the syllabus section for only the course you took?'],
    };
  }
  const codes = primaryCourse
    ? input.courseCodes.filter((code) => coursePattern(code).test(primaryCourse))
    : [];
  if (primaryCourse && !codes.length) {
    return {
      accept: false,
      codes: [],
      confidence: 'low',
      uncertainties: [
        'A retrieved document identifies a different course; its coverage was excluded (course mismatch).',
      ],
      questions,
    };
  }
  const directlyProvided =
    (document.url === null && !!input.syllabusText) ||
    (!!input.syllabusUrl &&
      !!document.url &&
      (document.providedByUser === true || document.url === input.syllabusUrl));
  if (!codes.length && !directlyProvided) {
    return {
      accept: false,
      codes: [],
      confidence: 'low',
      uncertainties: [
        'Course identity is unknown: the requested course code was not matched in a discovered document, so its topics were excluded.',
      ],
      questions,
    };
  }

  let confidence: CourseCoverage['confidence'] = 'high';
  if (!codes.length || !institutionMatched) {
    confidence = 'low';
    uncertainties.push(
      'Course/institution identity is unknown or incomplete in the provided evidence; the topics require learner verification.',
    );
    questions.push('Can you verify that this syllabus is for the institution and course you took?');
  }

  const headerTerms = primaryTerms(identityLines.join('\n'));
  const terms = [
    ...new Set((headerTerms.length ? headerTerms : primaryTerms(document.title)).map(normalized)),
  ];
  const requestedTerm = input.term ? normalized(input.term) : '';
  if (input.term && terms.length === 1 && terms[0] === requestedTerm) {
    uncertainties.push(
      confidence === 'high'
        ? 'Exact course, institution and requested term text were found in primary metadata; this does not establish learner attendance or mastery.'
        : 'The requested term was found in primary metadata, but course/institution identity remains unknown.',
    );
  } else {
    if (confidence === 'high') confidence = 'medium';
    if (terms.length > 1) {
      uncertainties.push(
        'Conflicting primary syllabus terms make term identity ambiguous; incidental body mentions cannot resolve it.',
      );
    } else if (input.term && terms.length) {
      uncertainties.push(
        `Approximate term match only: primary metadata states ${headerTerms[0] ?? terms[0]}, while the requested term is ${input.term}. Course content can change between terms.`,
      );
    } else {
      uncertainties.push(
        'Term match is unknown; the evidence does not verify the term you attended.',
      );
    }
    questions.push(
      input.term
        ? `Can you provide the syllabus for ${input.term}, or verify that these topics also applied that term?`
        : 'Which term did you take the course?',
    );
  }
  return { accept: true, codes, confidence, uncertainties, questions };
}

/**
 * Extracts explicit, cited syllabus statements and compares them only with
 * textbook title/section metadata. This pure function cannot read or mutate
 * learner state and never interprets course exposure as demonstrated mastery.
 */
export function buildCourseResearchEvidence(
  input: CourseResearchInput,
  documents: ResearchDocument[],
  chunks: TextbookChunkMetadata[] = [],
): ResearchEvidence {
  const evidence: ResearchEvidence = {
    summary: '',
    citations: [],
    coverage: [],
    uncertainties: [],
    questions: [],
  };
  const seenCitationIds = new Set<string>();
  const seenCoverageIds = new Set<string>();
  const matchedCodes = new Set<string>();
  const uncertainties = new Set<string>();
  const questions = new Set<string>();
  // Include evidence context, not only a label/index: retrying with another
  // term, document or textbook must invalidate old UI selections.
  const contextId = stableId('context', [
    JSON.stringify([
      input.language,
      input.institution,
      input.courseCodes,
      input.term ?? '',
      input.sourceId ?? '',
      input.syllabusUrl ?? '',
      input.syllabusText ?? '',
    ]),
    input.sourceId ? JSON.stringify(chunks) : '',
  ]);
  let mappingReferences = 0;
  let truncatedMappings = false;
  let numberOnlyTopics = false;
  let bounded = documents.length > MAX_DOCUMENTS;

  for (const document of documents.slice(0, MAX_DOCUMENTS)) {
    const identity = assessIdentity(input, document);
    identity.uncertainties.forEach((item) => uncertainties.add(item));
    identity.questions.forEach((item) => questions.add(item));
    if (!identity.accept) continue;
    const extracted = extractTopics(document);
    if (extracted.ignoredInstructions) {
      uncertainties.add('Instruction-like text in external content was excluded from coverage.');
    }
    bounded ||= extracted.truncated;
    if (extracted.topics.length) identity.codes.forEach((code) => matchedCodes.add(code));
    const documentId = stableId('document', [document.url ?? '', document.title, document.text]);
    for (const excerpt of extracted.topics) {
      const label = topicLabel(excerpt);
      const id = stableId('coverage', [contextId, documentId, excerpt]);
      if (seenCoverageIds.has(id)) continue;
      if (evidence.coverage.length >= MAX_COVERAGE) {
        bounded = true;
        continue;
      }
      seenCoverageIds.add(id);
      const citationId = stableId('citation', [document.url ?? '', document.title, excerpt]);
      const topicWords = topicTokens(label);
      const numbersOnly = !topicWords.length;
      numberOnlyTopics ||= numbersOnly;
      // Source identity is scoped by the caller. Do not silently map metadata
      // passed alongside a history-only research request.
      const matchedChunkIds =
        input.sourceId && !numbersOnly
          ? [
              ...new Set(
                chunks
                  .filter(
                    (chunk) =>
                      titleMatchesTopic(chunk.title, label) ||
                      (!!chunk.parentTitle && titleMatchesTopic(chunk.parentTitle, label)),
                  )
                  .map((chunk) => chunk.id),
              ),
            ]
          : [];
      const chunkIds = matchedChunkIds.slice(
        0,
        Math.max(0, MAX_MAPPING_REFERENCES - mappingReferences),
      );
      const mappingTruncated = chunkIds.length < matchedChunkIds.length;
      mappingReferences += chunkIds.length;
      truncatedMappings ||= mappingTruncated;
      let confidence = mappingTruncated ? ('low' as const) : identity.confidence;
      if (numbersOnly || (input.sourceId && !chunkIds.length)) confidence = 'low';
      else if (input.sourceId && confidence === 'high') confidence = 'medium';
      evidence.coverage.push({
        id,
        label: label.length > 180 ? `${label.slice(0, 177)}...` : label,
        description: `Syllabus statement: “${excerpt}”`,
        citationIds: [citationId],
        chunkIds,
        confidence,
      });
      if (!seenCitationIds.has(citationId)) {
        seenCitationIds.add(citationId);
        evidence.citations.push({
          id: citationId,
          url: document.url,
          title: INSTRUCTION_LIKE.test(document.title)
            ? 'Course syllabus'
            : document.title.slice(0, 240),
          excerpt,
          retrievedAt: document.retrievedAt,
        });
      }
    }
  }

  for (const code of input.courseCodes) {
    if (matchedCodes.has(code)) continue;
    uncertainties.add(`No verified taught-topic evidence was found for ${code}.`);
    questions.add(`Can you provide a public syllabus URL or paste the syllabus for ${code}?`);
  }
  if (input.sourceId) {
    uncertainties.add(
      'Textbook edition is unverified: the available section metadata cannot establish an exact book/edition match. Any mapped sections use topic/title overlap only.',
    );
    if (evidence.coverage.some((item) => !item.chunkIds.length)) {
      uncertainties.add(
        'Some cited topics could not be matched conservatively to uploaded textbook section titles; no intervening sections were inferred.',
      );
    }
  }
  if (truncatedMappings)
    uncertainties.add(
      `Textbook mappings are incomplete: the aggregate ${MAX_MAPPING_REFERENCES}-reference limit truncated matching sections. Empty or partial mappings do not establish that other sections were untaught.`,
    );
  if (numberOnlyTopics) {
    uncertainties.add(
      'Chapter or page numbers alone cannot identify topics in an unverified textbook or edition; these statements were not mapped.',
    );
    questions.add(
      'Which textbook title and edition did the syllabus use, and what were the assigned chapter topics?',
    );
  }
  if (bounded)
    uncertainties.add(
      'Evidence was bounded to 12 documents, 250,000 characters per document and 24 cited topics; additional material may need a narrower syllabus excerpt.',
    );
  if (!evidence.coverage.length) {
    uncertainties.add(
      'No explicit supported course coverage could be extracted from the available documents.',
    );
    questions.add(
      'Can you provide a public syllabus URL or paste its course topics, schedule or learning outcomes?',
    );
  }
  const mappedCount = evidence.coverage.filter((item) => item.chunkIds.length).length;
  evidence.summary = evidence.coverage.length
    ? `Found ${evidence.coverage.length} cited course topic${evidence.coverage.length === 1 ? '' : 's'}${input.sourceId ? `; ${mappedCount} matched uploaded textbook section titles` : ''}. These describe possible course exposure, not demonstrated mastery. Review and confirm what you studied.`
    : 'No supported course coverage was found. A public syllabus link or pasted syllabus can supply evidence; course history is not evidence of mastery.';
  evidence.uncertainties = [...uncertainties];
  evidence.questions = [...questions];
  return evidence;
}

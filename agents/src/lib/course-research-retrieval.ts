// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { CourseResearchInput } from '../shared/course-research.js';
import { CourseRetrievalError, parseCourseDocument } from './course-research-parser.js';
import type { CourseParserResources } from './course-research-parser.js';

export interface CourseDocument {
  url: string | null;
  title: string;
  text: string;
  retrievedAt: string;
  /** Internal provenance only; explicit learner URLs retain it through safe redirects. */
  providedByUser?: boolean;
}

export interface PublicAddress {
  address: string;
  family: 4 | 6;
}

export interface PublicResponse {
  url: string;
  headers: Record<string, string | undefined>;
  body: Buffer;
}

export interface PublicRequest {
  url: URL;
  address: PublicAddress;
  headers: Record<string, string>;
  signal: AbortSignal;
  maxBytes: number;
}

export interface PublicFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  /** Operator search credentials only; never forwarded on any redirect. */
  headers?: Record<string, string>;
  /** Dependency seams for deterministic tests; never supplied by API input. */
  resolve?: (hostname: string) => Promise<PublicAddress[]>;
  request?: (
    target: PublicRequest,
  ) => Promise<Omit<PublicResponse, 'url'> & { statusCode: number }>;
}

export type CourseSearchConfiguration =
  | { provider: 'none' }
  | { provider: 'invalid' }
  | { provider: 'searxng'; url: string }
  | { provider: 'brave'; apiKey: string };

export interface CourseRetrievalOptions {
  search?: CourseSearchConfiguration;
  fetch?: (url: string, options?: PublicFetchOptions) => Promise<PublicResponse>;
  signal?: AbortSignal;
  maxDocuments?: number;
  maxTextCharacters?: number;
  onStage?: (stage: string) => void | Promise<void>;
}

export { CourseRetrievalError } from './course-research-parser.js';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TEXT = 60_000;
const DEFAULT_HEADERS = {
  'User-Agent': 'LingLang-CourseResearch/1.0 (public syllabus retrieval)',
  Accept: 'text/html, text/plain, application/pdf, application/json;q=0.8',
  'Accept-Encoding': 'identity',
};

function bounded(value: number | undefined, fallback: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.min(Math.floor(value!), maximum)) : fallback;
}

/** Fail closed: IPv6 is globally routable unicast only, excluding transition/special blocks. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const parts = address.split('.').map(Number);
    const [a = 0, b = 0, c = 0] = parts;
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (family !== 6 || address.includes('%') || address.includes('.')) return false;
  const [left = '', right = ''] = address.toLowerCase().split('::');
  const start = left ? left.split(':') : [];
  const end = right ? right.split(':') : [];
  const parts = address.includes('::')
    ? [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end]
    : start;
  const a = Number.parseInt(parts[0] ?? '0', 16);
  const b = Number.parseInt(parts[1] ?? '0', 16);
  return (
    a >= 0x2000 &&
    a <= 0x3fff &&
    !(a === 0x2001 && (b <= 0x01ff || b === 0x0db8)) &&
    a !== 0x2002 &&
    !(a === 0x3fff && b <= 0x0fff)
  );
}

export function publicHttpsUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CourseRetrievalError('A valid public HTTPS URL is required.');
  }
  if (url.protocol !== 'https:')
    throw new CourseRetrievalError('Only public HTTPS URLs are allowed.');
  if (url.username || url.password)
    throw new CourseRetrievalError('URL credentials are not allowed.');
  if (url.port && url.port !== '443')
    throw new CourseRetrievalError('Only the public HTTPS port 443 is allowed.');
  const host = url.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  if (
    !host ||
    host.length > 253 ||
    (!isIP(host) &&
      (!host.includes('.') ||
        /(?:^|\.)(?:localhost|local|internal|invalid|test|onion)$/.test(host)))
  ) {
    throw new CourseRetrievalError('A public hostname is required.');
  }
  if (isIP(host) && !isPublicAddress(host))
    throw new CourseRetrievalError('The URL address is not public.');
  url.hash = '';
  return url;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () =>
      reject(new CourseRetrievalError('Public retrieval was cancelled or timed out.'));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

const nativeRequest: NonNullable<PublicFetchOptions['request']> = (target) =>
  new Promise((resolve, reject) => {
    // A fresh TLS connection uses the already checked IP. TLS SNI and certificate
    // validation still use the original hostname; DNS cannot rebind between checks.
    const req = httpsRequest(
      target.url,
      {
        agent: false,
        family: target.address.family,
        signal: target.signal,
        headers: target.headers,
        lookup: (_host, options, callback) => {
          if (options.all) callback(null, [target.address]);
          else callback(null, target.address.address, target.address.family);
        },
      },
      (response) => {
        const headers: PublicResponse['headers'] = {};
        for (const [name, value] of Object.entries(response.headers)) {
          headers[name] = Array.isArray(value) ? value.join(', ') : value;
        }
        if (Number(headers['content-length'] ?? 0) > target.maxBytes) {
          response.destroy();
          reject(new CourseRetrievalError('Public response exceeds the byte limit.'));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > target.maxBytes) {
            response.destroy(new CourseRetrievalError('Public response exceeds the byte limit.'));
            return;
          }
          chunks.push(chunk);
        });
        response.once('error', reject);
        response.once('aborted', () =>
          reject(new CourseRetrievalError('Public response ended before completion.')),
        );
        response.once('end', () =>
          resolve({ statusCode: response.statusCode ?? 0, headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.once('error', reject);
    req.end();
  });

/** DNS, redirects and body transfer share one deadline; every hop checks ALL DNS answers. */
export async function safeFetchPublic(
  value: string,
  options: PublicFetchOptions = {},
): Promise<PublicResponse> {
  let url = publicHttpsUrl(value);
  const maxBytes = bounded(options.maxBytes, MAX_BYTES, 5 * 1024 * 1024);
  const maxRedirects = Math.max(0, Math.min(options.maxRedirects ?? 3, 5));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), bounded(options.timeoutMs, 12_000, 30_000));
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  const resolve =
    options.resolve ??
    (async (host: string) => {
      const addresses = await lookup(host, { all: true, verbatim: true });
      return addresses.map(({ address, family }) => ({ address, family: family as 4 | 6 }));
    });
  try {
    for (let hop = 0; ; hop += 1) {
      signal.throwIfAborted();
      const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
      const family = isIP(host);
      const addresses = family
        ? [{ address: host, family: family as 4 | 6 }]
        : await abortable(resolve(host), signal);
      if (
        !addresses.length ||
        addresses.length > 32 ||
        addresses.some(
          (address) =>
            !isPublicAddress(address.address) || isIP(address.address) !== address.family,
        )
      ) {
        throw new CourseRetrievalError('Every resolved address must be a public IP address.');
      }
      const address = addresses[0]!;
      const result = await abortable(
        (options.request ?? nativeRequest)({
          url,
          address,
          signal,
          maxBytes,
          headers: { ...DEFAULT_HEADERS, ...(hop === 0 ? options.headers : {}) },
        }),
        signal,
      );
      if (result.body.length > maxBytes)
        throw new CourseRetrievalError('Public response exceeds the byte limit.');
      if (
        result.headers['content-encoding'] &&
        result.headers['content-encoding'].toLowerCase() !== 'identity'
      ) {
        throw new CourseRetrievalError('Compressed public responses are not accepted.');
      }
      if ([301, 302, 303, 307, 308].includes(result.statusCode)) {
        if (hop >= maxRedirects || !result.headers.location)
          throw new CourseRetrievalError(
            'Public redirect limit exceeded or redirect location missing.',
          );
        url = publicHttpsUrl(new URL(result.headers.location, url).href);
        continue;
      }
      if (result.statusCode !== 200)
        throw new CourseRetrievalError(`Public retrieval returned HTTP ${result.statusCode}.`);
      return { url: url.href, headers: result.headers, body: result.body };
    }
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[\t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function extractCourseDocument(
  response: PublicResponse,
  maxCharacters = MAX_TEXT,
  onParserResources?: (resources: CourseParserResources) => void,
): Promise<CourseDocument & { truncated?: boolean }> {
  if (response.body.length > 5 * 1024 * 1024)
    throw new CourseRetrievalError('Public document exceeds the byte limit.');
  const limit = bounded(maxCharacters, MAX_TEXT, 100_000);
  const contentType =
    (response.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  let text: string;
  let title = new URL(response.url).pathname.split('/').filter(Boolean).pop() || 'Public syllabus';
  let truncated = false;
  if (contentType === 'application/pdf' || response.body.subarray(0, 5).toString() === '%PDF-') {
    const result = await parseCourseDocument('PDF', response.body, limit);
    onParserResources?.(result.resources);
    text = result.text;
    truncated = (result.pages ?? 0) > 30 || text.length > limit;
  } else if (['text/html', 'application/xhtml+xml', 'text/plain', ''].includes(contentType)) {
    const html = response.body.toString('utf8');
    if (contentType.includes('html') || /^\s*(?:<!doctype|<html|<title)/i.test(html)) {
      const extracted = await parseCourseDocument('HTML', response.body, limit);
      onParserResources?.(extracted.resources);
      if (extracted.title) title = extracted.title;
      text = extracted.text;
    } else text = html;
  } else throw new CourseRetrievalError('Only HTML, text, and PDF syllabi are supported.');
  text = normalizeText(text);
  truncated ||= text.length > limit;
  if (!text)
    throw new CourseRetrievalError(
      'No readable syllabus text was found; paste text for scanned documents.',
    );
  return {
    url: response.url,
    title,
    text: text.slice(0, limit),
    retrievedAt: new Date().toISOString(),
    ...(truncated ? { truncated } : {}),
  };
}

/** Only explicit search settings are read: conversation LLMs are not search providers. */
export function courseSearchConfiguration(
  env: Record<string, string | undefined> = process.env,
): CourseSearchConfiguration {
  const provider = env.COURSE_RESEARCH_SEARCH_PROVIDER?.trim().toLowerCase();
  if (!provider || provider === 'none') return { provider: 'none' };
  if (provider === 'searxng' && env.COURSE_RESEARCH_SEARCH_URL)
    return { provider, url: env.COURSE_RESEARCH_SEARCH_URL };
  if (provider === 'brave' && env.COURSE_RESEARCH_SEARCH_API_KEY)
    return { provider, apiKey: env.COURSE_RESEARCH_SEARCH_API_KEY };
  return { provider: 'invalid' };
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function searchCourseUrls(
  input: CourseResearchInput,
  config: CourseSearchConfiguration,
  fetch: NonNullable<CourseRetrievalOptions['fetch']>,
  signal: AbortSignal | undefined,
): Promise<{ urls: string[]; rejected: number }> {
  if (config.provider === 'none' || config.provider === 'invalid') return { urls: [], rejected: 0 };
  const query = [
    input.institution,
    ...input.courseCodes.slice(0, 8),
    input.term,
    input.language,
    'syllabus',
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 600)
    .split(/\s+/)
    .slice(0, 75)
    .join(' ');
  const url =
    config.provider === 'brave'
      ? new URL('https://api.search.brave.com/res/v1/web/search')
      : publicHttpsUrl(config.url);
  url.searchParams.set('q', query);
  url.searchParams.set(
    config.provider === 'brave' ? 'count' : 'format',
    config.provider === 'brave' ? '5' : 'json',
  );
  const response = await fetch(url.href, {
    signal,
    maxBytes: 512 * 1024,
    maxRedirects: 0,
    ...(config.provider === 'brave'
      ? { headers: { 'X-Subscription-Token': config.apiKey, Accept: 'application/json' } }
      : {}),
  });
  const parsed = object(JSON.parse(response.body.toString('utf8')) as unknown);
  const results = config.provider === 'brave' ? object(parsed?.web)?.results : parsed?.results;
  if (!Array.isArray(results))
    throw new CourseRetrievalError('Search adapter returned an invalid response.');
  const urls = new Set<string>();
  let rejected = 0;
  for (const result of results.slice(0, 20)) {
    const candidate = object(result)?.url;
    if (typeof candidate !== 'string') continue;
    try {
      urls.add(publicHttpsUrl(candidate).href);
    } catch {
      rejected += 1;
    }
  }
  return { urls: [...urls], rejected };
}

/** External content remains evidence data. No LLM invocation, book upload, or learning writes. */
export async function retrieveCourseDocuments(
  input: CourseResearchInput,
  options: CourseRetrievalOptions = {},
): Promise<{ documents: CourseDocument[]; uncertainties: string[] }> {
  options.signal?.throwIfAborted();
  const documents: CourseDocument[] = [];
  const uncertainties: string[] = [];
  const maxDocuments = bounded(options.maxDocuments, 3, 5);
  const maxText = bounded(options.maxTextCharacters, MAX_TEXT, 100_000);
  const fetch = options.fetch ?? safeFetchPublic;
  if (input.syllabusText?.trim()) {
    const text = normalizeText(input.syllabusText);
    documents.push({
      url: null,
      title: 'Pasted syllabus',
      text: text.slice(0, maxText),
      retrievedAt: new Date().toISOString(),
    });
    if (text.length > maxText)
      uncertainties.push(
        'The pasted syllabus exceeded the text limit; only its beginning was read.',
      );
  }
  const retrieve = async (url: string, providedByUser = false) => {
    options.signal?.throwIfAborted();
    await options.onStage?.('Reading public syllabus');
    try {
      const response = await fetch(publicHttpsUrl(url).href, { signal: options.signal });
      const { truncated, ...document } = await extractCourseDocument(response, maxText);
      documents.push({ ...document, ...(providedByUser ? { providedByUser: true } : {}) });
      if (truncated)
        uncertainties.push(
          'A public syllabus exceeded the text or 30-page limit; only its beginning was read.',
        );
    } catch (error) {
      options.signal?.throwIfAborted();
      uncertainties.push(
        error instanceof CourseRetrievalError
          ? error.message
          : 'Public syllabus retrieval failed; provide another public HTTPS link or paste the syllabus text.',
      );
    }
  };
  if (input.syllabusUrl && documents.length < maxDocuments) await retrieve(input.syllabusUrl, true);
  if (!documents.length) {
    const config = options.search ?? courseSearchConfiguration();
    if (config.provider === 'none')
      uncertainties.push(
        'Public course search is not configured. Provide a public HTTPS syllabus URL or paste syllabus text.',
      );
    else if (config.provider === 'invalid')
      uncertainties.push(
        'Public course search configuration is unavailable or incomplete. Provide a public HTTPS syllabus URL or paste syllabus text.',
      );
    else {
      await options.onStage?.('Searching public course syllabi');
      try {
        const { urls, rejected } = await searchCourseUrls(input, config, fetch, options.signal);
        if (rejected)
          uncertainties.push(
            `${rejected} search result(s) had an ineligible or nonpublic URL and were not retrieved.`,
          );
        // Sequential retrieval bounds concurrency and stops after this fixed candidate budget.
        for (const url of urls.slice(0, maxDocuments)) await retrieve(url);
        if (!urls.length)
          uncertainties.push(
            'Public search found no eligible HTTPS syllabus pages. Provide a syllabus link or paste text.',
          );
      } catch {
        options.signal?.throwIfAborted();
        uncertainties.push(
          'Public course search failed. Check the configured adapter or provide a public HTTPS syllabus URL or pasted text.',
        );
      }
    }
  }
  return { documents, uncertainties: [...new Set(uncertainties)] };
}

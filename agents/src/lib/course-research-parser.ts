// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';

export class CourseRetrievalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CourseRetrievalError';
  }
}

// RLIMIT_AS bounds all address mappings, including external/ArrayBuffer memory.
// RLIMIT_DATA additionally restricts anonymous mappings on supported Linux kernels.
// Neither RLIMIT_RSS (ineffective on Linux) nor V8 old-space is our hard boundary.
export const COURSE_PARSER_LIMITS = Object.freeze({
  addressSpaceBytes: 768 * 1024 * 1024,
  dataBytes: 192 * 1024 * 1024,
  cpuSeconds: 8,
  wallMs: 10_000,
});

export interface CourseParserResources {
  addressSpaceBytes: number;
  dataBytes: number;
  maxRssKiB: number;
  externalBytes: number;
  arrayBufferBytes: number;
}

const VERIFY_LIMITS = String.raw`
const fs = require('node:fs');
const limits = fs.readFileSync('/proc/self/limits', 'utf8');
for (const [name, maximum] of [['Max address space', 805306368], ['Max data size', 201326592], ['Max cpu time', 8], ['Max core file size', 0]]) {
  const line = limits.split('\n').find(line => line.startsWith(name));
  const fields = line?.slice(name.length).trim().split(/\s+/);
  if (!fields || fields[0] !== String(maximum) || fields[1] !== String(maximum)) process.exit(78);
}
process.stdout.write('COURSE_PARSER_LIMITS_V1\n');
function resources() {
  const memory = process.memoryUsage();
  return { addressSpaceBytes: 805306368, dataBytes: 201326592, maxRssKiB: process.resourceUsage().maxRSS,
    externalBytes: memory.external, arrayBufferBytes: memory.arrayBuffers };
}
// Parser diagnostics may contain document content; never forward them to logs.
console.log = console.warn = console.error = () => {};
`;

const PDF_CHILD = String.raw`
const { PDFParse } = require(process.argv[1]);
const input = [];
process.stdin.on('data', part => input.push(part));
process.stdin.on('end', async () => {
  const parser = new PDFParse({ data: Buffer.concat(input), isEvalSupported: false, useWorkerFetch: false, disableFontFace: true });
  try {
    const result = await parser.getText({ first: 30 });
    process.stdout.write(JSON.stringify({ text: result.text.slice(0, Number(process.argv[2]) + 1), pages: result.total, resources: resources() }));
  } catch (_) { process.exitCode = 1; }
  finally { await parser.destroy(); }
});
`;

// HTML_CHILD is a self-contained program, so production and TS source execution
// use exactly the same isolated scanner without a runtime loader or copied assets.
const HTML_CHILD = String.raw`function decodeEntities(value) {
  const entities = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '–',
    mdash: '—',
    rsquo: '’',
    lsquo: '‘',
    ldquo: '“',
    rdquo: '”',
  };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? match;
    const code =
      entity[1]?.toLowerCase() === 'x'
        ? Number.parseInt(entity.slice(2), 16)
        : Number(entity.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : ' ';
  });
}

function normalizeText(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/[\t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** A single forward scan avoids catastrophic backtracking on unclosed HTML tags. */
function extractHtml(html) {
  const lower = html.toLowerCase();
  const text = [];
  const title = [];
  const main = [];
  const context = [];
  let inTitle = false;
  let mainName = '';
  let mainDepth = 0;
  let headerDepth = 0;
  let headingDepth = 0;
  let skippedName = '';
  let skippedDepth = 0;
  const emit = (value) => {
    if (skippedDepth) return;
    text.push(value);
    if (mainDepth) main.push(value);
    if (inTitle || headerDepth || headingDepth) context.push(value);
    if (inTitle) title.push(value);
  };
  let cursor = 0;
  while (cursor < html.length) {
    const opening = html.indexOf('<', cursor);
    const endText = opening < 0 ? html.length : opening;
    const segment = html.slice(cursor, endText);
    emit(segment);
    if (opening < 0) break;
    if (html.startsWith('<!--', opening)) {
      const close = html.indexOf('-->', opening + 4);
      if (close < 0) break;
      cursor = close + 3;
      continue;
    }
    let end = opening + 1;
    let quote = '';
    for (; end < html.length; end += 1) {
      const char = html[end];
      if (quote) {
        if (char === quote) quote = '';
      } else if (char === '"' || char === "'") quote = char;
      else if (char === '>') break;
    }
    if (end === html.length) break;
    const token = html.slice(opening, end + 1);
    // Consume each whitespace run once. Optional slash plus two greedy
    // whitespace repetitions previously made malformed tokens quadratic.
    let at = 1;
    while (at < token.length && /\s/.test(token[at])) at++;
    const closing = token[at] === '/';
    if (closing) at++;
    while (at < token.length && /\s/.test(token[at])) at++;
    const nameStart = at;
    if (/[a-z]/i.test(token[at] ?? '')) {
      while (at < token.length && /[a-z0-9:-]/i.test(token[at])) at++;
    }
    const name = token.slice(nameStart, at).toLowerCase();
    const selfClosing =
      /\/\s*>$/.test(token) ||
      /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(name);
    cursor = end + 1;
    if (!closing && ['script', 'style', 'template', 'noscript', 'svg'].includes(name)) {
      const marker = '</' + name;
      let close = lower.indexOf(marker, cursor);
      while (close >= 0 && !/[\s/>]/.test(lower[close + marker.length] ?? '>')) {
        close = lower.indexOf(marker, close + marker.length);
      }
      if (close < 0) break; // An unclosed executable element consumes the remainder.
      cursor = close;
      continue;
    }
    if (skippedDepth) {
      if (name === skippedName) skippedDepth += closing ? -1 : selfClosing ? 0 : 1;
      continue;
    }
    const role = /\brole\s*=\s*(?:"([^"]*)"|'([^']*)'|([a-z]+))/i.exec(token);
    const roleName = (role?.[1] ?? role?.[2] ?? role?.[3] ?? '').toLowerCase();
    if (
      !closing &&
      !selfClosing &&
      (['nav', 'footer', 'aside'].includes(name) ||
        ['navigation', 'contentinfo', 'complementary'].includes(roleName))
    ) {
      skippedName = name;
      skippedDepth = 1;
      continue;
    }
    const boundary =
      name === 'br' ||
      (closing && /^(?:p|div|li|h[1-6]|tr|section|article|header|footer|title|main)$/.test(name));
    if (closing) {
      emit(boundary ? '\n' : ' ');
      if (name === mainName && mainDepth) mainDepth -= 1;
      if (name === 'header' && headerDepth) headerDepth -= 1;
      if ((name === 'h1' || name === 'h2') && headingDepth) headingDepth -= 1;
      if (name === 'title') inTitle = false;
    } else {
      if (!selfClosing) {
        if (mainDepth && name === mainName) mainDepth += 1;
        else if (!mainDepth && (name === 'main' || roleName === 'main')) {
          mainName = name;
          mainDepth = 1;
        }
        if (name === 'header') headerDepth += 1;
        if (name === 'h1' || name === 'h2') headingDepth += 1;
        if (name === 'title') inTitle = true;
      }
      emit(boundary ? '\n' : ' ');
    }
  }
  return {
    title: normalizeText(decodeEntities(title.join(' '))).slice(0, 300),
    // Prefer explicit article content; retain title/header/major headings for
    // course identity while excluding adjacent category/navigation drawers.
    text: decodeEntities(mainName ? context.join('') + '\n' + main.join('') : text.join('')),
  };
}


const input = [];
process.stdin.on('data', part => input.push(part));
process.stdin.on('end', () => {
  const result = extractHtml(Buffer.concat(input).toString('utf8'));
  result.text = normalizeText(result.text).slice(0, Number(process.argv[2]) + 1);
  result.resources = resources();
  process.stdout.write(JSON.stringify(result));
});
`;

async function resourceLauncher(): Promise<string> {
  if (process.platform === 'linux') {
    for (const path of ['/usr/bin/prlimit', '/usr/sbin/prlimit', '/bin/prlimit']) {
      try {
        await access(path, constants.X_OK);
        return path;
      } catch {
        /* Try the next fixed system path; never search deployment PATH. */
      }
    }
  }
  throw new CourseRetrievalError(
    'Parser OS resource containment is unavailable; paste the syllabus text instead.',
  );
}

/** Internal launcher; accepts trusted program code only, never a request field. */
export async function runContainedCourseParser(
  kind: 'PDF' | 'HTML',
  program: string,
  body: Buffer,
  args: string[],
  maxOutputBytes: number,
  // Dependency seam for a missing/unsupported launcher; not an API option.
  launcher: () => Promise<string> = resourceLauncher,
): Promise<string> {
  let command: string;
  try {
    command = await launcher();
  } catch {
    throw new CourseRetrievalError(
      `${kind} OS resource containment is unavailable; paste the syllabus text instead.`,
    );
  }
  return new Promise((resolve, reject) => {
    const child = spawn(
      command,
      [
        `--as=${COURSE_PARSER_LIMITS.addressSpaceBytes}:${COURSE_PARSER_LIMITS.addressSpaceBytes}`,
        `--data=${COURSE_PARSER_LIMITS.dataBytes}:${COURSE_PARSER_LIMITS.dataBytes}`,
        `--cpu=${COURSE_PARSER_LIMITS.cpuSeconds}:${COURSE_PARSER_LIMITS.cpuSeconds}`,
        '--core=0:0',
        '--',
        process.execPath,
        '--jitless',
        '--max-old-space-size=96',
        '--max-semi-space-size=4',
        '-e',
        VERIFY_LIMITS + program,
        ...args,
      ],
      {
        // Fixed allocator settings reduce unnecessary virtual reservations. No
        // credentials, NODE_OPTIONS, search configuration or inherited loader.
        env: { MALLOC_ARENA_MAX: '2', UV_THREADPOOL_SIZE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let output = '';
    let outputBytes = 0;
    let failure: string | undefined;
    const stop = (reason: string) => {
      failure ??= reason;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(
      () => stop(`${kind} extraction exceeded its time limit; paste the syllabus text instead.`),
      COURSE_PARSER_LIMITS.wallMs,
    );
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      outputBytes += Buffer.byteLength(chunk);
      if (outputBytes > maxOutputBytes)
        stop(`${kind} extraction exceeded its output limit; paste the syllabus text instead.`);
      else output += chunk;
    });
    child.stderr.resume();
    child.once('error', () => {
      failure = `${kind} OS resource containment could not start; paste the syllabus text instead.`;
    });
    child.stdin.once('error', () =>
      stop(
        `${kind} extraction failed within its resource limits; paste the syllabus text instead.`,
      ),
    );
    child.once('close', (code) => {
      clearTimeout(timer);
      const header = 'COURSE_PARSER_LIMITS_V1\n';
      if (!output.startsWith(header))
        reject(
          new CourseRetrievalError(
            `${kind} OS resource containment could not be verified; paste the syllabus text instead.`,
          ),
        );
      else if (failure || code !== 0)
        reject(
          new CourseRetrievalError(
            failure ??
              `${kind} extraction failed within its OS resource limits; paste the syllabus text instead.`,
          ),
        );
      else resolve(output.slice(header.length));
    });
    child.stdin.end(body);
  });
}

export async function parseCourseDocument(
  kind: 'PDF' | 'HTML',
  body: Buffer,
  maxCharacters: number,
): Promise<{
  text: string;
  title?: string;
  pages?: number;
  resources: CourseParserResources;
}> {
  const output = await runContainedCourseParser(
    kind,
    kind === 'PDF' ? PDF_CHILD : HTML_CHILD,
    body,
    [
      kind === 'PDF' ? createRequire(import.meta.url).resolve('pdf-parse') : '',
      String(maxCharacters),
    ],
    (maxCharacters + 1) * 8 + 4096,
  );
  try {
    const result = JSON.parse(output);
    if (
      typeof result.text !== 'string' ||
      result.text.length > maxCharacters + 1 ||
      (kind === 'PDF' && !Number.isFinite(result.pages)) ||
      result.resources?.addressSpaceBytes !== COURSE_PARSER_LIMITS.addressSpaceBytes ||
      result.resources?.dataBytes !== COURSE_PARSER_LIMITS.dataBytes
    )
      throw new Error('Invalid parser output');
    return result;
  } catch {
    throw new CourseRetrievalError(
      `${kind} extraction returned invalid output; paste the syllabus text instead.`,
    );
  }
}

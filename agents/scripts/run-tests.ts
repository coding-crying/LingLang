import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

function collect(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['node_modules', 'dist', 'public'].includes(entry.name) ? [] : collect(path);
    }
    return entry.isFile() && /\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const pipecat = new Set(['src/dashboard/pipecat-cross-language.test.ts', 'src/lib/pipecat-session-store.test.ts']);
const postgres = new Set([...pipecat, 'src/lib/dashboard-sessions.test.ts', 'src/lib/fsrs-persistence.test.ts']);
const files = ['src', 'audit', 'scripts'].flatMap(collect).sort();
const db = files.filter(file => postgres.has(file) || file.endsWith('.integration.test.ts'));
const args = process.argv.slice(2);
const integration = args[0] === '--integration';
console.log(`DB-required (${db.length}; ${integration ? 'select one fixture' : 'not run offline'}):\n${db.join('\n')}`);
if (integration) {
  // Incompatible fixture guards and fresh-schema requirements rule out a single shared DB.
  const file = args[1];
  if (!file || args.length !== 2 || !db.includes(file)) throw Error('Use --integration <exact DB test path above>');
  const key = pipecat.has(file) ? 'PIPECAT_TEST_DATABASE_URL' : 'DATABASE_URL';
  const url = new URL(process.env[key] || 'postgres://invalid');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
      !url.port || ['5432', '5433'].includes(url.port) || !/^\/[\w-]*fixture[\w-]*$/.test(url.pathname) || url.search) {
    throw Error(`${key} must point to a disposable loopback fixture database on a dedicated port`);
  }
  if (file.endsWith('/grading-replay.integration.test.ts') && process.env.GRADING_FIXTURE_DB !== '1') {
    throw Error('grading replay also requires GRADING_FIXTURE_DB=1');
  }
} else {
  if (args.length) throw Error('Unexpected arguments; use --integration <file> for a DB test');
  process.env.DATABASE_URL = 'postgres://invalid:invalid@127.0.0.1:1/invalid';
  delete process.env.PIPECAT_TEST_DATABASE_URL;
}

const node: string[] = [], vitest: string[] = [], scripts: string[] = [];
for (const file of integration ? [args[1]!] : files.filter(file => !db.includes(file))) {
  const source = readFileSync(file, 'utf8');
  if (/from\s*['"]vitest['"]/.test(source)) vitest.push(file);
  else if (/from\s*['"]node:test['"]/.test(source)) node.push(file);
  else scripts.push(file);
}

function run(label: string, options: string[], paths: string[]): void {
  if (!paths.length) return;
  console.log(`${label}: ${paths.length} files`);
  const result = spawnSync(process.execPath, [...options, ...paths], { stdio: 'inherit' });
  if (result.error) console.error(result.error);
  if (result.status !== 0) {
    console.error(`${label}: failed (${result.signal ?? result.status})`);
    process.exitCode ||= result.status ?? 1;
  }
}

// Keep running after failures, including direct assertion scripts that call process.exit.
run('node:test', ['--import', 'tsx', '--test', '--test-concurrency=4'], node);
for (const file of scripts) run(file, ['--import', 'tsx'], [file]);
if (vitest.length) {
  const roots = ['node_modules', '../node_modules', join(realpathSync('node_modules'), '../../node_modules')];
  const cli = roots.map(root => join(root, 'vitest/vitest.mjs')).find(path => existsSync(path));
  if (!cli) throw Error('Missing local Vitest');
  run('vitest', [cli, 'run', '--no-cache'], vitest);
}

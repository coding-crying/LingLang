import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';

const includeIntegration = process.argv.includes('--include-integration');
const sourceRoot = join(process.cwd(), 'src');

function collect(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'public')
        return [];
      return collect(path);
    }
    if (!entry.isFile() || !entry.name.endsWith('.test.ts')) return [];
    if (!includeIntegration && entry.name.endsWith('.integration.test.ts')) return [];
    return [path];
  });
}

const files = collect(sourceRoot).sort();
const vitestFiles: string[] = [];
const nodeTestFiles: string[] = [];

for (const file of files) {
  const source = readFileSync(file, 'utf8');
  if (/from ['"]vitest['"]/.test(source)) vitestFiles.push(file);
  else nodeTestFiles.push(file);
}

// Run every runner even when an earlier one fails: a node:test failure must
// not hide Vitest results. Exit with the first non-zero status at the end.
let exitStatus = 0;
function run(command: string, subcommand: string, files: string[], label: string, options: string[] = []): void {
  // Never invoke a runner without explicit files: a bare `vitest run` would
  // execute every *.test.ts (including node:test files) under the wrong runner.
  if (files.length === 0) {
    console.log(`${label}: no files`);
    return;
  }
  console.log(`${label}: ${files.length} files`);
  const args = [subcommand, ...options, ...files];
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    cwd: process.cwd(),
    shell: command.endsWith('/.bin/tsx') || command.endsWith('/.bin/vitest'),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.log(`${label}: failed with status ${result.status ?? 'signal ' + result.signal}`);
    if (exitStatus === 0) exitStatus = result.status ?? 1;
  }
}

function localBin(name: string): string {
  const local = join(process.cwd(), 'node_modules');
  const candidates = [
    join(local, '.bin', name),
    join(process.cwd(), '..', 'node_modules', '.bin', name),
  ];
  // Frozen releases symlink agents/node_modules into a shared workspace copy
  // whose parent holds the workspace-level binaries (e.g. vitest).
  if (existsSync(local)) candidates.push(join(realpathSync(local), '..', '..', 'node_modules', '.bin', name));
  const path = candidates.find(existsSync);
  if (!path) throw new Error(`Cannot find local ${name} executable`);
  return path;
}

const tsx = localBin('tsx');
const vitest = localBin('vitest');
run(tsx, '--test', nodeTestFiles.map((file) => relative(process.cwd(), file)), 'node:test');
// A frozen release shares node_modules through a symlink; Vitest's default
// cache lives in node_modules/.vite, so never write it through shared deps.
const sharedDeps = existsSync('node_modules') && lstatSync('node_modules').isSymbolicLink();
run(vitest, 'run', vitestFiles.map((file) => relative(process.cwd(), file)), 'vitest',
  sharedDeps ? ['--cache=false'] : []);
process.exit(exitStatus);

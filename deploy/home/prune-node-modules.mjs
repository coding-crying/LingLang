// SPDX-FileCopyrightText: 2026 LingLang
//
// SPDX-License-Identifier: Apache-2.0
//
// Image-size step for Dockerfile.home: keep only the runtime dependency closure
// of the LingLang app in /app/node_modules/.pnpm and delete the rest (linters,
// bundlers, typedoc, turbo, extra TypeScript/esbuild copies, ...).
//
// The closure is computed from pnpm's own symlink graph, which is exactly what
// Node's resolver can reach: each .pnpm/<id>/node_modules/ holds the package
// plus symlinks to its declared dependencies.
//
// Roots = agents/package.json "dependencies" + RUNTIME_DEV (devDependencies
// that runtime code really imports: the dashboard runs under tsx, and zod and
// @livekit/rtc-node are imported by src/ outside tests).
//
// usage: node prune-node-modules.mjs /app [--dry-run]
import fs from 'node:fs';
import path from 'node:path';

const RUNTIME_DEV = ['tsx', 'zod', '@livekit/rtc-node'];
const root = path.resolve(process.argv[2] || '/app');
const dryRun = process.argv.includes('--dry-run');
const store = path.join(root, 'node_modules', '.pnpm');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'agents', 'package.json'), 'utf8'));
const roots = [...Object.keys(pkg.dependencies || {}), ...RUNTIME_DEV];

function storeId(real) {
  const rel = path.relative(store, real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep)[0];
}

function entries(dir) {
  // node_modules children, expanding @scope/ dirs
  let out = [];
  let names;
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (n === '.bin' || n === '.pnpm') continue;
    const p = path.join(dir, n);
    if (n.startsWith('@')) {
      try { for (const s of fs.readdirSync(p)) out.push(path.join(p, s)); } catch {}
    } else out.push(p);
  }
  return out;
}

const keep = new Set();
const seenDirs = new Set();
const queue = [];
const missing = [];
for (const name of roots) {
  const link = path.join(root, 'agents', 'node_modules', name);
  try { queue.push(fs.realpathSync(link)); } catch { missing.push(name); }
}
if (missing.length) {
  console.error(`prune: runtime roots not installed: ${missing.join(', ')}`);
  process.exit(2);
}
while (queue.length) {
  const real = queue.pop();
  if (seenDirs.has(real)) continue;
  seenDirs.add(real);
  const id = storeId(real);
  // Dependencies live next to the package (pnpm layout) or under its own
  // node_modules (workspace/linked packages).
  const depDir = id ? path.join(store, id, 'node_modules') : path.join(real, 'node_modules');
  if (id) keep.add(id);
  for (const e of entries(depDir)) {
    try { queue.push(fs.realpathSync(e)); } catch { /* dangling optional dep */ }
  }
}

let freed = 0;
let removed = 0;
function du(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return 0; }
  if (!st.isDirectory()) return st.size;
  let n = 0;
  for (const c of fs.readdirSync(p)) n += du(path.join(p, c));
  return n;
}
for (const id of fs.readdirSync(store)) {
  if (id === 'node_modules' || id === 'lock.yaml' || keep.has(id)) continue;
  const p = path.join(store, id);
  freed += du(p);
  removed++;
  if (!dryRun) fs.rmSync(p, { recursive: true, force: true });
}
// Drop hoisted/top-level symlinks that now dangle so nothing resolves half a package.
let dangling = 0;
for (const dir of [path.join(store, 'node_modules'), path.join(root, 'node_modules'), path.join(root, 'agents', 'node_modules')]) {
  for (const e of entries(dir)) {
    let st;
    try { st = fs.lstatSync(e); } catch { continue; }
    if (!st.isSymbolicLink()) continue;
    if (!fs.existsSync(e)) { dangling++; if (!dryRun) fs.unlinkSync(e); }
  }
}
console.log(`prune: kept ${keep.size} store packages, removed ${removed} (${(freed / 1048576).toFixed(0)} MiB), unlinked ${dangling} dangling links${dryRun ? ' [dry-run]' : ''}`);

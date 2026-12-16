import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

// LINGLANG_SW_KILL=1 builds a kill-switch worker at the same /sw.js URL and
// stops the page from registering one (see docs/pwa-updates.md).
const SW_KILL = process.env.LINGLANG_SW_KILL === '1';

/**
 * Emits sw.js from sw/sw.js (or sw/kill-switch.js) with a build id derived from
 * the bundle, and clears what an earlier build left behind in outDir so hashed
 * files do not pile up (emptyOutDir stays false: outDir's parent holds other files).
 */
function serviceWorkerPlugin(): Plugin {
  let outDir = '';
  return {
    name: 'linglang-service-worker',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    buildStart() {
      try {
        rmSync(join(outDir, 'assets'), { recursive: true, force: true });
        for (const f of readdirSync(outDir)) {
          if (f === 'registerSW.js' || /^workbox-.*\.js$/.test(f)) rmSync(join(outDir, f));
        }
      } catch {
        /* first build: nothing to clean */
      }
    },
    generateBundle(_options, bundle) {
      const hash = createHash('sha256');
      for (const name of Object.keys(bundle).sort()) {
        const item = bundle[name];
        hash.update(name).update(item.type === 'chunk' ? item.code : item.source);
      }
      const buildId = hash.digest('hex').slice(0, 12);
      const template = readFileSync(
        new URL(SW_KILL ? './sw/kill-switch.js' : './sw/sw.js', import.meta.url),
        'utf8',
      );
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: template.replaceAll('__BUILD_ID__', buildId) });
    },
  };
}

export default defineConfig({
  define: { __SW_KILL__: JSON.stringify(SW_KILL) },
  plugins: [
    react(),
    tailwindcss(),
    serviceWorkerPlugin(),
  ],
  build: {
    outDir: '../public/app',
    // 2026-06-25: BUGFIX. Previously `emptyOutDir: true` caused Vite to
    // wipe out the *parent* public/ directory (login.html, dashboard.html,
    // index.html, css/, js/) on every build, because Vite resolves
    // outDir relatively and treats it as a project root. Set to false and
    // manually clean the outDir child dir in the npm script if needed —
    // better to keep non-bundled assets safe.
    emptyOutDir: false,
    rollupOptions: {
      output: {
        // Content-hashed names: the server caches assets/ for a year, and a
        // deploy changes the names that index.html (no-cache) points at.
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
      },
    },
  },
  server: {
    port: 5174,
    proxy: {
      '/api': 'http://localhost:8392',
      '/login': 'http://localhost:8392',
    },
  },
});

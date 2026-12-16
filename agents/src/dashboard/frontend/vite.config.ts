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
        // assets/beta/ holds the separately deployed Early-access UI bundle
        // (uiChannelPlugin below); a stable build must not delete it.
        for (const f of readdirSync(join(outDir, 'assets'))) {
          if (f !== 'beta') rmSync(join(outDir, 'assets', f), { recursive: true, force: true });
        }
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

/**
 * UI channel (2026-11-29, kanban t_695b2434; moved into the build 2026-12-07).
 * An account with Early access on (Profile > Early access;
 * user_feature_preferences.beta_enabled) loads the beta UI bundle from
 * /assets/beta/index.{js,css}; everyone else loads this build's hashed bundle.
 * An error, a signed-out visitor, or no answer within 2.5 s falls back to
 * stable; so does a beta bundle that fails to load. Vite's own entry tags are
 * replaced by this loader, which applies the stylesheet before the app script
 * runs (the module is preloaded in parallel).
 */
function uiChannelLoader(stableJs: string, stableCss: string): string {
  const q = JSON.stringify;
  return `<style>:where(html){background:#111217}:where(html[data-theme=light]){background:#eceef3}</style>
  <script>
    (function () {
      var d = document, root = d.documentElement, done = false;
      var STABLE = { js: ${q(stableJs)}, css: ${q(stableCss)} };
      var BETA = { js: '/assets/beta/index.js', css: '/assets/beta/index.css' };
      function inject(b, onFail) {
        var pre = d.createElement('link');
        pre.rel = 'modulepreload'; pre.crossOrigin = ''; pre.href = b.js;
        d.head.appendChild(pre);
        var css = d.createElement('link'), started = false;
        css.rel = 'stylesheet'; css.crossOrigin = ''; css.href = b.css;
        function fail() { started = true; css.remove(); pre.remove(); onFail(); }
        function run() {
          if (started) return;
          started = true;
          var js = d.createElement('script');
          js.type = 'module'; js.crossOrigin = ''; js.src = b.js;
          if (onFail) js.onerror = function () { js.remove(); fail(); };
          d.head.appendChild(js);
        }
        css.onload = run;
        css.onerror = onFail ? fail : run;
        setTimeout(run, 8000);
        d.head.appendChild(css);
      }
      function load(beta) {
        if (done) return;
        done = true;
        root.dataset.uiChannel = beta ? 'beta' : 'stable';
        if (!beta) return inject(STABLE, null);
        inject(BETA, function () { root.dataset.uiChannel = 'stable-fallback'; inject(STABLE, null); });
      }
      try {
        setTimeout(function () { load(false); }, 2500);
        fetch('/api/me/early-access', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (s) { load(!!s && s.enabled === true); }, function () { load(false); });
      } catch (e) { load(false); }
    })();
  </script>`;
}

/**
 * Off by default since 2026-12-08: the Early-access UI (r7 daily talk ring,
 * streak, recap) is merged into this build, so everyone gets one bundle.
 * Set LINGLANG_UI_BETA=1 to build the loader again for a future UI beta.
 * The Early-access flag still routes calls to the beta tutor (server side).
 */
const UI_BETA = process.env.LINGLANG_UI_BETA === '1';

function uiChannelPlugin(): Plugin {
  return {
    name: 'linglang-ui-channel',
    apply: (_config, env) => UI_BETA && env.command === 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const js = html.match(/<script type="module" crossorigin src="(\/assets\/[^"]+\.js)"><\/script>\s*/);
        const css = html.match(/<link rel="stylesheet" crossorigin href="(\/assets\/[^"]+\.css)">\s*/);
        if (!js || !css) throw new Error('ui-channel: entry script or stylesheet tag not found in index.html');
        return html.replace(js[0], '').replace(css[0], '').replace('</head>', `  ${uiChannelLoader(js[1]!, css[1]!)}\n</head>`);
      },
    },
  };
}

export default defineConfig({
  define: { __SW_KILL__: JSON.stringify(SW_KILL) },
  plugins: [
    react(),
    tailwindcss(),
    serviceWorkerPlugin(),
    uiChannelPlugin(),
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

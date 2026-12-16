/* LingLang service worker. Generated into public/app/sw.js by vite.config.ts;
 * __BUILD_ID__ is a hash of the build's output, so every real deploy changes
 * these bytes and the browser installs the new worker.
 *
 * Deliberately small. It does NOT precache the app: the page and its assets
 * come from the network (index.html is no-cache, hashed assets are immutable),
 * so there is no second copy of the UI that can go stale. The worker exists to
 *   - keep the app installable,
 *   - show the last good shell if a launch happens offline,
 *   - take over from older workers immediately and tell open pages about it.
 */
const BUILD = '__BUILD_ID__';
const SHELL_CACHE = 'linglang-shell-' + BUILD;
const SHELL_URL = '/index.html';
const ACK_WAIT_MS = 600;

self.addEventListener('install', (event) => {
  self.skipWaiting();
  // Best effort: a failure here must never block the update from installing.
  event.waitUntil(
    (async () => {
      try {
        const res = await fetch(SHELL_URL, { cache: 'reload' });
        if (res.ok) await (await caches.open(SHELL_CACHE)).put(SHELL_URL, res);
      } catch (_) {}
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Every cache that is not this build's goes, including the old Workbox
      // precache (workbox-precache-v2-*) that pinned installed apps to old UI.
      for (const key of await caches.keys()) {
        if (key !== SHELL_CACHE) await caches.delete(key);
      }
      await self.clients.claim();
      // NOT awaited: a navigation cannot start until this worker has finished
      // activating, so waiting for it here would deadlock activation.
      void reloadLegacyPages();
    })(),
  );
});

// Network first for navigations; fall back to the saved shell only when the
// network itself fails. Everything else (assets, /api, SSE, LiveKit) is not
// intercepted at all, so it can never be served from here.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.mode !== 'navigate') return;
  event.respondWith(
    fetch(req).catch(async () => {
      const cached = await caches.match(SHELL_URL, { cacheName: SHELL_CACHE });
      return cached || Response.error();
    }),
  );
});

// Pages that were loaded by an OLDER build have no update prompt, so nobody
// would ever tell them to reload. Pages from this build answer the ping
// (src/pwa/register.ts) and handle the update themselves; a page that does not
// answer is a legacy page and is navigated to itself, which now hits the network.
async function reloadLegacyPages() {
  const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  await Promise.all(
    pages.map(async (page) => {
      const answered = await new Promise((resolve) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => resolve(false), ACK_WAIT_MS);
        channel.port1.onmessage = () => {
          clearTimeout(timer);
          resolve(true);
        };
        try {
          page.postMessage({ type: 'linglang-sw-activated', build: BUILD }, [channel.port2]);
        } catch (_) {
          clearTimeout(timer);
          resolve(false);
        }
      });
      if (!answered) {
        try {
          await page.navigate(page.url);
        } catch (_) {}
      }
    }),
  );
}

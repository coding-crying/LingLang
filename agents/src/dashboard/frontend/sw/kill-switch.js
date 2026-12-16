/* LingLang service-worker KILL SWITCH. Built in place of sw.js with
 * LINGLANG_SW_KILL=1 (see docs/pwa-updates.md). Served at the same URL, so
 * every phone that still has any older worker installed fetches this on its
 * next launch, runs it once, and ends up with no worker and no caches.
 * __BUILD_ID__ keeps the bytes unique per build so the browser always installs it.
 */
const BUILD = '__BUILD_ID__';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) await caches.delete(key);
      const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      await self.registration.unregister();
      // Reload open pages so they come from the network, not a dead worker.
      // Not awaited: navigation cannot start until activation has finished.
      for (const p of pages) p.navigate(p.url).catch(() => {});
    })(),
  );
});

// No fetch handler: every request goes straight to the network.

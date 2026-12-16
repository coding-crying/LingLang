/**
 * Service-worker registration and update plumbing.
 *
 * - Registers /sw.js (scope /dashboard, matching manifest.webmanifest) with
 *   updateViaCache:'none' so the worker script itself is never HTTP-cached.
 * - Asks the browser to check for a new worker whenever the app comes back to
 *   the foreground or the network returns. An installed app that was only
 *   backgrounded never navigates, so without this it would never look.
 * - When a new worker takes over a page that was already controlled, the page
 *   is stale: publish that to the UpdatePrompt instead of reloading under the
 *   user's feet (a call may be live).
 */
import { useSyncExternalStore } from 'react';

declare const __SW_KILL__: boolean;

const SW_URL = '/sw.js';
const SW_SCOPE = '/dashboard';
const MIN_CHECK_GAP_MS = 60_000;
const PERIODIC_CHECK_MS = 30 * 60_000;

let updateReady = false;
const listeners = new Set<() => void>();

function setUpdateReady() {
  if (updateReady) return;
  updateReady = true;
  listeners.forEach((l) => l());
}

export function useUpdateReady(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => updateReady,
    () => false,
  );
}

export function applyUpdate() {
  window.location.reload();
}

/**
 * Is the page on screen older than what the server serves now? A launch after a
 * deploy already gets the new index.html (navigations are network-first), so a
 * new worker taking over must not nag in that case. Compare the hashed asset
 * URLs the running document uses with those in the current index.html.
 * Offline or any failure answers "not stale": there is nothing to reload onto.
 */
async function pageIsStale(): Promise<boolean> {
  try {
    const res = await fetch('/index.html', { cache: 'no-store' });
    if (!res.ok) return false;
    const latest = new Set(Array.from((await res.text()).matchAll(/["'](\/assets\/[^"']+)["']/g), (m) => m[1]));
    const mine = new Set(
      Array.from(document.querySelectorAll('script[src], link[rel="stylesheet"][href]'))
        .map((el) => el.getAttribute('src') ?? el.getAttribute('href') ?? '')
        .filter((url) => url.startsWith('/assets/')),
    );
    if (latest.size === 0 || mine.size === 0) return false;
    return latest.size !== mine.size || [...latest].some((url) => !mine.has(url));
  } catch {
    return false;
  }
}

async function killExistingWorkers() {
  try {
    for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
    for (const key of await caches.keys()) await caches.delete(key);
  } catch {
    /* nothing to clean up */
  }
}

export function registerServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

  // Emergency build (LINGLANG_SW_KILL=1): do not register, remove what exists.
  if (__SW_KILL__) {
    void killExistingWorkers();
    return;
  }

  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller;

  // The worker pings pages when it activates. Answering says "I am a current
  // build and will handle the update myself"; silence gets the page reloaded.
  sw.addEventListener('message', (event: MessageEvent) => {
    if (event.data?.type === 'linglang-sw-activated') event.ports[0]?.postMessage('ack');
  });

  sw.addEventListener('controllerchange', () => {
    // First install claiming a fresh page is not an update.
    if (hadController) void pageIsStale().then((stale) => stale && setUpdateReady());
  });

  const start = async () => {
    let registration: ServiceWorkerRegistration;
    try {
      registration = await sw.register(SW_URL, { scope: SW_SCOPE, updateViaCache: 'none' });
    } catch {
      return; // unsupported context (private mode, http): the app works without it
    }

    let lastCheck = Date.now();
    const check = () => {
      if (Date.now() - lastCheck < MIN_CHECK_GAP_MS) return;
      lastCheck = Date.now();
      registration.update().catch(() => {});
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check();
    });
    window.addEventListener('online', check);
    window.setInterval(check, PERIODIC_CHECK_MS);
  };

  if (document.readyState === 'complete') void start();
  else window.addEventListener('load', () => void start(), { once: true });
}

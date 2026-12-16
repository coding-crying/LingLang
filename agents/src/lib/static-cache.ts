/**
 * Cache-Control policy for the dashboard SPA's static files.
 *
 * An installed PWA only picks up a deploy if the files that decide "which
 * build is this" are always revalidated, while the files whose names change
 * with their content can be cached forever:
 *
 *   index.html, sw.js, manifest.webmanifest  -> no-cache (revalidate every time)
 *   assets/<name>-<content hash>.<ext>        -> 1 year, immutable
 *   anything else (icons, fonts, previews)    -> undefined: leave Express' default
 *
 * Legacy un-hashed bundle names (assets/index.js, registerSW.js, workbox-*.js)
 * are also no-cache so a stray copy of an old build can never be pinned.
 */

const REVALIDATE = 'no-cache';
const IMMUTABLE = 'public, max-age=31536000, immutable';

// Vite's default hash is 8 chars of base64url ([A-Za-z0-9_-]); require >= 8 and
// a dash so "index.js" and "index-old.js" are not mistaken for hashed files.
const HASHED_ASSET = /^assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;
const ALWAYS_FRESH = /^(index\.html|sw\.js|manifest\.webmanifest|registerSW\.js|workbox-[^/]+\.js|assets\/index\.(js|css))$/;

/** `relPath` is relative to the SPA root (public/app), '/'-separated. */
export function dashboardCacheControl(relPath: string): string | undefined {
  const p = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (ALWAYS_FRESH.test(p)) return REVALIDATE;
  if (HASHED_ASSET.test(p)) return IMMUTABLE;
  return undefined;
}

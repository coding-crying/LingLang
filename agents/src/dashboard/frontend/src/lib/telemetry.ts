/**
 * Content-free client telemetry. Does nothing unless the server says it is on
 * (GET /api/telemetry/config) and the person has not opted out on this device.
 * Events are an allowlisted name plus enum/number props; see agents/src/lib/telemetry/events.ts.
 * Never put text the person said or typed, URLs or error messages in `props`.
 */
export type TelemetryProps = Record<string, string | number>;
interface Queued { name: string; props?: TelemetryProps }

export interface TelemetryDeps {
  fetchConfig: () => Promise<{ enabled: boolean }>;
  send: (payload: { events: Queued[]; build: string | null }) => boolean;
  optedOut: () => boolean;
  build: string | null;
}

const MAX_QUEUE = 100;
const BATCH = 50;

export function createTelemetry(deps: TelemetryDeps) {
  let state: 'unknown' | 'on' | 'off' = 'unknown';
  let queue: Queued[] = [];
  let loading: Promise<void> | null = null;

  const load = () => (loading ??= deps.fetchConfig().then((c) => { state = c.enabled ? 'on' : 'off'; }).catch(() => { state = 'off'; }));

  function track(name: string, props?: TelemetryProps): void {
    if (state === 'off' || deps.optedOut()) return;
    queue.push({ name, props });
    if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
  }

  /** Send what is queued; safe to call on pagehide. Drops the queue when telemetry is off. */
  async function flush(): Promise<void> {
    await load();
    if (state !== 'on' || deps.optedOut()) { queue = []; return; }
    while (queue.length) {
      const events = queue.splice(0, BATCH);
      if (!deps.send({ events, build: deps.build })) { queue = [...events, ...queue].slice(-MAX_QUEUE); return; }
    }
  }

  return { track, flush, start: load };
}

const OPT_OUT_KEY = 'll-telemetry-optout';

function browserDeps(): TelemetryDeps {
  const build = (document.querySelector('script[src*="/assets/index-"]') as HTMLScriptElement | null)?.src.match(/index-([A-Za-z0-9_-]{4,40})\.js/)?.[1] ?? null;
  return {
    build,
    fetchConfig: async () => {
      const res = await fetch('/api/telemetry/config', { credentials: 'same-origin' });
      if (!res.ok) throw new Error('config');
      return res.json();
    },
    send: (payload) => navigator.sendBeacon?.('/api/telemetry', new Blob([JSON.stringify(payload)], { type: 'application/json' })) ?? false,
    optedOut: () => { try { return localStorage.getItem(OPT_OUT_KEY) === '1'; } catch { return false; } },
  };
}

let instance: ReturnType<typeof createTelemetry> | null = null;

/** Call once after sign-in. */
export function initTelemetry(): void {
  if (instance || typeof window === 'undefined') return;
  instance = createTelemetry(browserDeps());
  void instance.start();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void instance?.flush(); });
  window.setInterval(() => void instance?.flush(), 30_000);
}

export const track = (name: string, props?: TelemetryProps): void => instance?.track(name, props);

export function setTelemetryOptOut(optOut: boolean): void {
  try { optOut ? localStorage.setItem(OPT_OUT_KEY, '1') : localStorage.removeItem(OPT_OUT_KEY); } catch { /* storage unavailable */ }
}

/**
 * Geometry and easing for the daily talk ring. Pure functions, no DOM, so they
 * are covered by node tests (talk-ring.test.ts).
 *
 * The ring is a circle of radius RING_R drawn with pathLength=100, so every
 * length below is in "path units": 100 is the whole circle. The ring is split
 * into one segment per minute of the daily goal; each segment fills on its own
 * and carries its own colour, which gives the warm coral-to-amber sweep.
 * Strokes use round caps, which overhang each dash by half the stroke width, so
 * dashes are shortened by that overhang to keep the visible gaps even.
 */
export const RING_R = 46;
const CIRCUMFERENCE = 2 * Math.PI * RING_R;

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);

/** One segment per minute of the goal, between 1 and 8. Falls back to 5. */
export function segmentsForTarget(targetSeconds: number | undefined | null): number {
  if (!targetSeconds || !Number.isFinite(targetSeconds) || targetSeconds <= 0) return 5;
  return Math.max(1, Math.min(8, Math.round(targetSeconds / 60)));
}

export interface RingLayout {
  /** Number of segments. */
  n: number;
  /** Path units from the start of one segment to the start of the next. */
  pitch: number;
  /** Visible gap between segments, caps included. */
  gap: number;
  /** Length of the dash to draw (visible length minus both cap overhangs). */
  dash: number;
  /** Where the dash for segment i starts, in path units. */
  start: (i: number) => number;
  /** Visible length of a segment, caps included. */
  visible: number;
}

/**
 * @param n number of segments
 * @param strokeWidth stroke width in viewBox units (decides the cap overhang)
 * @param gapUnits visible gap between segments in path units; ignored for n = 1
 */
export function ringLayout(n: number, strokeWidth: number, gapUnits: number): RingLayout {
  const count = Math.max(1, Math.floor(n));
  const pitch = 100 / count;
  if (count === 1) return { n: 1, pitch, gap: 0, dash: 100, visible: 100, start: () => 0 };
  const overhang = strokeWidth / 2 / (CIRCUMFERENCE / 100);
  const gap = Math.min(gapUnits, pitch * 0.6);
  const visible = pitch - gap;
  const dash = Math.max(0.01, visible - 2 * overhang);
  return { n: count, pitch, gap, dash, visible, start: (i) => i * pitch + gap / 2 + overhang };
}

/** How full segment i is (0 to 1) when the whole ring is at `progress`. */
export function segmentFill(progress: number, i: number, n: number): number {
  return clamp01(clamp01(progress) * n - i);
}

/** Where the leading edge of the fill sits, in path units from the start. */
export function headPosition(progress: number, layout: RingLayout): number {
  const p = clamp01(progress);
  const i = Math.min(layout.n - 1, Math.floor(p * layout.n));
  const f = segmentFill(p, i, layout.n);
  return layout.start(i) + layout.dash * f;
}

/**
 * One frame of exponential approach toward `target`. Frame-rate independent
 * (depends on elapsed seconds, not frame count). Snaps once it is close enough
 * that the difference would not be visible, so animation loops can stop.
 */
export function approach(current: number, target: number, dtSeconds: number, rate = 7): number {
  const diff = target - current;
  if (Math.abs(diff) < 1e-4) return target;
  const dt = Math.max(0, Math.min(0.25, dtSeconds));
  return current + diff * (1 - Math.exp(-rate * dt));
}

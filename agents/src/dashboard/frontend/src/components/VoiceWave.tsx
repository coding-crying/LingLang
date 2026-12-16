import type { CSSProperties } from 'react';

/**
 * The voice-bars motif as real bars. With no `level` it drifts on its own
 * (idle); given a level (0..1) it is a meter and every bar follows that level.
 * Decorative for assistive tech: mic and tutor state are always stated in text
 * by the status line next to it.
 */
function shape(count: number): number[] {
  const out: number[] = [];
  let seed = 7;
  for (let i = 0; i < count; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const jitter = 0.72 + ((seed % 1000) / 1000) * 0.28;
    const x = count === 1 ? 0 : (i / (count - 1)) * 2 - 1;
    const bell = Math.exp(-2.6 * x * x);
    out.push(Number((0.16 + 0.84 * bell * jitter).toFixed(3)));
  }
  return out;
}
const SHAPES = new Map<number, number[]>();
function shapeFor(count: number): number[] {
  let s = SHAPES.get(count);
  if (!s) SHAPES.set(count, (s = shape(count)));
  return s;
}

export type VoiceWaveTone = 'idle' | 'rest' | 'learner' | 'tutor';

export function VoiceWave({
  bars = 41,
  level,
  tone = 'idle',
  className = '',
}: {
  bars?: number;
  level?: number;
  tone?: VoiceWaveTone;
  className?: string;
}) {
  const heights = shapeFor(bars);
  const metered = level !== undefined;
  const l = metered && Number.isFinite(level) ? Math.min(1, Math.max(0, level * 1.6)) : 0;
  return (
    <div
      className={`voice-wave ${className}`.trim()}
      data-tone={tone}
      data-metered={metered ? 'true' : 'false'}
      aria-hidden="true"
    >
      {heights.map((h, i) => (
        <span
          key={i}
          style={
            {
              '--h': h,
              '--i': i,
              ...(metered ? { transform: `scaleY(${Math.max(0.14, l * h).toFixed(3)})` } : null),
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}

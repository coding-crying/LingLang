import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { RING_R, approach, headPosition, ringLayout, segmentFill } from '../lib/talk-ring';

const reducedMotion = () =>
  typeof window === 'undefined' ||
  typeof window.matchMedia !== 'function' ||
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The value on screen, eased toward `target`. The call clock ticks once a
 * second and the server figure arrives in chunks, so without this the ring
 * would creep in steps and jump after a call. It also gives the ring a sweep
 * when it first appears. Under reduced motion it follows `target` directly.
 */
function useEased(target: number): number {
  const [shown, setShown] = useState(() => (reducedMotion() ? target : 0));
  const current = useRef(shown);
  useEffect(() => {
    if (reducedMotion() || typeof requestAnimationFrame !== 'function') {
      current.current = target;
      setShown(target);
      return;
    }
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const next = approach(current.current, target, (now - last) / 1000);
      last = now;
      current.current = next;
      setShown(next);
      if (next !== target) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

const SPARKS = 10;
const clamp01 = (x: number) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);

/**
 * Today's talk time as a ring: one segment per minute of the goal, filling
 * coral to amber, with a glowing head at the leading edge. Reaching the goal
 * turns the segments green in a wave, runs a shine around the ring and throws
 * a short burst of sparks. The mini variant (class `talk-ring-mini`, used in
 * chips and the call rail) is a plain continuous ring.
 *
 * Decorative only: the same figures are always written out as text beside it.
 */
export function TalkRing({
  progress,
  className,
  segments = 5,
}: {
  progress: number;
  className?: string;
  segments?: number;
}) {
  const mini = !!className && className.includes('talk-ring-mini');
  const target = clamp01(progress);
  const shown = useEased(target);
  const layout = useMemo(() => (mini ? ringLayout(1, 14, 0) : ringLayout(segments, 3.6, 3.4)), [mini, segments]);
  const complete = target >= 1;

  // Sparks only when the goal is crossed while the ring is on screen, not
  // every time a ring that is already full appears.
  const before = useRef(target);
  const [burst, setBurst] = useState(0);
  useEffect(() => {
    if (before.current < 1 && target >= 1 && !reducedMotion()) setBurst((b) => b + 1);
    before.current = target;
  }, [target]);

  const showHead = !mini && shown > 0.002 && shown < 0.998;
  const head = headPosition(shown, layout) * 3.6;

  return (
    <svg
      className={className ? `talk-ring ${className}` : 'talk-ring'}
      viewBox="0 0 100 100"
      aria-hidden="true"
      data-complete={complete}
      data-empty={target === 0}
    >
      {Array.from({ length: layout.n }, (_, i) => {
        const fill = segmentFill(shown, i, layout.n);
        const offset = -layout.start(i);
        const mix = layout.n > 1 ? (i / (layout.n - 1)) * 100 : 0;
        const style = {
          '--i': i,
          '--seg': `color-mix(in oklab, var(--coral), var(--amber) ${mix}%)`,
        } as CSSProperties;
        return (
          <g key={i} style={style}>
            <circle className="talk-ring-track" cx="50" cy="50" r={RING_R} pathLength={100} strokeDasharray={`${layout.dash} 100`} strokeDashoffset={offset} />
            {fill > 1e-3 && (
              <circle className="talk-ring-fill" cx="50" cy="50" r={RING_R} pathLength={100} strokeDasharray={`${layout.dash * fill} 100`} strokeDashoffset={offset} />
            )}
          </g>
        );
      })}
      {showHead && (
        <g className="talk-ring-head" style={{ transform: `rotate(${head}deg)` }}>
          <circle className="talk-ring-head-glow" cx={50 + RING_R} cy="50" r="5" />
          <circle className="talk-ring-head-core" cx={50 + RING_R} cy="50" r="1.8" />
        </g>
      )}
      <circle className="talk-ring-shine" cx="50" cy="50" r={RING_R} pathLength={100} strokeDasharray="7 93" />
      {burst > 0 && (
        <g key={burst} className="talk-ring-burst">
          {Array.from({ length: SPARKS }, (_, k) => (
            <circle key={k} className="talk-ring-spark" cx="50" cy="50" r="1.7" style={{ '--a': `${(360 / SPARKS) * k}deg`, '--k': k } as CSSProperties} />
          ))}
        </g>
      )}
    </svg>
  );
}

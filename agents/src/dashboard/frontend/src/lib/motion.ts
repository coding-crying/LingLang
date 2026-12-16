import { flushSync } from 'react-dom';

type TransitionDocument = Document & { startViewTransition?: (update: () => void) => unknown };

/**
 * Run a state update as a View Transition when the browser supports it and the
 * learner has not asked for reduced motion; otherwise run it directly.
 * Presentation only: the update itself is identical either way.
 */
export function withViewTransition(update: () => void): void {
  const doc = typeof document === 'undefined' ? null : (document as TransitionDocument);
  const reduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!doc?.startViewTransition || reduced || doc.visibilityState === 'hidden') {
    update();
    return;
  }
  try {
    doc.startViewTransition(() => flushSync(update));
  } catch {
    update();
  }
}

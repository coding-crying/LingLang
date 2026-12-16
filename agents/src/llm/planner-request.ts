/**
 * The planner's single chat-completions call, plus its failure disposition.
 * Extracted from tutor-event-driven.ts so the HTTP boundary is testable.
 * Sends exactly the caller's route (url, model, key) and payload — no
 * fallback, substitution or extra provider fields are added here.
 */
import {
  type ProviderFailure,
  type ProviderRoute,
  ProviderRequestError,
  providerPauseFor,
  readProviderFailure,
  recordProviderFailure,
} from './provider-failure.js';

export async function postPlannerCompletion(
  route: ProviderRoute & { key: string },
  payload: unknown,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<any> {
  const paused = providerPauseFor(route);
  if (paused) throw new ProviderRequestError('planner', paused);
  const resp = await fetchImpl(`${route.url}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      ...(route.key ? { Authorization: `Bearer ${route.key}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  // Status before body: a non-JSON error page must not mask the status.
  if (!resp.ok) {
    const failure = await readProviderFailure(resp, route);
    recordProviderFailure(route, failure);
    throw new ProviderRequestError('planner', failure);
  }
  return resp.json();
}

export interface PlannerFailureDisposition {
  disposition: string;
  nextAt: number;
  providerFailure?: ProviderFailure;
}

const LEGACY_RETRY_MS = 30_000;

/**
 * Same dispositions as before for every non-provider error. A non-retryable
 * provider failure (credit, key cap, auth) is reported as such and waits out
 * the route pause instead of being counted as an ordinary retry.
 */
export function plannerFailureDisposition(
  planErr: unknown,
  ctx: { timedOut: boolean; attempts: number; now: number; pauseMs: number },
): PlannerFailureDisposition {
  const providerFailure = planErr instanceof ProviderRequestError ? planErr.failure : undefined;
  if (!ctx.timedOut && providerFailure && !providerFailure.retryable) {
    const until = providerFailure.pausedUntil ?? ctx.now + ctx.pauseMs;
    return {
      disposition: `provider_${providerFailure.kind}`,
      nextAt: Math.max(ctx.now + LEGACY_RETRY_MS, until),
      providerFailure,
    };
  }
  return {
    disposition: ctx.timedOut
      ? 'timeout_outcome_unknown'
      : String(planErr).includes('planner_effect_outcome_unknown')
        ? 'effect_outcome_unknown'
        : ctx.attempts >= 2
          ? 'retry_exhausted'
          : 'retryable_failure',
    nextAt: ctx.now + LEGACY_RETRY_MS,
    ...(providerFailure ? { providerFailure } : {}),
  };
}

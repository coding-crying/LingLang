// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0

/**
 * What the processor's `onboarding_signal` trigger is allowed to write into a
 * learner's intake row.
 *
 * Live 2026-12-10 (first call of a brand-new account): the processor model
 * returned `value=":{"` for an onboarding_signal, JSON.parse threw, and the
 * learner's stated goal was lost. The trigger now carries a structured
 * `onboarding` object (no JSON-inside-a-string), `value` is still accepted for
 * older output, and anything that is not one of the documented fields is dropped
 * rather than saved, so a hallucinated field never reaches the intake row.
 */

export const PRIOR_STUDY = ['none', 'self_taught', 'class', 'immersion', 'heritage'] as const;
export const GOALS = ['travel', 'work', 'heritage', 'media', 'academic', 'other'] as const;
export const SELF_RATED = ['pre_a1', 'a1', 'a2', 'b1', 'b2', 'c1', 'c2'] as const;

export interface OnboardingSignalFields {
  priorStudy?: (typeof PRIOR_STUDY)[number];
  studyDetails?: string;
  goals?: (typeof GOALS)[number][];
  goalDetails?: string;
  selfRatedLevel?: (typeof SELF_RATED)[number];
}

const TEXT_MAX = 300;

function pick<T extends string>(allowed: readonly T[], v: unknown): T | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return (allowed as readonly string[]).includes(s) ? (s as T) : undefined;
}

function text(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().slice(0, TEXT_MAX);
  return s.length >= 2 ? s : undefined;
}

/** First balanced {...} in a string, or null. Handles prose or a stray prefix such as `:{`. */
function firstObjectText(raw: string): string | null {
  const start = raw.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < raw.length; i++) {
    const c = raw[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return raw.slice(start, i + 1);
  }
  return null;
}

function asObject(trigger: { value?: unknown; onboarding?: unknown }): Record<string, unknown> | null {
  if (trigger.onboarding && typeof trigger.onboarding === 'object' && !Array.isArray(trigger.onboarding)) {
    return trigger.onboarding as Record<string, unknown>;
  }
  const v = trigger.value;
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v !== 'string') return null;
  for (const candidate of [v, firstObjectText(v)]) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/** Documented fields only; null when nothing usable survives (the caller skips the write). */
export function parseOnboardingSignal(trigger: {
  value?: unknown;
  onboarding?: unknown;
}): OnboardingSignalFields | null {
  const obj = asObject(trigger);
  if (!obj) return null;
  const out: OnboardingSignalFields = {};
  const priorStudy = pick(PRIOR_STUDY, obj.priorStudy);
  if (priorStudy) out.priorStudy = priorStudy;
  const studyDetails = text(obj.studyDetails);
  if (studyDetails) out.studyDetails = studyDetails;
  const rawGoals = Array.isArray(obj.goals) ? obj.goals : typeof obj.goals === 'string' ? [obj.goals] : [];
  const goals = [...new Set(rawGoals.map((g) => pick(GOALS, g)).filter((g): g is (typeof GOALS)[number] => !!g))];
  if (goals.length) out.goals = goals;
  const goalDetails = text(obj.goalDetails);
  if (goalDetails) out.goalDetails = goalDetails;
  const selfRatedLevel = pick(SELF_RATED, obj.selfRatedLevel);
  if (selfRatedLevel) out.selfRatedLevel = selfRatedLevel;
  return Object.keys(out).length ? out : null;
}

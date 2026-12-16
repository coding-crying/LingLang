// SPDX-License-Identifier: Apache-2.0
/**
 * Decision-model criteria for the judgments code handles badly (shadow only).
 *
 * For each word the processor returned, ask a decision model (Liquid d1.x: one forward pass, zero generated tokens,
 * calibrated yes/no probabilities) the questions regexes cannot answer: is the word being asked about, only a
 * mention (name/title/quote), or just supplied by the tutor? The verdict is LOGGED next to what production did.
 * It never changes a grade. Rule thresholds below are a versioned proposal from the 2026-12-10 monster test
 * (n=163 target-language items, silver labels) and are not approved for enforcement.
 */
export const CRITERIA_RULE_VERSION = 'v1-2026-12-10';
export const CRITERIA_THRESHOLDS = { askedAbout: 0.5, mentionOnly: 0.8, supplied: 0.9 } as const;

export interface CriteriaAnswers {
  askedAbout: number;
  mentionOnly: number;
  supplied: number;
  confused: number;
  targetWord: number;
  unaided: number;
}
export interface CriteriaVerdict {
  ok: boolean;
  model: string;
  ms: number;
  cost: number | null;
  answers?: CriteriaAnswers;
  error?: string;
  ruleVersion: string;
  wouldBlock?: boolean;
  /** Which criteria tripped (empty when none). */
  tripped?: string[];
}
export interface CriteriaConfig {
  url: string;
  key: string;
  model: string;
  timeoutMs: number;
  /** Words scored per learner turn; the rest are logged unscored. */
  maxWords: number;
}
export interface CriteriaInput {
  form: string;
  lemma: string;
  languageName: string;
  learnerText: string;
  tutorRecentText?: string;
  priorLearnerTexts?: string[];
}

/** Off unless LINGLANG_DECISION_CRITERIA_SHADOW=1 and a key exists. Same endpoint/key as the planner decision shadow. */
export function criteriaShadowConfig(env: Record<string, string | undefined>): CriteriaConfig | null {
  if (env.LINGLANG_DECISION_CRITERIA_SHADOW !== '1') return null;
  const key = (env.LINGLANG_DECISION_KEY || env.CLOUD_PROCESSOR_LLM_KEY || '').trim();
  if (!key) return null;
  const timeoutMs = Number(env.LINGLANG_DECISION_TIMEOUT_MS);
  const maxWords = Number(env.LINGLANG_DECISION_CRITERIA_MAX_WORDS);
  return {
    url: env.LINGLANG_DECISION_URL || 'https://openrouter.ai/api/alpha/decisions',
    key,
    model: env.LINGLANG_DECISION_MODEL || 'liquid/d1.3-ultra',
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 6000,
    maxWords: Number.isFinite(maxWords) && maxWords > 0 ? Math.floor(maxWords) : 12,
  };
}

export function criteriaState(input: CriteriaInput): string {
  const prior = (input.priorLearnerTexts ?? []).slice(-3).map((t) => `learner: ${t.slice(0, 400)}`).join('\n') || '(none)';
  return [
    `A learner is practising ${input.languageName} with a tutor. Judge the word "${input.form}" in the FINAL learner turn only.`,
    '',
    `Tutor's words just before the final learner turn: ${input.tutorRecentText?.trim().slice(0, 900) || '(none)'}`,
    '',
    `Recent learner turns, oldest first:\n${prior}`,
    '',
    `>>> FINAL learner turn: ${input.learnerText.slice(0, 600)}`,
  ].join('\n');
}

const noul = (instructions: string) => ({ type: 'noul' as const, instructions });
export function criteriaQuestions(input: Pick<CriteriaInput, 'form' | 'languageName'>): Record<string, { type: 'noul'; instructions: string }> {
  const w = input.form;
  const L = input.languageName;
  return {
    asked_about: noul(`Is "${w}" the word the learner is asking about (what it means, how to say it), or a word they are only repeating while trying to understand it?`),
    mention_only: noul(`Is "${w}" only part of a name, title, quotation, or a word being talked ABOUT, rather than used to express the learner's own meaning?`),
    supplied: noul(`Did the tutor say "${w}" (or another form of it) in the tutor's last two turns, so the learner may just be repeating it?`),
    confused: noul(`Does the learner appear not to understand something at this point (asking for help, repeating a word they were just explained, saying they don't understand)?`),
    target_word: noul(`Is "${w}" a word of ${L} as used here (not a word of another language, a person or place name, or speech-recognition junk)?`),
    unaided: noul(`Did the learner produce "${w}" on their own recall, rather than copying it from the tutor or being handed it?`),
  };
}

export function parseCriteria(body: unknown): CriteriaAnswers | null {
  const a = (body as { answers?: Record<string, { noul?: unknown }> } | null)?.answers;
  if (!a) return null;
  const p = (k: string): number | null => (typeof a[k]?.noul === 'number' && Number.isFinite(a[k]!.noul as number) ? (a[k]!.noul as number) : null);
  const out = {
    askedAbout: p('asked_about'), mentionOnly: p('mention_only'), supplied: p('supplied'),
    confused: p('confused'), targetWord: p('target_word'), unaided: p('unaided'),
  };
  return Object.values(out).every((v) => v !== null) ? (out as CriteriaAnswers) : null;
}

/** Which of the three blocking criteria trip (shadow proposal). Pure. */
export function criteriaTripped(a: CriteriaAnswers): string[] {
  const t: string[] = [];
  if (a.askedAbout >= CRITERIA_THRESHOLDS.askedAbout) t.push('asked_about');
  if (a.mentionOnly >= CRITERIA_THRESHOLDS.mentionOnly) t.push('mention_only');
  if (a.supplied >= CRITERIA_THRESHOLDS.supplied) t.push('supplied');
  return t;
}

/** One call, one timeout, no retry. Never throws: a failure is a value. */
export async function scoreCriteria(
  input: CriteriaInput,
  config: CriteriaConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<CriteriaVerdict> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  const base = { model: config.model, ruleVersion: CRITERIA_RULE_VERSION };
  try {
    const response = await fetchImpl(config.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: config.model, state: criteriaState(input), questions: criteriaQuestions(input) }),
      signal: controller.signal,
    });
    const ms = Date.now() - started;
    if (!response.ok) return { ...base, ok: false, ms, cost: null, error: `HTTP ${response.status}` };
    const body = (await response.json()) as { usage?: { cost?: number } };
    const answers = parseCriteria(body);
    if (!answers) return { ...base, ok: false, ms, cost: null, error: 'unusable answer' };
    const tripped = criteriaTripped(answers);
    return {
      ...base, ok: true, ms, answers, tripped, wouldBlock: tripped.length > 0,
      cost: typeof body.usage?.cost === 'number' ? body.usage.cost : null,
    };
  } catch (error) {
    return { ...base, ok: false, ms: Date.now() - started, cost: null, error: (error instanceof Error ? error.message : String(error)).slice(0, 120) };
  } finally {
    clearTimeout(timer);
  }
}

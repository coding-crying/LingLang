/**
 * Decision model, shadow mode.
 *
 * After each tutor reply a small decision model (Liquid d1.3-ultra by default)
 * answers a fixed set of questions about the last few lines of the call and
 * returns a probability for each. In shadow mode the answers are only logged:
 * nothing here reaches the tutor, the planner, the grader or the database.
 *
 * Design: workspaces/fable-architecture-20261202/BRIDGE.md, "The decision model".
 * The rule that matters when this stops being a shadow: a wake goes up to the
 * planner, never across to the tutor.
 */

export type DecisionRole = 'tutor' | 'learner_a' | 'learner_b';
export interface DecisionLine {
  role: DecisionRole;
  text: string;
}

export interface DecisionAnswers {
  /** P(the learner said something in the target language since the last tutor reply) */
  spokeTarget: number;
  /** P(the learner's latest explicit request has not been done) */
  unanswered: number;
  lost: number;
  frustrated: number;
  askedChange: number;
  /** P(the tutor's latest reply is in a third language) */
  wrongLanguage: number;
}

export type DecisionWake =
  | 'unanswered'
  | 'lost'
  | 'frustrated'
  | 'asked_change'
  | 'wrong_language'
  | 'not_speaking';

export interface DecisionQuestion {
  type: 'noul' | 'choice';
  instructions: string;
  criteria?: Record<string, string>;
}

export const DECISION_WINDOW_LINES = 16;
const MAX_LINE_CHARS = 400;
/** Turns without target-language speech before `not_speaking` wakes. */
export const NOT_SPEAKING_TURNS = 4;
/** With a code count available, the model's "spoke" answer only counts above this. */
const SURE_SPOKE = 0.7;

const ROLE_LABEL: Record<DecisionRole, string> = {
  tutor: 'tutor',
  learner_a: 'learner (heard by recogniser A)',
  learner_b: 'learner (heard by recogniser B)',
};

/** The last few lines of the call, as the decision model will read them. */
export class DecisionWindow {
  private readonly buffer: DecisionLine[] = [];
  constructor(private readonly size = DECISION_WINDOW_LINES) {}

  push(line: DecisionLine): void {
    const text = line.text.replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_CHARS);
    if (!text) return;
    // With no separate recogniser the same caption arrives twice; keep one.
    const last = this.buffer.at(-1);
    if (last && last.role !== 'tutor' && line.role !== 'tutor' && last.text === text) return;
    this.buffer.push({ role: line.role, text });
    while (this.buffer.length > this.size) this.buffer.shift();
  }

  lines(): DecisionLine[] {
    return this.buffer.slice();
  }
}

/**
 * Maps an emitted worker event to a line of the call, or null. Reading the
 * event stream keeps the shadow out of the transcription and reply code.
 */
export function decisionLineFromEvent(type: string, data: Record<string, unknown>): DecisionLine | null {
  if (type === 'agent.reply' && typeof data.text === 'string') return { role: 'tutor', text: data.text };
  if (type === 'user.transcript' && data.isFinal === true && typeof data.text === 'string') {
    return { role: 'learner_a', text: data.text };
  }
  if (type === 'rt.gemini_raw_utterance' && typeof data.detail === 'string') {
    const match = /\btext=("(?:[^"\\]|\\.)*")\s*$/.exec(data.detail);
    if (!match) return null;
    try {
      const text = JSON.parse(match[1]);
      return typeof text === 'string' ? { role: 'learner_b', text } : null;
    } catch {
      return null;
    }
  }
  return null;
}

const PLANNER_LABEL: Record<DecisionRole, string> = {
  tutor: 'Tutor',
  learner_a: 'User (recogniser A)',
  learner_b: 'User (recogniser B)',
};

/** The same lines, labelled the way the planner's prompt expects its history. */
export function formatPlannerTranscript(lines: DecisionLine[]): string {
  return lines.map((line) => `${PLANNER_LABEL[line.role]}: ${line.text}`).join('\n');
}

export function buildDecisionState(
  lines: DecisionLine[],
  targetLanguage: string,
  nativeLanguage: string,
): string {
  const head =
    `Excerpt from a live voice call between an AI language tutor and a learner. ` +
    `The learner's native language is ${nativeLanguage} and they are learning ${targetLanguage}. ` +
    `Learner lines are automatic transcriptions of speech and may contain recognition errors; ` +
    `when two recognisers are shown they heard the same speech. ` +
    `The excerpt ends with the tutor's latest reply.`;
  return `${head}\n\n${lines.map((line) => `${ROLE_LABEL[line.role]}: ${line.text}`).join('\n')}`;
}

/** The wording here is what was run in the 2026-12-02 shadow test; change it only with a re-run. */
export function decisionQuestions(
  targetLanguage: string,
  nativeLanguage: string,
): Record<string, DecisionQuestion> {
  return {
    spoke_target: {
      type: 'noul',
      instructions: `Since the tutor's previous reply, did the learner say at least one word or phrase in ${targetLanguage} (not ${nativeLanguage})?`,
    },
    request: {
      type: 'choice',
      instructions:
        "Consider the learner's most recent explicit request in this excerpt (something they asked the tutor to teach, explain, do or change). What is its status after the tutor's latest reply?",
      criteria: {
        none: 'the learner has made no explicit request in this excerpt',
        answered: 'the tutor has done what the learner asked, or is clearly doing it',
        unanswered:
          'the learner asked for something and the tutor has not done it, or has moved on to something else',
      },
    },
    lost: { type: 'noul', instructions: 'Does the learner seem lost or confused about what is going on?' },
    frustrated: { type: 'noul', instructions: 'Does the learner seem frustrated, annoyed or bored?' },
    asked_change: {
      type: 'noul',
      instructions:
        'In their most recent turns, did the learner ask to change something about the session: the topic, the difficulty, the pace, the kind of activity, or to stop?',
    },
    tutor_wrong_language: {
      type: 'noul',
      instructions: `Is the tutor's latest reply written in a language other than ${nativeLanguage} or ${targetLanguage}?`,
    },
  };
}

function probability(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

/** Null unless every question came back as a probability in 0..1. */
export function parseDecisionAnswers(body: unknown): DecisionAnswers | null {
  const answers = (body as { answers?: Record<string, any> } | null)?.answers;
  if (!answers || typeof answers !== 'object') return null;
  const parsed = {
    spokeTarget: probability(answers.spoke_target?.noul),
    unanswered: probability(answers.request?.probabilities?.unanswered),
    lost: probability(answers.lost?.noul),
    frustrated: probability(answers.frustrated?.noul),
    askedChange: probability(answers.asked_change?.noul),
    wrongLanguage: probability(answers.tutor_wrong_language?.noul),
  };
  return Object.values(parsed).every((value) => value !== null) ? (parsed as DecisionAnswers) : null;
}

const RUNNING_FLAGS: Array<[DecisionWake, keyof DecisionAnswers, number]> = [
  // [wake, answer, turns running needed]
  ['unanswered', 'unanswered', 2],
  ['lost', 'lost', 2],
  ['frustrated', 'frustrated', 2],
  ['asked_change', 'askedChange', 2],
  ['wrong_language', 'wrongLanguage', 1],
];

/**
 * Turns per-turn probabilities into wakes. A flag wakes once when it has been
 * over the threshold for the needed number of turns running, and not again
 * until it has dropped back under. `not_speaking` is a count, not a flag.
 */
export class WakeTracker {
  private readonly run = new Map<DecisionWake, number>();
  private readonly raised = new Set<DecisionWake>();
  turnsSinceTargetSpeech = 0;

  constructor(private readonly threshold = 0.5) {}

  /**
   * `countedTargetSpeech`: whether code counted target-language words in the
   * learner's turn (lib/learner-signals.ts). When given, the learner counts
   * as having spoken if the count says so or the model is clearly sure; the
   * model alone scored 0.6 on English-only turns in the first live call.
   */
  observe(answers: DecisionAnswers, countedTargetSpeech?: boolean): DecisionWake[] {
    const wakes: DecisionWake[] = [];
    for (const [wake, key, needed] of RUNNING_FLAGS) {
      if (answers[key] >= this.threshold) {
        const count = (this.run.get(wake) ?? 0) + 1;
        this.run.set(wake, count);
        if (count >= needed && !this.raised.has(wake)) {
          this.raised.add(wake);
          wakes.push(wake);
        }
      } else {
        this.run.set(wake, 0);
        this.raised.delete(wake);
      }
    }
    const spoke =
      countedTargetSpeech === undefined
        ? answers.spokeTarget >= this.threshold
        : countedTargetSpeech || answers.spokeTarget >= Math.max(this.threshold, SURE_SPOKE);
    wakes.push(...this.countSpeech(spoke));
    return wakes;
  }

  /**
   * The speaking count on its own, for a turn the decision model did not
   * answer (the provider timed out for about a minute on 2026-12-02).
   */
  observeCountOnly(countedTargetSpeech: boolean): DecisionWake[] {
    return this.countSpeech(countedTargetSpeech);
  }

  private countSpeech(spoke: boolean): DecisionWake[] {
    if (spoke) {
      this.turnsSinceTargetSpeech = 0;
      this.raised.delete('not_speaking');
      return [];
    }
    this.turnsSinceTargetSpeech += 1;
    if (this.turnsSinceTargetSpeech >= NOT_SPEAKING_TURNS && !this.raised.has('not_speaking')) {
      this.raised.add('not_speaking');
      return ['not_speaking'];
    }
    return [];
  }
}

export interface DecisionConfig {
  url: string;
  key: string;
  model: string;
  timeoutMs: number;
  threshold: number;
}

/** Off unless LINGLANG_DECISION_SHADOW=1 and a key is present. */
export function decisionShadowConfig(env: Record<string, string | undefined>): DecisionConfig | null {
  if (env.LINGLANG_DECISION_SHADOW !== '1') return null;
  const key = (env.LINGLANG_DECISION_KEY || env.CLOUD_PROCESSOR_LLM_KEY || '').trim();
  if (!key) return null;
  const threshold = Number(env.LINGLANG_DECISION_THRESHOLD);
  const timeoutMs = Number(env.LINGLANG_DECISION_TIMEOUT_MS);
  return {
    url: env.LINGLANG_DECISION_URL || 'https://openrouter.ai/api/alpha/decisions',
    key,
    model: env.LINGLANG_DECISION_MODEL || 'liquid/d1.3-ultra',
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 5000,
    threshold: Number.isFinite(threshold) && threshold > 0 && threshold < 1 ? threshold : 0.5,
  };
}

export type DecisionResult =
  | { ok: true; answers: DecisionAnswers; ms: number; inputTokens: number | null; cost: number | null }
  | { ok: false; error: string; ms: number };

/** One call, one timeout, no retry. Never throws: a failure is a value. */
export async function askDecisionModel(
  state: string,
  questions: Record<string, DecisionQuestion>,
  config: DecisionConfig & { fetchImpl?: typeof fetch },
): Promise<DecisionResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await (config.fetchImpl ?? fetch)(config.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: config.model, state, questions }),
      signal: controller.signal,
    });
    const ms = Date.now() - started;
    if (!response.ok) return { ok: false, error: `decision model HTTP ${response.status}`, ms };
    const body = (await response.json()) as { usage?: { input_tokens?: number; cost?: number } };
    const answers = parseDecisionAnswers(body);
    if (!answers) return { ok: false, error: 'decision model returned an unusable answer', ms };
    return {
      ok: true,
      answers,
      ms,
      inputTokens: typeof body.usage?.input_tokens === 'number' ? body.usage.input_tokens : null,
      cost: typeof body.usage?.cost === 'number' ? body.usage.cost : null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message.slice(0, 160), ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

/** Compact, log-safe form of one shadow decision (no key, no transcript text). */
export function formatShadowDecision(result: DecisionResult, wakes: DecisionWake[], turnsSinceTargetSpeech: number): string {
  if (!result.ok) return JSON.stringify({ ok: false, error: result.error, ms: result.ms });
  const round = (value: number) => Math.round(value * 100) / 100;
  const a = result.answers;
  return JSON.stringify({
    ok: true,
    spoke: round(a.spokeTarget),
    unanswered: round(a.unanswered),
    lost: round(a.lost),
    frustrated: round(a.frustrated),
    change: round(a.askedChange),
    wrongLang: round(a.wrongLanguage),
    wouldWake: wakes,
    silentTurns: turnsSinceTargetSpeech,
    ms: result.ms,
    tokens: result.inputTokens,
  });
}

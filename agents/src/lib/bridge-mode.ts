/**
 * Bridge mode (LINGLANG_BRIDGE=1): the tutor decides everything in the room,
 * the planner only remembers. Design: workspaces/fable-architecture-20261202/BRIDGE.md.
 *
 *  - The mid-call coach packet carries the planner's summary of the call and
 *    words to draw on. No nudge, task, open request or language anchor.
 *  - The planner writes that summary and gives no direction.
 *  - The tutor keeps a sliding window of the call (set separately, below).
 */
type Env = Record<string, string | undefined>;

export function bridgeEnabled(env: Env = process.env): boolean {
  return env.LINGLANG_BRIDGE === '1';
}

/**
 * Small contract (LINGLANG_CONTRACT=small): the tutor's connect-time prompt is
 * a short persona-first contract (buildInstructions in config/prompts/base.ts)
 * instead of the long policy prompt. Measured 2026-12-10 on a replay of a real
 * call: with the long prompt the persona line made no audible difference
 * (same apologies with tone warm, default or roast); with the short one the
 * same model bantered. benchmarks/tone-replay-20261210/README.md.
 */
export function smallContractEnabled(env: Env = process.env): boolean {
  return env.LINGLANG_CONTRACT === 'small';
}

export interface ContextWindowCompression {
  triggerTokens: string;
  slidingWindow: { targetTokens: string };
}

/**
 * Gemini Live sliding window. Both numbers count the whole context, start
 * prompt included (probed on gemini-3.8-live, 2026-12-02): when the context
 * passes the trigger it is cut back to about the target, at the start of a
 * user turn; the system instruction is never cut.
 */
export function contextWindowCompressionFromEnv(env: Env = process.env): ContextWindowCompression | undefined {
  const trigger = Number(env.LINGLANG_CONTEXT_TRIGGER_TOKENS);
  if (!Number.isInteger(trigger) || trigger <= 0) return undefined;
  const target = env.LINGLANG_CONTEXT_TARGET_TOKENS ? Number(env.LINGLANG_CONTEXT_TARGET_TOKENS) : Math.floor(trigger / 2);
  if (!Number.isInteger(target) || target <= 0 || target >= trigger) return undefined;
  return { triggerTokens: String(trigger), slidingWindow: { targetTokens: String(target) } };
}

/** The reported input falls sharply only when the window has just been cut. */
export function detectWindowSlide(previousInputTokens: number | null, inputTokens: number): boolean {
  return previousInputTokens !== null && previousInputTokens > 0 && inputTokens < previousInputTokens * 0.8;
}

// The planner's latest accepted summary of the call in progress. One tutor
// job runs per process (lib/trace.ts keeps its session id the same way), and
// the worker clears this when a session starts.
let callSummary = '';

export function setCallSummary(summary: string): void {
  callSummary = summary.trim();
}

export function currentCallSummary(): string {
  return callSummary;
}

// The call so far as the planner should read it in bridge mode: the tutor's
// exact words and every recogniser's hearing of the learner, labelled. The
// planner's own history holds one recogniser only, which is how a mishearing
// became a "fact" in its summary (2026-12-02 test call).
let bridgeTranscript = '';

export function setBridgeTranscript(transcript: string): void {
  bridgeTranscript = transcript;
}

export function currentBridgeTranscript(): string {
  return bridgeTranscript;
}

// One coarse, counted line about the learner's recent replies
// (lib/learner-signals.ts), or '' when there is not enough to say.
let learnerFacts = '';

export function setLearnerFacts(line: string | null): void {
  learnerFacts = (line ?? '').trim();
}

export function currentLearnerFacts(): string {
  return learnerFacts;
}

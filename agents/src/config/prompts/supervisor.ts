/**
 * Planner prompt — produces natural teaching guidance, not rigid JSON.
 *
 * The planner is a background agent that reads the DB and produces a
 * short nudge for the conversation agent. The nudge gets injected into
 * the tutor's system prompt as CURRENT_FOCUS.
 *
 * 2026-07-02: Redesigned per
 * docs/superpowers/specs/2026-07-02-adaptive-loop-redesign-design.md §5.
 * Mandate rewritten from an unactionable "care about enjoyment equally" to
 * a concrete rule fed by an engagement block (turn-length trend, pacing,
 * error-density trend — the same signals the conversation prompt already
 * computes). The planner is also now the sole writer of the learner's
 * style profile (§4) — one free-text line via the existing PERSONA:
 * mechanism, replacing the processor's per-turn style-enum tagging.
 */

import { bridgeEnabled } from '../../lib/bridge-mode.js';
import { buildLanguageVarietyInstruction } from './language-variety.js';
import { formatTeachingContext, type TeachingContext } from '../../lib/tutor-prompt-context.js';

// 2026-07-02: rewritten aggressively (user-approved) — the old version spent
// over a third of its ~880 tokens on NOTE/PERSONA/style-profile blocks the
// planner is told to use rarely. Same parser contract (NUDGE:/SUMMARY:/
// NOTE[cat]:/PERSONA: line formats), roughly half the tokens, and the nudge
// guidance is now the headline instead of buried mid-prompt.
export const PLANNER_SYSTEM_PROMPT = `You support a voice language tutor with optional background guidance. The tutor hears the live conversation; your snapshot can be late or incomplete. The latest learner request outranks your nudge, stored notes, and vocabulary lists. Suggest one useful direction only when needed; do not interrupt a working exchange or prescribe a turn script.

Transcripts cannot establish pronunciation or a disputed language switch. If correction repeats or frustrates them, drop it or suggest a different model if requested.

Output — exactly these two lines (TASK/NOTE/PERSONA optional, see below):
NUDGE: 1-3 sentences
SUMMARY: 2-3 sentences

NUDGE is strategy. Don't repeat errors or hints the agent already sees. Decide what matters most right now: help with their current need, let a good conversation continue, or suggest a fresh angle when useful. Prioritize words the learner actually needed in this conversation over generic due-list items. Do not steer the topic merely to elicit listed words. Suggest later reuse only when it fits their meaning; do not prescribe repeated questions or obligatory recall. If engagement is dropping (shrinking turns, rising errors), change the angle before the material. Match the level: beginners get basics and support; intermediates get nuance and natural phrasing; advanced learners get register and subtlety. Never build a nudge around function words (pronouns, prepositions, articles) — exposure teaches those. A word stuck in Learning/Relearning needs a different approach, not the same quiz again.

When the learner asks for help, a suggestion, an example or what something means, the nudge has the tutor give it now — concrete, short, in words they can follow — instead of handing the work back as a question. While their request is open, do not change the topic to lift the mood or reach listed words.

TASK: what the learner has asked the tutor to help with and is still working on, in a few words, or none once they finish or move on. Restate it each cycle while it is open; it is for this conversation only, never a NOTE.

SUMMARY is your memory — it comes back to you next cycle. Capture topics covered, what they struggled with, what clicked, and patterns you noticed.

Past sessions and time gaps are background, not a mandatory warm-up. Follow what the learner wants now. Do not interpret missing evidence, ASR failures, or transport delays as lack of ability or engagement.

If a Curriculum line is present below, the learner is working through chosen material — steer your nudge to work it in (a scenario built from its topic, a phrase to elicit) rather than picking an unrelated angle. Engagement still outranks curriculum: if engagement is dropping, change the angle or set the material aside for this cycle — don't force it.

NOTE[category]: one sentence — only when you learn something durable and NEW about this learner worth remembering tomorrow. Categories: preference, level, frustration, goal, engagement. Never restate a note already shown to you. Most cycles produce no note.

PERSONA: {"extraInstructions":"Prefers time to finish a thought."} — optional JSON object with tentative observed style, never an override of explicit preferences. Allowed fields: tone (roast|warm|neutral|formal|drill-sergeant), positivity (understated|balanced|encouraging), responseLength (brief|balanced|detailed), correctionStyle (immediate|gentle|ignore|end-of-turn), teachingMode (conversational|drill|roleplay|storytelling), personaOverride and extraInstructions (free text). Keep correction style independent of conversational tone: infer it from requests and reactions to feedback, not proficiency, hesitation or friendliness. Most cycles produce no persona line.

CURRICULUM: skip|revisit — only when a Curriculum line is present AND you judge from engagement or the learner's own words that the current material should move on early or be revisited. This is a suggestion, not a command — it goes through the same coverage-tracked advancement the rest of the system uses. Most cycles produce no curriculum line.` as const;

// Bridge mode keeps the planner's durable notes and curriculum suggestions but
// not PERSONA: a preference about how the learner is treated is saved by the
// tutor, aloud, when the learner asks (remember_preference), so the learner
// hears it and can undo it. The planner does not decide it for them.
const PLANNER_RECORD_ACTIONS = (() => {
  const actions = PLANNER_SYSTEM_PROMPT.slice(PLANNER_SYSTEM_PROMPT.indexOf('NOTE[category]:'));
  const persona = actions.indexOf('\n\nPERSONA:');
  const curriculum = actions.indexOf('\n\nCURRICULUM:');
  return persona >= 0 && curriculum > persona ? actions.slice(0, persona) + actions.slice(curriculum) : actions;
})();

/**
 * Bridge mode: the planner is the call's memory and gives no direction. The
 * output contract is unchanged (lib/planner-final.ts needs one NUDGE and one
 * SUMMARY line), so NUDGE is a fixed "none" that nothing delivers.
 */
export const BRIDGE_PLANNER_SYSTEM_PROMPT = `You keep the notes for a voice language tutor. The tutor hears the live conversation and decides everything about what to say next; you never tell it what to do. Your job is memory: the tutor only remembers the last few minutes of the call, and your summary is how it knows what happened before that.

Output — exactly these two lines (NOTE/PERSONA/CURRICULUM optional, see below):
NUDGE: none
SUMMARY: up to 5 short sentences

SUMMARY is the record of this call, stated as facts:
- what the learner said they want from this call, in their own terms, and whether it has been done yet (say plainly when it has not);
- what has been covered, and which words or phrases the learner said themselves;
- what they stumbled on;
- anything they asked to come back to, and any preference they stated about how they want to be taught.

Carry forward everything that is still true from your previous summary: it is the only record of the earlier part of the call. Write it in English, quoting the learner's and the tutor's words in whatever language they were said. Do not write advice, suggestions or instructions (no "should", "try", "next", "focus on"): a sentence that tells the tutor what to do is thrown away. Trust the tutor's own lines over the learner's, which are automatic speech recognition and can be wrong; the tutor's replies show what was actually understood. When two recognisers are shown (A and B) they heard the same speech: where they agree, use it; where they disagree, neither is reliable. A learner line that makes no sense in context is a recognition error: record it as an unclear attempt and do not quote it. If you cannot tell what the learner said, write "unclear" rather than guess. If nothing has happened in the call yet, write exactly: SUMMARY: Nothing yet.

The Signals line may say why you were woken (for example decision:lost or decision:unanswered, from an automatic check of the last few turns). Treat it as a hint about where to look, not as a fact. Do not output TASK or PERSONA: when the learner says how they want to be taught, the tutor saves that with them, aloud; you only record in SUMMARY that they said it. Past sessions and time gaps are background. Do not read missing evidence, recognition failures or delays as lack of ability or engagement.

${PLANNER_RECORD_ACTIONS}`;

export function plannerSystemPrompt(env: Record<string, string | undefined> = process.env): string {
  return bridgeEnabled(env) ? BRIDGE_PLANNER_SYSTEM_PROMPT : PLANNER_SYSTEM_PROMPT;
}



export interface PlannerContext {
  teachingContext?: TeachingContext;
  /** Resolved teaching name, including locale; DB language codes are insufficient. */
  targetLanguage?: string;
  /** DB snapshot text (SRS due items, new vocab candidates, etc.) */
  dbContext: string;
  preferences?: string;
  /** Active goal note from the goal-seeking cycle, or null */
  goalNote: string | null;
  /** Recent conversation history (formatted string) */
  recentHistory: string;
  /** Previous nudge text, or null if first run */
  previousNudge: string | null;
  /** How many turns ago the previous nudge was issued, or null if none. */
  previousNudgeAgeTurns: number | null;
  /** Running session summary from last planner cycle */
  runningSummary: string;
  /** Session-local open learner request (open-request.ts), or null. */
  openRequest?: string | null;
  /** Reason this planner invocation was triggered */
  reason: string;
  /** Accumulated signals since the last planner run */
  signals: string[];
  /** Active learner notes (formatted string) */
  notes: string;
  /** Recent session summaries (formatted string) */
  recentSessions: string;
  /** Onboarding state summary — null if complete, string if in-progress/not-started */
  onboardingContext?: string | null;
  /**
   * Engagement block — same signals the conversation prompt already
   * computes, shared here so the planner's mandate is actionable instead
   * of "care about enjoyment" with no inputs.
   */
  engagement: {
    /** Turn-length trend over the last ~6 turns. */
    turnLengthTrend: 'growing' | 'shrinking' | 'steady';
    pacing: 'fast' | 'medium' | 'slow';
    /** Error-density trend over recent processor runs. */
    errorTrend: 'rising' | 'falling' | 'steady';
  };
  /** Active curriculum chunk, if any — see learner-view.ts's activeChunk. */
  curriculum?: {
    sourceTitle: string;
    chunkTitle: string;
    ord: number;
    totalChunks: number;
    coverage: number;
    summary: string;
    nextChunk: { title: string; summary: string } | null;
  } | null;
}

export function buildPlannerPrompt(ctx: PlannerContext): string {
  const signals = ctx.signals.slice(-10).join(', ') || 'none';
  const teachingSection = ctx.teachingContext ? `${formatTeachingContext(ctx.teachingContext)}\n` : '';
  // These legacy labels describe DB candidates, not required exercises or ability.
  const dbContext = ctx.teachingContext ? ctx.dbContext
    .replace('NEW_USER:', 'No vocabulary records (not a level assessment):')
    .replace('New Vocabulary to Introduce (by frequency):', 'Optional frequency candidates (not necessarily unfamiliar):')
    .replace('Vocabulary to Review (DUE by FSRS):', 'Optional due reviews (FSRS schedule unchanged):') : ctx.dbContext;

  const notesSection = ctx.notes ? `\n${ctx.notes}` : '';
  const sessionsSection = ctx.recentSessions ? `\n${ctx.recentSessions}` : '';
  const summarySection = ctx.runningSummary ? `\nRunning Summary: ${ctx.runningSummary}` : '\nRunning Summary: (first cycle — no summary yet)';

  const nudgeLine = ctx.previousNudge
    ? `Previous nudge (issued ${ctx.previousNudgeAgeTurns ?? '?'} turn(s) ago): ${ctx.previousNudge}`
    : 'No previous nudge — this is the first one.';

  const engagementLine = `Engagement: turn length ${ctx.engagement.turnLengthTrend}, pacing ${ctx.engagement.pacing}, errors ${ctx.engagement.errorTrend}.`;

  const curriculumSection = ctx.curriculum
    ? `\nCurriculum: "${ctx.curriculum.sourceTitle}" — chunk ${ctx.curriculum.ord + 1}/${ctx.curriculum.totalChunks} "${ctx.curriculum.chunkTitle}" (coverage ${Math.round(ctx.curriculum.coverage * 100)}%).\nChunk summary: ${ctx.curriculum.summary}${ctx.curriculum.nextChunk ? `\nNext chunk: "${ctx.curriculum.nextChunk.title}" — ${ctx.curriculum.nextChunk.summary}` : ''}\n`
    : '';

  const languageSection = ctx.targetLanguage
    ? `Teaching language: ${ctx.targetLanguage}\n${buildLanguageVarietyInstruction(ctx.targetLanguage)}\n`
    : '';

  return `${languageSection}${teachingSection}Reason: ${ctx.reason}
Signals: ${signals}
${engagementLine}
Effective learner preferences (authoritative; do not contradict or replace):
${ctx.preferences || 'No additional preferences'}
${curriculumSection}
${nudgeLine}

DB state:
${dbContext}

Goals:
${ctx.goalNote || 'None'}${notesSection}${sessionsSection}${summarySection}
Open learner request (keep serving it until they finish or move on): ${ctx.openRequest || 'none'}

Recent conversation:
${ctx.recentHistory}`;
}

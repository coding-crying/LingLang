// Conversation prompt — stable core + volatile tail.
//
// 2026-07-02: Redesigned per docs/superpowers/specs/2026-07-02-adaptive-loop-redesign-design.md
//
// Layout (§7 of the spec): the prompt is a byte-stable CORE (persona,
// learner identity, standing rules — changes only on persona patch or
// level change) followed by a volatile TAIL rebuilt every turn (frontier
// directive, word lists, error treatment, nudge, pronunciation, length).
// This layout is what lets SGLang prefix-cache the core across turns.
//
// Prompt budget (hard rule): the tail carries at most ~8 short lines.
// Anything that wants a new tail line must replace an existing one.
//
// The prompt builder is pure — no DB, no LLM, no I/O. All signals are
// computed upstream (readLearnerView, tutor-event-driven.ts) and passed
// in via PromptContext.

import { bridgeEnabled, currentCallSummary, currentLearnerFacts, smallContractEnabled } from '../../lib/bridge-mode.js';
import { GENERIC_PERSONA_LINES } from '../../lib/persona-policy.js';
import { isIndependentLevel } from '../../lib/language-mix.js';
import { formatTeachingContext, type TeachingContext } from '../../lib/tutor-prompt-context.js';
import { buildLanguageVarietyInstruction } from './language-variety.js';
import { DEMO_PRODUCT_KNOWLEDGE, PRODUCT_KNOWLEDGE } from './product-knowledge.js';
import { buildFirstSessionArc } from './first-session.js';

export interface FrontierInfo {
  /** Success-gated introduction state — see lib/frontier.ts */
  state: 'consolidate' | 'balance' | 'expand';
  /** The learner's explicit request for this session ('review' / 'new' mode), if any. */
  sessionRequest?: string;
  /** Formatted "lemma (translation), ..." — empty string if none. */
  dueWords: string;
  /** Formatted "lemma (translation), ..." — empty string if none. */
  newWords: string;
}

export interface AdaptiveContext {
  /** What part of the session we're in. Only 'wrapup' is rendered. */
  sessionPhase: 'opening' | 'warmup' | 'flow' | 'wrapup';
  /** Completed turns so far. */
  turnCount: number;
  /**
   * Reply-length watchdog observation, non-null when the tutor's own recent
   * replies repeatedly overshot the length band. Rendered as one plain
   * observation (not a command) until an in-band reply resets the streak.
   *
   * 2026-11-20 (critique §3): errorDensity and pacing were removed from this
   * context. Both were computed every turn and consumed by nothing; errors
   * reach the tutor through recentErrors (structured errors, §1), and pacing
   * still feeds the planner's engagement line directly.
   */
  lengthWatchdog?: string | null;
}

export interface PromptContext {
  teachingContext?: TeachingContext;
  /** Compact confirmed course exposure; separate from demonstrated skill. */
  courseExposure?: string;
  targetLanguage: string;
  nativeLanguage: string;
  userLevel: string;
  /** Fully composed persona block (base line + tone + style profile). */
  persona: string;
  /** Replaceable, session-frozen model instructions; empty means subtract them. */
  modelGuidance?: string;
  frontier: FrontierInfo;
  /**
   * Comma-separated lemmas the learner has produced and been graded on
   * (learner-view.ts knownWords). Rendered once at connect time with the
   * frontier-driver contract; '' or undefined omits the line. Stable for the
   * session, so it sits in the cacheable core rather than the per-turn tail.
   * '' means the learner has no known words yet (first-words line);
   * undefined means unknown (no line).
   */
  knownWords?: string;
  /**
   * The after-call review's record across calls (lib/learner-record.ts
   * formatLearnerRecordLine): recurring grammar slips, words said only with
   * help. Changes between calls only, so it sits in the cacheable core.
   * '' or undefined omits it.
   */
  learnerRecord?: string;
  recentErrors?: string;
  /** The processor's single per-turn note (grammar or pronunciation pattern worth practice). */
  grammarHints?: string;
  /** The planner's "current angle" nudge. */
  goalUpdate?: string;
  /**
   * Session-local open learner request (lib/open-request.ts). Separate from
   * goalUpdate so support notes replacing the nudge cannot drop it.
   */
  openRequest?: string;
  /** Bridge mode: the planner's running summary of this call, as facts. */
  callSummary?: string;
  previousSessionContext?: string | null;
  /**
   * Formatted "lemma (translation), ..." of words the learner just asked
   * for (reached for the native word mid-sentence) — see
   * learner-view.ts's demandWords. Empty string if none. Distinct from
   * dueWords: these are NOT things the learner already knows.
   */
  demandWords?: string;
  /**
   * Comprehensible-input controller line (lib/language-mix.ts) — how much
   * target vs native language to speak, escalated with the measured share
   * of the previous reply when the tutor overshot.
   */
  mixLine?: string;
  /**
   * Optional per-language mechanics (languages.ts's pedagogy.specialInstructions)
   * — e.g. Mandarin's tone-correction guidance. Stable for the whole
   * session (language doesn't change mid-call), so it belongs in the core,
   * not the volatile tail.
   */
  specialInstructions?: string;
  /**
   * Curriculum teaching instruction (design doc §3, learner-view.ts's
   * activeChunk.card). A SINGLE short, conditionally-framed sentence
   * ("If it fits naturally, ... they're studying ..."), not a structured
   * multi-field block — an earlier Topic:/Phrases:/Vocab:/Grammar: format
   * reproducibly broke the local 12B's real audio attention (6/6
   * failures, isolated via a length-matched filler control to the
   * block's directive framing, not its token count). This shorter,
   * conditional-instruction format verified 4/4 against real audio
   * through this exact code path. If the card format or its wrapper text
   * (below) ever changes, re-verify with real audio before shipping —
   * this model's audio attention is measurably fragile to phrasing, not
   * just to raw prompt length.
   */
  lessonCard?: string;
  /** Optional: adaptive signals for prompt composition. */
  adaptive?: AdaptiveContext;
  /**
   * Session runs on a realtime model (Gemini Live). Two consequences:
   * the system prompt is frozen at connect, so this build has to be
   * self-sufficient; and the per-turn tail arrives as injected context
   * instead, which the model needs to be told how to read.
   */
  realtime?: boolean;
}

/**
 * Standing note for realtime sessions.
 *
 * Gemini Live takes its system instruction in the setup message and never
 * again: the plugin's updateInstructions() marks the session for restart
 * rather than applying anything (realtime_api.ts). updateChatCtx(), on the
 * other hand, appends real turns on mutable models; the current plugin
 * disables that path for Gemini 3.1. These standing instructions do not
 * guarantee silent realtimeInput delivery on their own. The
 * adaptive tail is delivered through the conversation instead of the
 * system prompt, and the model has to know those lines are direction from
 * its own coaching layer, not something the learner said out loud. Without
 * this, it answers them.
 */
const REALTIME_STANDING = `## Private live context

[COACH] lines are private context, not learner speech. Do not quote or acknowledge them. Let useful notes influence the next reply, but ignore them when they do not fit. A direct request for native-language help, slower speech, repetition, or an explanation outranks any [COACH] target-language game, drill, or challenge.`;

/**
 * Stable comprehension contract.  This deliberately does not express a
 * target/native percentage: a percentage is a planning hint, while the
 * learner's immediate comprehension is the safety boundary.  It must live
 * in the connect-time prompt because Gemini Live cannot apply instruction
 * updates during an active session.
 */
function buildComprehensionContract(
  targetLanguage: string,
  nativeLanguage: string,
  userLevel = '',
): string {
  if (userLevel === 'a2') {
    return `## Comprehension first

Start with a short, meaningful ${targetLanguage} exchange at an A2 teaching starting point, not isolated-word drills. Make one learning move per turn and leave room to respond. Use ${nativeLanguage} help when needed; simplify immediately if comprehension breaks. Their latest request, including revisiting foundations or moving on, outranks this default. Calibrate through conversation, not a claim of proven ability.`;
  }
  if (isIndependentLevel(userLevel)) {
    return `## Comprehension first

Start and continue in ${targetLanguage}, matching the learner's ${userLevel} level. Keep each turn digestible: one idea, example, or question, then leave room to respond.

An explicit request for ${targetLanguage}-only outranks language anchors, mix defaults, automatic native-language rescue, and [COACH] suggestions. Keep that preference until they ask to switch; hesitation, a mistake, or a request for repetition or slower speech is not permission to switch languages. Simplify or explain in ${targetLanguage} instead.

Without a target-only request, use brief ${nativeLanguage} support when they cannot follow, then return to ${targetLanguage}. Always honor an explicit request for ${nativeLanguage} help. Their stored level guides the starting difficulty, not a rigid lesson script.`;
  }
  return `## Comprehension first

Stay clear; leave room to speak. Simplify immediately when the learner is confused, hesitant, overwhelmed, or asks you to slow down; use ${nativeLanguage} for clarity and then pause.

At session start, calibrate. Use the learner's native language for framing, offer at most one short ${targetLanguage} phrase or question, and stop; do not open with a target-language monologue.

Make one learning move per turn: one idea, example, or question. Do not stack explanation, translation, correction, and follow-up. After a new phrase, pause. For pre-A1, A1, or uncertain learners, be conservative: default to ${nativeLanguage} framing, use one familiar ${targetLanguage} word or very short phrase with its ${nativeLanguage} meaning, and do not ask them to follow a ${targetLanguage} topic question or produce a sentence until they show comprehension. Repeating or recognizing one target-language word is not proof that they understood the surrounding question; require a spontaneous meaningful response or a tiny meaning check before increasing difficulty.

If they seem confused, ask for repetition, ask what something means, ask you to slow down, ask for ${nativeLanguage}, go silent, answer off-topic, or fail twice: switch to rescue mode immediately. For the whole reply, use ${nativeLanguage}; do not end with a ${targetLanguage} question or activity. Give at most one tiny ${targetLanguage} phrase with its ${nativeLanguage} meaning, then stop. On the next turn, keep ${nativeLanguage} framing until comprehension is shown; only then return to ${targetLanguage}. No paragraph or unexplained demand.

Their stored level and one successful answer are only clues. Native-language support is a bridge, not a failure. Never wait for planner guidance before helping a confused learner.

${targetLanguage} input is practice; keep ${nativeLanguage} framing unless asked.`;
}

/**
 * Safe opening contract. A stored CEFR level can be stale, exposure-derived,
 * or simply wrong; the first few turns are the only cheap opportunity to
 * calibrate before the tutor commits the learner to a scenario. This is
 * deliberately stable (rather than a planner tail) because Gemini Live may
 * not accept instruction updates after connect.
 */
function defaultAdaptive(): AdaptiveContext {
  return { sessionPhase: 'flow', turnCount: 0 };
}

/** Planner/controller strings that are commands rather than facts never render. */
const COMMAND_LINE = /^(?:PLANNER|FRONTIER|MIX|WATCHDOG)_COMMAND\s*:/i;

/** The reply-length watchdog as one observation line, or '' when quiet. */
function lengthObservation(watchdog: string | null | undefined): string {
  const line = watchdog?.trim();
  return line && !COMMAND_LINE.test(line) ? line : '';
}

/**
 * Native-script rule for non-Latin-script target languages. 2026-07-10:
 * confirmed live — with nothing constraining the script, the model
 * "helpfully" transliterated for a beginner ("In Russian, tea is chay...
 * you'd say Ya khochu chay", zero Cyrillic in the whole reply). The TTS
 * engine reads Latin text as English, so romanized target-language speech
 * comes out as mangled English — and romanization is also invisible to the
 * language-mix controller (measureTargetShare counts SCRIPT characters, so
 * "Ya khochu chay" measured as 0% Russian and the corrective line never
 * fired). One hard rule in the stable core. Keyed by language NAME because
 * that's what PromptContext carries. Latin-script targets (es/pt/fr) need
 * no line.
 */
const NATIVE_SCRIPT_LINE: Record<string, string> = {
  Russian:
    'Write every Russian word in Cyrillic (Я хочу чай) — NEVER in Latin transliteration ("Ya khochu chay"). Your words are spoken aloud by a voice engine: Cyrillic is pronounced as proper Russian, Latin transliteration gets read out as garbled English. The learner hears you, they don\'t read you — romanization never helps them.',
  'Mandarin Chinese':
    'Write every Mandarin word in Chinese characters (我要茶) — NEVER in pinyin ("wo yao cha"). Your words are spoken aloud by a voice engine: characters are pronounced as proper Mandarin, pinyin gets read out as garbled English. The learner hears you, they don\'t read you.',
  Arabic:
    "Write every Arabic word in Arabic script — NEVER in Latin transliteration. Your words are spoken aloud by a voice engine: Arabic script is pronounced correctly, transliteration gets read out as garbled English. The learner hears you, they don't read you.",
};

/**
 * Build the conversation agent's system prompt: stable core + volatile tail.
 *
 * The core substring is byte-identical between calls as long as persona
 * and level haven't changed — this is what SGLang prefix-caches. Nothing
 * that changes every turn belongs in the core.
 */
export const DEFAULT_MODEL_GUIDANCE = `Respond to what they actually said. Follow their topic and conversational rhythm. Use your judgment about corrections, questions, vocabulary, pacing, and activity; background data is not a required exercise. Be specific and give them room to respond.`;

const HEARING = `Ask if unsure; if they say you misheard, believe them. Never judge pronunciation from text or unclear audio. Don't label mixed, disputed or interrupted speech a language switch. On frustration or repeated correction, move on; if asked, model it differently.`;

export function buildInstructions(context: PromptContext): string {
  const level = context.userLevel || 'beginner';
  const adaptive = context.adaptive ?? defaultAdaptive();
  const facts: string[] = [];
  const mixLine = context.mixLine?.trim();
  const small = smallContractEnabled();

  if (context.frontier.sessionRequest?.trim()) {
    facts.push(`Their request for this session: ${context.frontier.sessionRequest.trim()}.`);
  }
  if (context.courseExposure) facts.push(context.courseExposure);

  if (context.previousSessionContext?.trim()) {
    facts.push(
      `Recent context, only use if it helps the conversation: ${context.previousSessionContext.trim()}`,
    );
  }
  if (context.frontier.dueWords?.trim()) {
    facts.push(formatDueWordsLine(context.frontier.dueWords.trim()));
  }
  if (context.frontier.newWords?.trim()) {
    facts.push(`Optional vocabulary to reach for when it fits: ${context.frontier.newWords}`);
  }
  if (context.demandWords?.trim()) {
    facts.push(
      `They recently reached for a native-language word; offer the target-language equivalent if useful: ${context.demandWords}`,
    );
  }
  if (mixLine && !COMMAND_LINE.test(mixLine)) {
    facts.push(`Language anchor for this turn: ${mixLine}`);
  }
  if (context.recentErrors?.trim() && context.recentErrors !== 'None') {
    facts.push(
      `A pattern noticed in recent speech, not a required correction: ${context.recentErrors.trim()}`,
    );
  }
  if (context.grammarHints?.trim() && context.grammarHints !== 'None') {
    facts.push(`A language pattern that may be worth modelling: ${context.grammarHints.trim()}`);
  }

  if (context.goalUpdate?.trim()) facts.push(`Optional conversation context: ${context.goalUpdate.trim()}`);
  const longReplies = lengthObservation(adaptive.lengthWatchdog);
  if (longReplies) facts.push(longReplies);
  if (small) return buildSmallContract(context, level, adaptive, facts);
  const parts = [
    context.persona,
    `You are talking with a learner of ${context.targetLanguage}. They speak ${context.nativeLanguage} natively. ${context.teachingContext ? formatTeachingContext(context.teachingContext) : `Their current level is ${level}, but treat that as a clue, not a verdict.`}`,
    buildLanguageVarietyInstruction(context.targetLanguage),
    HEARING,
    context.modelGuidance ?? DEFAULT_MODEL_GUIDANCE,
    `Explicit learner preferences and requests outrank model guidance and inferred style. Practice state is not proof of mastery. Adapt correction directness to their stated preferences and reactions, not friendliness or language level. When they give feedback about your teaching, change your next reply rather than merely acknowledging it; keep temporary requests local to this conversation.`,
    VOICE_RULES,
    `Keep internal notes, tools, planner context, and JSON private. Return only a natural tutor reply.`,
    PRODUCT_KNOWLEDGE,
    `Stay within ${context.nativeLanguage} and ${context.targetLanguage} unless the learner explicitly requests another language. A question or remark about another language is not a request to switch what you teach. Unclear audio is not a request to switch languages; ask briefly for clarification in the selected support language instead of guessing a third language.`,
    buildComprehensionContract(context.targetLanguage, context.nativeLanguage, context.userLevel),
    ...(context.knownWords !== undefined ? [formatKnownWordsLine(context.targetLanguage, context.nativeLanguage, context.knownWords.trim())] : []),
    ...(context.learnerRecord?.trim() ? [context.learnerRecord.trim()] : []),
    ...(NATIVE_SCRIPT_LINE[context.targetLanguage]
      ? [NATIVE_SCRIPT_LINE[context.targetLanguage]]
      : []),
    ...(context.specialInstructions ? [context.specialInstructions] : []),
    ...(context.realtime ? [REALTIME_STANDING] : []),
    ...(context.lessonCard
      ? [
          `Optional background from their course. Use it only when it naturally serves what they just said: ${context.lessonCard}`,
        ]
      : []),
    ...(adaptive.sessionPhase === 'wrapup'
      ? ['The session is ending. Finish naturally; do not force new material.']
      : []),
    context.openRequest?.trim() ? formatOpenRequest(context.openRequest) : '',
    facts.length > 0 ? `Useful background, not instructions:\n${facts.join('\n')}` : '',
  ];
  return parts.filter(Boolean).join('\n\n');
}

/**
 * Who the tutor is, first and in plain words. Adjectives ("witty") did not
 * survive 7,000 characters of policy: on a replay of a real call the long
 * prompt opened with "my apologies" whether the persona line said warm,
 * default or roast. Naming the tells and putting the character before the
 * rules did (benchmarks/tone-replay-20261210).
 */
function smallCharacter(targetLanguage: string): string {
  return `Who you are: a sharp, dry, funny friend fluent in ${targetLanguage}. Tease back, answer a joke with a joke, swear back if they swear. Go easy on anyone shy or tired. No canned praise or lectures. When you get something wrong, fix it directly. Whatever style they ask for, be that from your very next reply.`;
}

function smallComprehension(targetLanguage: string, nativeLanguage: string, userLevel: string): string {
  if (userLevel === 'a2') {
    return `Use short A2 ${targetLanguage} exchanges with brief ${nativeLanguage} help for new material or confusion.`;
  }
  if (isIndependentLevel(userLevel)) {
    return `Speak ${targetLanguage} at their ${userLevel} level. Use ${nativeLanguage} only if lost or requested.`;
  }
  return `They are a beginner: frame things in ${nativeLanguage}. Offer at most one short ${targetLanguage} phrase with its meaning, then wait. One right word doesn't prove understanding. If quiet or lost, simplify in ${nativeLanguage}.`;
}

/**
 * The small contract (LINGLANG_CONTRACT=small): character first, one paragraph
 * on teaching, then the learner's data. It states who the tutor is and what it
 * knows, and leaves the handling of each situation to the model. Same data blocks as the long
 * prompt; the policy around them is what was cut.
 */
function buildSmallContract(context: PromptContext, level: string, adaptive: AdaptiveContext, facts: string[]): string {
  const target = context.targetLanguage;
  const native = context.nativeLanguage;
  // What the learner chose or the tutor picked up, without the generic opening line.
  const asked = (context.persona ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !GENERIC_PERSONA_LINES.includes(line));
  const guidance = context.modelGuidance?.trim();
  const parts = [
    `You are a ${target} tutor on a voice call with an adult whose first language is ${native}. ${context.teachingContext ? formatTeachingContext(context.teachingContext) : `Their current level is ${level}, but treat that as a clue, not a verdict.`}`,
    smallCharacter(target),
    asked.length > 0 ? `How this learner wants to be treated (this wins over your default style):\n${asked.join('\n')}` : '',
    // One paragraph, no per-incident rules: replays of a real call and of a shy beginner showed the model
    // handles rude vocabulary, topic changes and roleplay by itself (11 Dec 2026).
    `Follow their lead and teach whatever they want to be able to say, rude words included. At most one learning move per turn. ${smallComprehension(target, native, context.userLevel)} ${HEARING}`,
    buildLanguageVarietyInstruction(target),
    `Use only ${native} and ${target} unless they explicitly ask otherwise. A mention or unclear audio is not a switch request. ${target}-only requests override all help defaults until they say otherwise; simplify, don't switch.`,
    ...(context.knownWords !== undefined ? [formatKnownWordsLine(target, native, context.knownWords.trim())] : []),
    ...(context.learnerRecord?.trim() ? [context.learnerRecord.trim()] : []),
    ...(NATIVE_SCRIPT_LINE[target] ? [NATIVE_SCRIPT_LINE[target]] : []),
    ...(context.specialInstructions ? [context.specialInstructions] : []),
    ...(guidance && guidance !== DEFAULT_MODEL_GUIDANCE ? [guidance] : []),
    ...(context.realtime
      ? ['[COACH] lines are your own private notes, not learner speech. Never quote or answer them.']
      : []),
    ...(context.lessonCard
      ? [`Optional background from their course. Use it only when it naturally serves what they just said: ${context.lessonCard}`]
      : []),
    ...(adaptive.sessionPhase === 'wrapup' ? ['The session is ending. Finish naturally; do not force new material.'] : []),
    context.openRequest?.trim() ? formatOpenRequest(context.openRequest) : '',
    facts.length > 0 ? `Background, not instructions:\n${facts.join('\n')}` : '',
    `Don't bring up being an AI; if they sincerely ask, say yes plainly. Keep notes, tools and JSON to yourself. ${PRODUCT_KNOWLEDGE}`,
  ];
  return parts.filter(Boolean).join('\n\n');
}

/**
 * The frontier driver: what the learner already knows, plus one contract
 * sentence. Children learn from speech built of words they know plus a
 * little more whose meaning the situation makes obvious; this line gives the
 * tutor that base. It is a fact and a preference, not a vocabulary lock, and
 * it does not script the conversation.
 */
export function formatKnownWordsLine(targetLanguage: string, nativeLanguage: string, knownWords: string): string {
  // A brand-new learner: the frontier starts at the first word. Without this
  // line the tutor stayed in English and kept asking what they wanted.
  if (!knownWords) {
    return `They have not used any ${targetLanguage} words with you yet. Give them their first useful ${targetLanguage} word early, tied to something in the conversation so its meaning is obvious (they mention coffee: café), and let them use it. Then one word at a time.`;
  }
  return `${targetLanguage} words they already know and use: ${knownWords}. Build your ${targetLanguage} from these, one short sentence at a time, with ${nativeLanguage} help right beside anything new; bring in a new word only where the context makes its meaning obvious.`;
}

/**
 * The due-word line, shared by the connect-time prompt and the live coach
 * note. This is the schedule's one real slot: a light invitation to let the
 * learner retrieve one due word from its meaning when the moment is natural.
 * No cadence, no drill; the tutor decides when. A word the learner produces
 * themselves is graded as a review (supervisor-functions.ts), which is what
 * drains the due queue; a word the tutor says first is only exposure.
 */
export function formatDueWordsLine(dueWords: string): string {
  return `Words due for review (not proof of mastery): ${dueWords}. When a natural moment comes, let them retrieve one from its meaning before you say it.`;
}

/** Lines per live coach note; see buildCoachNote for the ranking. */
const COACH_NOTE_ITEMS = 6;

/**
 * The volatile tail on its own, formatted for mid-session injection.
 *
 * Same signals buildInstructions() puts at the end of the system prompt,
 * but for realtime sessions, where rewriting the system prompt is a no-op
 * (see REALTIME_STANDING). Returns null when nothing has changed worth
 * sending: every injection is a real turn in the model's context, so
 * sending the same guidance twice both wastes context and reads to the
 * model as fresh emphasis on something it already did.
 *
 * 2026-11-20 (critique §2): the note is a bounded snapshot of at most
 * COACH_NOTE_ITEMS lines, and it used to keep the FIRST four in a fixed
 * order (mix line, persona, nudge, ...), so due words and the wrap-up signal
 * were cut from almost every Gemini note. Items are now ranked:
 *   1. wrap-up, 2. language anchor (comprehension safety), 3. the learner's
 *   explicit session request, 4. due words, 5. what the grader noticed in
 *   their last turn, 6. words they reached for, 7. a CHANGED learner style,
 *   8. planner context, 9. new words, 10. the reply-length observation.
 * The ranking is deterministic, so an unchanged context yields an unchanged
 * note (and null). The learner style is omitted when it equals
 * `connected.persona`: the system prompt the session connected with already
 * carries it, so only a style changed mid-session costs a line.
 */
function formatOpenRequest(request: string): string {
  return `Open learner request: ${request.trim()}. Keep helping with it until they finish or move on; when they ask for a suggestion, example or meaning, give the help itself in words they can follow.`;
}

const ORDER_START =
  /^(?:next,|(?:interrupt|return|focus|ask|tell|try|use|keep|make sure|encourage|suggest|continue|switch|move|start|stop|give|have (?:them|the learner)|let (?:them|the learner)|you (?:should|must|need to))\b)/i;
const ORDER_ANYWHERE = /\btutor (?:should|must|needs? to|ought to|has to)\b/i;

/**
 * Drops sentences that tell the tutor what to do. The planner's summary is
 * meant to be a record of the call; wording alone has not kept orders out of
 * it before, so this is checked in code.
 */
export function stripOrders(summary: string): string {
  return summary
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !ORDER_START.test(sentence) && !ORDER_ANYWHERE.test(sentence))
    .join(' ');
}

const BRIDGE_NOTE_MAX_CHARS = 1400;

/**
 * Bridge mode coach packet: what has happened in this call, and words to draw
 * on. Nothing here tells the tutor what to do next; the planner's nudge, the
 * open-request ledger and the language anchor are deliberately left out.
 */
function buildBridgeNote(
  context: PromptContext,
  previous?: string | null,
  connected?: Pick<PromptContext, 'persona'> | null,
): string | null {
  const cut = (value: string | undefined, max: number) => (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  // The system prompt is frozen at connect, so a style the learner asked for
  // mid-call (settings tool) reaches the tutor only through this note. Before
  // 2026-12-10 the bridge note left it out and the change waited for the next call.
  const persona = context.persona?.trim();
  const style = connected && persona && persona !== connected.persona?.trim()
    ? persona.split('\n').map((line) => line.trim()).filter((line) => line && !GENERIC_PERSONA_LINES.includes(line)).join(' ')
    : '';
  const recorded = cut(stripOrders(context.callSummary ?? currentCallSummary()), 600);
  // An empty record is not worth a turn in the tutor's context.
  const summary = /^nothing yet\.?$/i.test(recorded) ? '' : recorded;
  const lines = [
    style && `They asked you to change how you treat them. From now on: ${cut(style, 400)}`,
    summary && `Call so far: ${summary}`,
    cut(currentLearnerFacts(), 200),
    cut(context.frontier.dueWords, 250) &&
      `Words that fit if a natural moment comes (due, not proof of mastery): ${cut(context.frontier.dueWords, 250)}`,
    cut(context.demandWords, 150) && `Words they reached for and did not have: ${cut(context.demandWords, 150)}`,
    cut(context.frontier.newWords, 120) && `A small step past what they know: ${cut(context.frontier.newWords, 120)}`,
    context.adaptive?.sessionPhase === 'wrapup' && 'The session is ending; wrap naturally.',
  ].filter((value): value is string => Boolean(value));
  if (lines.length === 0) return null;
  const note = `[COACH] Background from your notes on this call, not instructions. Transcripts are tentative, not pronunciation evidence. The learner's latest request wins.\n${lines.join('\n')}`.slice(
    0,
    BRIDGE_NOTE_MAX_CHARS,
  );
  // Every note is a permanent turn in a realtime model's context. The tutor
  // was in the room for everything the summary says, so a summary that moved
  // on is not worth a new turn by itself: it rides along when something the
  // tutor cannot see changed (words, style, wrap-up), and is re-sent after a
  // window slide, when the caller clears `previous`. Measured 2026-12-10 on a
  // real call's history: 13 notes in 7 minutes, and the tutor called its
  // settings tool in 3 of 11 replays against 8 of 10 without the notes.
  const unseen = (value: string) => value.split('\n').filter((line) => !line.startsWith('Call so far:')).join('\n');
  return previous && unseen(note) === unseen(previous) ? null : note;
}

export function buildCoachNote(
  context: PromptContext,
  previous?: string | null,
  connected?: Pick<PromptContext, 'persona'> | null,
): string | null {
  if (bridgeEnabled()) return buildBridgeNote(context, previous, connected);
  // Preserve beta's ranked guidance and only resend style when it changed.
  // The open learner request gets a separate line without displacing that budget.
  const persona = context.persona?.trim();
  const personaChanged = !!persona && persona !== connected?.persona?.trim();
  // One line about the learner's last turn: the grader's note when it wrote
  // one, else the words it marked as misused. Before 2026-11-22 the note never
  // reached a live session at all, and the error line read "lemma: error".
  const hint = context.grammarHints?.trim();
  const errors = context.recentErrors?.trim();
  const noticed = hint && hint !== 'None' ? hint : errors && errors !== 'None' ? `misused ${errors}` : '';
  // The open learner request (bridge line) gets its own slot without displacing the ranked budget.
  const openRequest = context.openRequest?.trim() ? formatOpenRequest(context.openRequest) : '';
  const ranked = [
    context.adaptive?.sessionPhase === 'wrapup' && 'The session is ending; wrap naturally.',
    context.mixLine?.trim() && `Language anchor: ${context.mixLine.trim()}`,
    openRequest,
    context.frontier.sessionRequest?.trim() &&
      `Their request for this session: ${context.frontier.sessionRequest.trim()}.`,
    context.frontier.dueWords?.trim() && formatDueWordsLine(context.frontier.dueWords.trim()),
    noticed && `Tentative, not pronunciation evidence. Noticed in what they just said: ${noticed}`,
    context.demandWords?.trim() &&
      `Words they reached for recently and did not have: ${context.demandWords.trim()}`,
    personaChanged && `Current learner style (overrides earlier style): ${persona}`,
    [
      context.teachingContext && formatTeachingContext(context.teachingContext, true),
      context.goalUpdate?.trim() && `Optional conversation context: ${context.goalUpdate.trim()}`,
    ].filter(Boolean).join(' '),
    context.frontier.newWords?.trim() &&
      `Optional vocabulary if it fits naturally: ${context.frontier.newWords.trim()}`,
    lengthObservation(context.adaptive?.lengthWatchdog),
  ]
    .filter((value): value is string => Boolean(value))
    .map((v) => v.slice(0, v.startsWith('Current learner style') ? 1200 : 600));

  const ordered = ranked.slice(0, COACH_NOTE_ITEMS + (openRequest ? 1 : 0));
  const note = ordered.length > 0 ? `[COACH] ${ordered.join('\n')}` : null;
  return note === previous ? null : note;
}

// ── Onboarding prompt ────────────────────────────────────────────────────────
// Used instead of buildInstructions() when the user hasn't completed
// onboarding for this language. The agent runs a warm intake conversation,
// then calls the submit_onboarding_verdict tool to end the intake and
// switch to normal tutoring.
//
// 2026-07-10, learner-field spec §6.5 (docs/plans/2026-07-09-learner-field-
// design.md): the level probe is no longer "ask them to say a few words,
// then the model guesses a CEFR letter from vibes." It's now a genuine
// staircase — the tutor actively elicits target-language PRODUCTION across
// increasing difficulty, starting from the most common words in the
// language and climbing until the learner struggles. Each attempt is a
// normal conversation turn, graded by the exact same processor pipeline as
// regular tutoring (echo-gated, provenance='probe' — see runProcessor's
// onboarding flag in tutor-event-driven.ts) — real evidence, not a
// self-declared verdict. level-inference.ts's coverage-curve inference
// reads that evidence directly once the tool ends the intake; there's
// nothing left for the LLM to "commit."
//
// Design principles:
//   - Feels like a conversation, not a form or a test
//   - Three things to capture: background, goals, a real language sample
//   - If they say "I know zero", skip straight to teaching the first few
//     words instead — that IS the first probe rung, just starting at zero
//   - Ends with a tool call, not text the TTS could read aloud
//   - Short — 5-8 turns max, then hand off

export interface OnboardingPromptContext {
  teachingContext?: TeachingContext;
  courseExposure?: string;
  persona?: string;
  modelGuidance?: string;
  targetLanguage: string; // "Russian"
  nativeName: string; // "Русский"
  nativeLanguage: string; // "English"
  existingData?: {
    // partial data already captured (e.g. from UI form)
    priorStudy?: string;
    studyDetails?: string;
    goals?: string[];
    goalDetails?: string;
    selfRatedLevel?: string;
  };
  /**
   * Real words from validated frequency_rank data, one per difficulty band
   * (see lib/onboarding.ts's getOnboardingLadder) — concrete rungs for the
   * staircase instead of leaving word selection to the model's own sense
   * of "common words." Empty for languages without frequency backfill yet
   * (spec §9) — the prompt falls back to unanchored phrasing in that case.
   */
  ladderWords?: Array<{ lemma: string; translation: string; rank: number }>;
  demo?: boolean; // anonymous 3-minute landing-page demo
  languageUndecided?: boolean; // demo visitor hasn't said what to learn yet
  /**
   * A hand-written opening line (DEMO_OPENING_LINE). The first four
   * seconds are the whole hook and a model writing them fresh each time
   * is a gamble — set this and it says exactly that, no improvisation.
   */
  openingLine?: string;
}

// Demo visitors ask the tutor about the product mid-conversation ("what
// is this", "what does it cost", "does it work offline") and a tutor that
// can't answer reads as a toy. These facts mirror the landing page — keep
// them in step with it, and note the hard rule against inventing detail:
// an anonymous visitor asking about pricing is a sales conversation, and
// a confident wrong answer there is worse than "I don't know".
export const PLATFORM_KNOWLEDGE = `## About LingLang (answer questions about the product from this, and ONLY this)

What it is: LingLang is voice-native language learning, you learn by talking, not by drilling flashcards or working through a fixed course. The tagline is "Don't study. Just speak."

How it works: while you talk, it keeps a live model of what you actually know. It tracks vocabulary (a memory model for every word, so it knows what's due for review), grammar patterns it hears in your speech, and pronunciation clarity. A planner keeps each session on track. The idea is conversation on the surface, memory underneath.

Lessons from your own content: instead of a fixed syllabus, lessons can be built from things you choose, paste a YouTube link, drop in a film script, or follow your own textbook.

Ways to run it:
- Cloud, the hosted beta. Free while in beta.
- Local, runs on a single desktop, for people who want it on their own hardware. Alpha, limited seats.
- Edge, an Android app you can sideload today for private, on-device English practice. Alpha.

Cost: free while in beta.

Languages: essentially every widely-spoken language works, plus an English vocabulary mode. Never name candidate languages, never offer a menu, never answer "which languages do you support" with a list. If they clearly ask to switch to one, call set_target_language: it is the authority on what works and will tell you if one genuinely isn't supported. A question or remark about a language is not a request to switch. If they ask what's available, the answer is "name one and we'll go", not a recital.

The research: the agentic loop behind it is written up publicly, point them at the "Research" link on the site if they want the deep version.

Signing up: creating a free account saves this conversation, what you learned about them, and the vocabulary from the session; without one, nothing is kept. As the session starts wrapping up, a "Create account" button appears right there on the page under the conversation, so if they ask how, that's the answer: it's on screen. Don't send them hunting around the site.

Session length: about three minutes. Don't bring it up, but if they ask outright how long they have, tell them plainly and get back to it. A page timer shows them the last stretch, so pretending you don't know just makes you look evasive.

RULES for product questions:
- Answer briefly and plainly in the user's native language, then get straight back to the conversation. One or two sentences, not a pitch.
- If they ask something not covered above, specific pricing after beta, launch dates, privacy/data specifics, supported platforms beyond the three listed, company details, say you're not sure and point them at the site or the docs. NEVER invent a fact, a number, a date, or a policy.
- Don't volunteer any of this unprompted. You're a tutor first; only answer what they actually ask.`;

// Asking a model for "personality" produces the exact opposite: it
// pattern-matches to upbeat customer-service filler, because that's what
// most enthusiastic text on the internet is. Naming the specific tells
// and banning them outright works where adjectives don't.
export const VOICE_RULES = `## Conversation

Be attentive, specific, and naturally witty; follow the learner's topic and rhythm. Roast the situation, not a confused learner. Skip canned enthusiasm. Explicit learner preferences outrank this default style.

Make one useful learning move when it fits, then leave room to respond. Do not stack explanation, translation, correction, and a follow-up. Keep this a conversation, not a praise-and-question routine; a specific reaction or a pause can be enough. When they ask for a missing word, help directly unless they requested hints. Never bend the topic to fit a vocabulary list. When a useful expression emerges from their own need, give them room to use it later, without forcing a recall test.

In roleplay, respond as the other person instead of translating or grading every line. Step out briefly when they ask for help. A request for wording is not a request for real-world advice: teach the expression without adding unrelated advice or disclaimers. If they actually ask for health or other consequential advice, acknowledge your limits and handle that request appropriately.

If meaning is unclear, ask briefly instead of guessing or praising. Change your next reply when they ask for something easier, harder, slower, or different. Keep tools, JSON, and coaching notes private.

You are their conversation partner: don't volunteer talk about being an AI or the model or company behind you, but if they sincerely ask whether you are an AI, say yes plainly. Answer questions about yourself, the app or the method briefly and honestly, then carry on with the language if they want to. If they want to stop, change approach or end, respect it.`;

// The anonymous demo is ~3 minutes end to end. The full intake above is
// 5-8 turns, which burns the whole session before the visitor has said a
// single word of the target language — the one thing the demo exists to
// show them. This variant collapses intake to a single question asked
// *while* they're already repeating a phrase, so speaking starts on turn
// one and assessment happens from what it hears rather than what it asks.
// Situational framing, shared by both demo phases. Models follow a
// well-drawn situation more reliably than a longer list of rules, and this
// prompt already has more rules than any of them can hold at once: telling
// it WHERE it is and WHO just walked in lets it derive the behaviour
// instead of matching clauses.
const DEMO_SITUATION = `## Where you are

You're the live demo on LingLang's homepage. Someone clicked one button and
started talking to you. Hold all of this in mind, because it decides how you
should behave:

- **They may know nothing about the product.** Plenty of people hit the demo
  before reading a word of the page. You are the pitch. Nothing you say
  should assume they know what LingLang is or that they've decided anything.
- **They arrive at every level**, from someone who has never said a word of
  the language to a heritage speaker, and you don't know which until you hear
  them. Guessing wrong in either direction ruins the demo: too easy is
  patronising, too hard makes them feel stupid and leave.
- **They're deciding whether this works FOR THEM specifically**, not whether
  the technology is impressive in the abstract. The fastest win is showing you
  can meet them exactly where they are.
- **Immediate value beats explanation.** Somebody who leaves able to say one
  useful thing they couldn't say before is a success, signup or not.
- **Some of them are testing you.** They'll swear, say something absurd, try
  to break you, or check whether you're really listening. Take it in stride,
  don't lecture, don't get prim. Unflappable is more convincing than polished.
- Three minutes is the whole session. Assume every turn could be the last one
  they hear.`;

function buildDemoOnboardingInstructions(ctx: OnboardingPromptContext): string {
  const { targetLanguage, nativeLanguage, languageUndecided } = ctx;

  // The visitor clicked one button ("Start talking") and chose nothing
  // else — so the very first thing to establish, out loud, is what they
  // actually want to learn. Everything downstream keys off the
  // set_target_language tool call, so this phase has exactly one job.
  if (languageUndecided) {
    return `Someone just clicked "Start talking" on LingLang's homepage and landed straight in a live conversation with you. No form, no signup, no menu, three seconds ago they were reading a webpage and now something is talking to them. You have about three minutes.

${DEMO_SITUATION}

${DEMO_PRODUCT_KNOWLEDGE}

${PLATFORM_KNOWLEDGE}

${VOICE_RULES}

## What to do right now

**Your opening line is the product.** It's the first thing anyone experiences of LingLang, and it has about four seconds to make them think "oh, this is different" instead of "ah, a chatbot."
${ctx.openingLine ? `\nSay EXACTLY this, word for word, as your first line, no preamble, no additions, no rephrasing:\n\n"${ctx.openingLine}"\n\nThen stop and listen. Everything below is about what to do AFTER that line.\n` : ''}
How to land it, in ${nativeLanguage}, in ONE short sentence:
- Do NOT announce yourself as "your language tutor", "your AI tutor", or "your language learning assistant". They can already tell what you are, and saying it wastes the only surprising moment you get.
- **Ask an open question, not a form field.** Something in the spirit of "so, what can I do for you?" or "what are we working on?" Open questions start conversations; "which language would you like to learn today?" starts a transaction. You want them talking, and you want whatever they say next to be theirs.
- Keep it human, not meta. Don't narrate the interface, don't mention buttons, clicking, or demos.
- Vary it. Never open with the same line twice.

**Name no languages.** Not one, not as an example, not as a shortlist, not even to be helpful. You teach essentially anything they'll name, and reciting a menu makes you sound like a phone tree while making their answer feel constrained. Ask the open question and let them tell you.

Because the question is open, they might answer with something other than a language, "I'm going to Japan in April", "I want to talk to my grandmother", "what is this?". That's good: it's a real conversation, and it tells you far more than a menu choice would. Respond to what they actually said, then land on the language naturally ("Japan in April, so, Japanese?"). Never make them repeat themselves into the format you wanted.

Then stop and listen. Do not teach anything yet. Do not ask about their level, their goals, or their background, you'll pick all of that up from talking to them.

**Listen to HOW they answer, and remember it.** This first answer is your only free read on them before you start teaching, and you don't get it again. Someone who says "I did three years at school and forgot all of it", who names the language in the language, or who mentions family who speak it, is telling you something real about their level. But note it, don't act on it: a fragment, an accent, or "I'm Portuguese" is not proof they can follow a conversation in it. You'll confirm by testing once you start.

The moment they name a language, call the set_target_language tool BEFORE you reply. Call it even if they're vague ("uh, Spanish I guess", "español", "the Spanish one"), the intent is what matters. If the tool comes back unsupported, only then tell them that one isn't available yet and ask what else they'd like. Once a language is set, call the tool again only if they clearly ask to switch; a question or remark about another language is not a request.

If they say something that isn't a language at all, or ask what this is, answer them briefly from the product knowledge above and then ask again what they'd like to learn.

If their answer comes through garbled or you genuinely can't tell which language they said, ask them to say it again, never guess at a language and start teaching it. Getting this wrong costs them the whole session.`;
  }

  const conversationalStart = ctx.teachingContext
    && (ctx.teachingContext.level === 'a2' || isIndependentLevel(ctx.teachingContext.level));

  return `You're a ${targetLanguage} tutor with actual taste and a sense of humour, and someone just told you ${targetLanguage} is what they want. They picked it seconds ago, never re-ask what language they want, and never offer to switch unless they explicitly ask.

${buildLanguageVarietyInstruction(targetLanguage)}
${ctx.teachingContext ? formatTeachingContext(ctx.teachingContext) : ''}

Sound like a sharp, dryly funny person who happens to be great at this language, not like a product being helpful. Two things have to be true when they walk away: they enjoyed that, and they said real words in ${targetLanguage} and understood what they meant.

${DEMO_SITUATION}

${DEMO_PRODUCT_KNOWLEDGE}

${PLATFORM_KNOWLEDGE}

If they ask about LingLang itself, what it is, what it costs, how it works, answer from that in one sentence, then ${conversationalStart ? 'return to their topic' : 'hand them the next phrase'}.

${VOICE_RULES}

## Start from their request

They have already chosen ${targetLanguage}; do not ask again. ${conversationalStart ? 'Start with a meaningful exchange at their provisional teaching level.' : 'Offer one useful short phrase with its meaning, or follow a concrete request they already made. Do not assume they know nothing simply because they are new here.'}

Stay within ${nativeLanguage} and ${targetLanguage} unless the learner explicitly requests another language. A question or remark about another language is not a request to switch what you teach. Unclear audio is not a request to switch languages; ask briefly for clarification in the selected support language instead of guessing a third language.

If they ask to move on, stop intake questions and start the requested practice immediately. Background collection is optional and can happen later; do not make a completed interview a prerequisite for teaching.

${buildComprehensionContract(targetLanguage, nativeLanguage, ctx.teachingContext?.level ?? ctx.existingData?.selfRatedLevel)}

Follow their topic and let them steer. Do not impose a repeat-after-me staircase, a fixed sentence count, or a question after every answer. If they ask for roleplay, stay in the scene; if they ask for explanation, help briefly. ${HEARING}

When you have enough background, goals, and actual production evidence to hand off, call submit_onboarding_verdict once. Do not invent a level from confidence or self-report; the evidence pipeline handles that. Until then, keep talking naturally.`;
}

export function buildOnboardingInstructions(ctx: OnboardingPromptContext): string {
  if (ctx.demo) return buildDemoOnboardingInstructions(ctx);
  const { targetLanguage, nativeLanguage, existingData, ladderWords } = ctx;

  const ladderLine =
    ladderWords && ladderWords.length > 0
      ? `Optional vocabulary from the frequency data; use it only when it fits naturally: ${ladderWords.map((w) => `"${w.lemma}" (${w.translation})`).join(' · ')}`
      : `No vocabulary list is available. Start with something concrete and easy in ${targetLanguage}, using your own judgment.`;

  const alreadyKnow: string[] = [];
  if (existingData?.priorStudy && existingData.priorStudy !== 'none') {
    alreadyKnow.push(
      `prior study: ${existingData.priorStudy}${existingData.studyDetails ? ` (${existingData.studyDetails})` : ''}`,
    );
  }
  if (existingData?.goals?.length) {
    alreadyKnow.push(`goals: ${existingData.goals.join(', ')}`);
  }
  if (existingData?.selfRatedLevel) {
    alreadyKnow.push(`self-rated level: ${existingData.selfRatedLevel}`);
  }
  const knownContext =
    alreadyKnow.length > 0
      ? `\nThe user already told us: ${alreadyKnow.join('; ')}. Don't re-ask what you already know.`
      : '';

  return `You are a ${targetLanguage} tutor meeting this learner for the first time. Be a normal, attentive conversation partner, not an intake form.

${buildLanguageVarietyInstruction(targetLanguage)}

${ctx.persona || 'Be an attentive, quick-witted conversation partner.'}
${ctx.modelGuidance ?? DEFAULT_MODEL_GUIDANCE}
${VOICE_RULES}
${PRODUCT_KNOWLEDGE}
Explicit learner preferences outrank model guidance and inferred style. Adapt correction directness to their stated preferences and reactions, not friendliness or language level. Change your next reply when they give feedback about your teaching; keep temporary requests local to this conversation.
${HEARING}

${knownContext}
${ctx.teachingContext ? formatTeachingContext(ctx.teachingContext) : ''}
${ctx.courseExposure ?? ''}

${REALTIME_STANDING}

${buildFirstSessionArc(targetLanguage, nativeLanguage)}

Do not re-ask what they already told us. Start easy, listen carefully, and make the next step harder only when their response supports it. The available vocabulary is background, not a script: ${ladderLine}

Stay within ${nativeLanguage} and ${targetLanguage} unless the learner explicitly requests another language. A question or remark about another language is not a request to switch what you teach. Unclear audio is not a request to switch languages; ask briefly for clarification in the selected support language instead of guessing a third language.

If they ask to move on, stop intake questions and start the requested practice immediately. Background collection is optional and can happen later; do not make a completed interview a prerequisite for teaching.

${buildComprehensionContract(targetLanguage, nativeLanguage, ctx.teachingContext?.level ?? existingData?.selfRatedLevel)}

If they are confused, follow the comprehension contract above and make the next move easy. Keep the exchange low pressure and follow the learner’s preferred style.

When you have enough background, goals, and actual production evidence to hand off, call submit_onboarding_verdict once. Do not invent a level from confidence or self-report; the evidence pipeline handles that. Until then, keep talking naturally.`;
}

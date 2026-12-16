/**
 * Event-Driven Tutor Agent (Optimized)
 *
 * This version separates Processor and Planner with smart triggers:
 * - PROCESSOR: Analyzes utterance + updates SRS (runs every turn by default)
 * - PLANNER: Produces teaching nudges (runs on timer + signal accumulation)
 *
 * Architecture:
 *   User speaks → STT → UserInputTranscribed event
 *                              ↓
 *              ┌───────────────┴───────────────┐
 *              ↓                               ↓
 *        LLM responds                   Processor (every turn)
 *        (immediate)                    └─> Analyze + Update SRS
 *              ↓                               ↓
 *        TTS speaks                     signals accumulate
 *                                       └─> Planner (timer)
 *                                              ↓
 *                                    [nudge injected into instructions]
 *
 * Planner Triggers:
 * - Session start (skip if no vocab)
 * - Timer tick (30s) when signals pending
 * - After processor SRS updates
 */
import {
  type JobContext,
  type JobProcess,
  WorkerOptions,
  cli,
  defineAgent,
  voice,
} from '@livekit/agents';
import { independentSpeechSupported } from './config/language-catalog.js';
import { llm } from '@livekit/agents';
import * as openai from '@livekit/agents-plugin-openai';
import * as silero from '@livekit/agents-plugin-silero';
import * as dotenv from 'dotenv';
import { eq } from 'drizzle-orm';
import { callLanguagesFromMetadata } from './shared/call-languages.js';
import { isSameLanguagePair } from './lib/language-selection.js';
import { qwenRealtimeToolsEnabled } from './llm/qwen-realtime.js';
import {
  LanguageCandidateLedger,
  LanguageSwitchGate,
  buildLanguageConfirmationNote,
  buildLanguageSwitchedNote,
  commitTargetLanguage,
  createConfirmLanguageSwitchTool,
  createSetTargetLanguageTool,
  routeLanguageTrigger,
  type LanguageApplyResult,
  type SetTargetLanguageDeps,
} from './lib/language-switch.js';
import { CallPresence } from './lib/call-presence.js';
import { DEMO_PRODUCT_KNOWLEDGE, PRODUCT_KNOWLEDGE } from './config/prompts/product-knowledge.js';
import {
  LearnerSpeechWindow,
  REMEMBER_PREFERENCE_RULE,
  createRememberPreferenceTool,
  buildOpeningCue,
  formatPriorSessionHint,
  readStartupSessionMemory,
} from './lib/session-memory.js';
import { spawn } from 'node:child_process';
import { rename, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as z from 'zod';
import {
  REALTIME_MODE_NAMES,
  SESSION_FALLBACK_LANGUAGE,
  getLanguageConfig,
  isRealtimeOnlyLanguage,
  nativeLanguageName,
  resolveLanguageConfig,
  resolveSessionLanguage,
  withPortugueseVariety,
} from './config/languages.js';
import {
  PLATFORM_KNOWLEDGE,
  buildCoachNote,
  buildInstructions,
  buildOnboardingInstructions,
} from './config/prompts/base.js';
import type { PromptContext } from './config/prompts/base.js';
import { PLANNER_SYSTEM_PROMPT, buildPlannerPrompt, plannerSystemPrompt } from './config/prompts/supervisor.js';
import {
  bridgeEnabled,
  currentBridgeTranscript,
  detectWindowSlide,
  setBridgeTranscript,
  setCallSummary,
  setLearnerFacts,
} from './lib/bridge-mode.js';
import { LearnerSignals, pickHearing, type LearnerTurnMeasure } from './lib/learner-signals.js';
import { REALTIME_VOICES, VOICE_HINTS, resolveVoice } from './config/voices.js';
import { TeachingVisuals } from './shared/teaching-visual.js';
import { ChatCards, type ChatCard } from './shared/chat-cards.js';
import { buildOpeningInput, buildWelcomeCard } from './config/prompts/first-session.js';
import { SessionRecap } from './lib/session-recap.js';
import { createSettingsTools, displayValue, SETTINGS_TOOLS_RULE, type SettingsPatch } from './tools/settings-tools.js';
import { createLearnerRecordTools, LEARNER_RECORD_RULE } from './tools/learner-record-tools.js';
import { readLearnerRecord } from './lib/learner-record.js';
import { configureVisualToolAudio } from './lib/visual-tool-audio.js';
import { createTeachingVisualTool, lookupTeachingImage } from './tools/teaching-visual-tool.js';
import { portugueseVarietyStore } from './lib/portuguese-variety.js';
import { languagePreferencesFromMetadata } from './shared/portuguese-variety.js';
import { db } from './db/index.js';
import { readPlan } from './lib/knowledge/current-plan.js';
import { users } from './db/schema.js';
import {
  COACH_TOOL_INSTRUCTIONS,
  CoachContext,
  createCoachContextTool,
} from './lib/coach-context.js';
import { ContextManager } from './lib/context.js';
import type { ConversationEvent } from './lib/conversation-archive.js';
import { createConversationArchive } from './lib/conversation-store.js';
import { recomputeActiveChunkCoverage, skipActiveChunk } from './lib/curriculum.js';
import { buildEvidencePacket, evidenceMode } from './lib/evidence/runtime.js';
import { runShadow } from './lib/evidence/service.js';
import {
  DecisionWindow,
  WakeTracker,
  askDecisionModel,
  buildDecisionState,
  decisionLineFromEvent,
  decisionQuestions,
  decisionShadowConfig,
  formatPlannerTranscript,
  formatShadowDecision,
} from './lib/decision-model.js';
import { priorLearnerTextsFrom } from './lib/grading-eligibility.js';
import { gradingDecisionLogEnabled, logGradingDecisions, newGradingTrail } from './lib/grading-decision-log.js';
import { type SessionMode, buildFrontierInfo, offeredWords } from './lib/frontier.js';
import {
  MAX_THROTTLE_NOTCHES,
  buildMixLine,
  buildSupportNudge,
  computeTargetShare,
  detectLanguageUsePreference,
  findForeignScriptChar,
  measureTargetShare,
  targetShareForLevel,
} from './lib/language-mix.js';
import { invalidateLearnerView, readLearnerView } from './lib/learner-view.js';
import { readPlannerGoalContext } from './lib/planner-goal-context.js';
import { buildSrsOutcomes, createSrsSelection, selectionForPayload, srsInsightsEnabled, setSrsInsightsSessionEnabled } from './lib/srs-insights.js';
import { sessionFeaturesFromMetadata } from './shared/early-access.js';
import type { SrsSelection } from './shared/srs-insights.js';
import { lexicalCeiling } from './lib/lexical-grounding.js';
import { measureReplyCoverage } from './lib/lexical-lint.js';
import { CoverageTally } from './lib/target-coverage.js';
import { llmEvents } from './lib/llm-events.js';
import { recordErrorObservations, recordUtterance } from './lib/memory.js';
import { startTurnShadow } from './lib/knowledge/turn-shadow.js';
import { profileIdentity, resolveConversationRoute } from './lib/model-prompts/profile.js';
import { readProfile } from './lib/model-prompts/store.js';
import {
  buildOnboardingContext,
  completeOnboarding,
  getOnboardingLadder,
  getOnboardingState,
  saveOnboardingData,
} from './lib/onboarding.js';
import { parseOnboardingSignal } from './lib/onboarding-signal.js';
import { parseSupervisorPersona } from './lib/persona-policy.js';
import { OpenRequestLedger } from './lib/open-request.js';
import { parsePlannerFinal } from './lib/planner-final.js';
import { readPersona } from './lib/persona.js';
import { RealtimeIndependentStt } from './lib/realtime-independent-stt.js';
import { TranscriptSummary } from './lib/transcript-summary.js';
import { CallTimeline } from './lib/call-timeline.js';
import { ProvisionalCaptions } from './lib/provisional-captions.js';
import { RealtimePttEnd } from './lib/realtime-ptt-end.js';
import { assessRealtimeTranscript } from './lib/realtime-transcript-guard.js';
import { RealtimeUtteranceTracker } from './lib/realtime-utterances.js';
import { trackLearnerCapture } from './lib/capture-stats.js';
import type { SessionCaptureStats, SummaryTurn } from './lib/session-summary.js';
import { annotateCanonicalAudioTurn, buildGroundedSessionSummary, sessionContinuity } from './lib/session-summary.js';
import { StrayGenerationGuard } from './lib/stray-generation-guard.js';
import { LiveVoiceSwitch, VOICE_SWITCH_CUE, liveVoiceSwitchEnabled } from './lib/voice-switch.js';
import { emitEvent, getSessionId, onAgentEvent, setSessionId } from './lib/trace.js';
import { TranscriptDeduplicator } from './lib/transcript-deduplicator.js';
import { buildLearnerPromptContext, formatRecentErrors, formatTeachingContext, resolveTeachingContext } from './lib/tutor-prompt-context.js';
import { loadCourseExposureContext } from './lib/course-research-context.js';
import { CourseResearchContextRefresh } from './lib/course-research-context-refresh.js';
import { UserAudioTap } from './lib/user-audio-tap.js';
import { resolveAnalysisEndpoint } from './llm/analysis-endpoint.js';
import { postPlannerCompletion, plannerFailureDisposition } from './llm/planner-request.js';
import { defaultProviderPauseMs, formatProviderFailure } from './llm/provider-failure.js';
import { BackgroundTasks } from './lib/background-tasks.js';
import { saveAudioSpan } from './lib/call-audio.js';
import type { AudioSpanMeta } from './lib/call-audio.js';
import {
  GemmaAudioSTT,
  audioPayloadRegistry,
  registerUserAudioSpan,
  setAudioTranscript,
} from './stt/gemma-audio-stt.js';
import { getQwen3ASRTimeoutMs, transcribeAudioWithQwen3ASR } from './stt/qwen3-asr-client.js';
import { contentTools } from './tools/content-tools.js';
import { dbTools } from './tools/db-tools.js';
import { runProcessor, transcribeAudioWithLocalLLM } from './tools/supervisor-functions.js';

// override:true ensures .env.local always wins over inherited shell env —
// otherwise a stray SERVICE_MODE=cloud from a parent shell silently pins us
// to the cloud stack and the local gemma-audio path never runs.
const _dotenvResult = dotenv.config({ path: '.env.local', override: true });
const _envMode = process.env.SERVICE_MODE || 'local';
const _envTts = process.env.TTS_MODE || 'local';
const _envLlm = process.env.LOCAL_LLM_URL || 'unset';
const _envLlmModel = process.env.LOCAL_LLM_MODEL || 'unset';
console.log(
  `[ENV] SERVICE_MODE=${_envMode} TTS_MODE=${_envTts} LLM_URL=${_envLlm} LLM_MODEL=${_envLlmModel} (dotenv loaded ${_dotenvResult.parsed ? Object.keys(_dotenvResult.parsed).length : 0} vars${_dotenvResult.error ? `, error: ${_dotenvResult.error.message}` : ''})`,
);

// ============================================================================
// CONVERSATION HISTORY (for context)
// ============================================================================

/**
 * Audio-aware turn: a user turn may carry a `data:audio/wav;base64,...` URI
 * captured by GemmaAudioSTT (the STT pass-through). The Tutor's main LLM
 * resolves placeholders into audio_url content; the Processor and Planner do
 * the same so they can critique pronunciation, not just lexemes/grammar.
 */
interface AudioAttachment {
  audioId: string;
  audioUri: string; // data:audio/wav;base64,...
  durationSec: number;
}

interface ConversationTurn {
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  audio?: AudioAttachment; // present on user turns that came in as native audio
}

class ConversationHistory {
  private turns: ConversationTurn[] = [];
  private canonicalTurns: SummaryTurn[] = [];
  // Planner maintains a running summary for older context. In bridge mode
  // that summary is the tutor's only memory past its window, so the planner
  // reads more of the call each time it writes one.
  private maxTurns = process.env.LINGLANG_BRIDGE === '1' ? 24 : 5;

  /**
   * False for a text-only local backend (Qwen3.5-9B, no audio modality) —
   * getLatestTurnMessages() must never attach a real audio_url content
   * block in that case, or the Processor's grading request to the same
   * vLLM server 400s. The transcript is already inline in `content`
   * (GemmaAudioSTT appends it after the `[audio key=...]` placeholder), so
   * falling through to the plain-text branch loses nothing but tone/
   * pronunciation nuance from the raw clip.
   */
  constructor(private audioCapable: boolean = true) {}

  addUserTurn(content: string, audio?: AudioAttachment) {
    this.turns.push({ role: 'user', content, timestamp: Date.now(), audio });
    this.canonicalTurns.push(
      audio ? { role: 'user', content, audioId: audio.audioId } : { role: 'user', content },
    );
    this.trim();
  }

  addAssistantTurn(content: string) {
    if (process.env.LINGLANG_STRICT_RECALL === '1') {
      this.strictTutorText = [...this.strictTutorText, content].slice(-this.maxTurns);
    }
    this.turns.push({ role: 'assistant', content, timestamp: Date.now() });
    this.canonicalTurns.push({ role: 'assistant', content });
    this.trim();
  }

  private trim() {
    if (this.turns.length > this.maxTurns) {
      this.turns = this.turns.slice(-this.maxTurns);
    }
  }

  getContext(): string {
    return this.turns
      .map((t) => `${t.role === 'user' ? 'User' : 'Tutor'}: ${t.content}`)
      .join('\n');
  }

  getEvidenceTurns(): { role: 'user' | 'assistant'; content: string }[] {
    return this.turns.map((t) => ({ role: t.role, content: t.content }));
  }

  // Context only: taking a snapshot does not accept or publish a learner turn.
  // Queued native finals must not observe tutor output arriving after ingress.
  snapshotContext(): ConversationHistory {
    const snapshot = new ConversationHistory(this.audioCapable);
    snapshot.turns = this.turns.map((turn) => ({ ...turn }));
    snapshot.strictTutorText = this.strictTutorText;
    return snapshot;
  }

  getCanonicalTurns(): SummaryTurn[] {
    return this.canonicalTurns.slice();
  }

  /**
   * Replace an audio user turn's placeholder text with the words the
   * Processor actually extracted from it. Without this, the text-only
   * planner sees "User: [audio key=... dur=1.60s]" — it was strategizing
   * off half a conversation (tutor lines only, confirmed in a live planner
   * prompt 2026-07-02). Matched by audio key because the processor
   * completes asynchronously — by then the user may already be on a
   * later turn.
   */
  annotateUserTurnByAudioKey(audioId: string, heardText: string) {
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const t = this.turns[i]!;
      if (t.role === 'user' && t.audio?.audioId === audioId) {
        t.content = heardText;
        break;
      }
    }
    annotateCanonicalAudioTurn(this.canonicalTurns, audioId, heardText);
  }

  /**
   * Flat-text version of the last exchange only (tutor's previous line +
   * the current user turn). See getLatestTurnMessages for why this is
   * kept minimal — this is the text-fallback twin of that method, used
   * when there's no audio for the current turn.
   */
  getLastExchangeText(): string {
    const n = this.turns.length;
    if (n === 0) return '';
    const last = this.turns[n - 1]!;
    const prev = n >= 2 ? this.turns[n - 2] : null;
    const lines: string[] = [];
    if (prev && prev.role === 'assistant') lines.push(`Tutor: ${prev.content}`);
    lines.push(`${last.role === 'user' ? 'User' : 'Tutor'}: ${last.content}`);
    return lines.join('\n');
  }

  /**
   * Plain text of the tutor's last 1-2 assistant turns, tutor-only — for the
   * deterministic echo gate (learner-field spec §3.3) and the qualifier's
   * tutor-supply check. Kept separate from getLastExchangeText /
   * getLatestTurnMessages on purpose: it is never a conversation message to
   * the grading LLM (see getLatestTurnMessages's note on why assistant text
   * caused the model to grade its own sentences as user speech). The local
   * analyzer gets it only as one labelled provenance-only system line for
   * `tutorForm`; writes still require grounding in the learner's own text.
   */
  getRecentTutorText(): string {
    return this.turns
      .filter((t) => t.role === 'assistant')
      .slice(-2)
      .map((t) => t.content)
      .join(' ');
  }

  // Learner fragments evict tutor turns from the mixed planner window. Keep
  // a bounded tutor-only tail, frozen at speech ingress rather than ASR return.
  private strictTutorText: string[] = [];

  getTutorEvidenceText(): string {
    if (process.env.LINGLANG_STRICT_RECALL === '1') return this.strictTutorText.join(' ');
    return this.turns.filter((t) => t.role === 'assistant').map((t) => t.content).join(' ');
  }

  /**
   * Minimal Processor context: the CURRENT user turn ONLY, as audio if
   * present. No prior turns, not even the tutor's immediately-preceding
   * line — see the note inside for why that was tried and rolled back.
   *
   * 2026-07-02: this originally sent a 5-turn window with up to 3 recent
   * audio clips plus interleaved assistant text. Confirmed live: with that
   * much context in view, the Processor tagged words from the assistant's
   * OWN prior turn as if the user had said them — a real, complex sentence
   * graded "correct_use" that the user never spoke, which directly
   * corrupted level inference. A wider window doesn't help this model
   * reason better about "whose turn is this"; it just gives it more
   * surface area to get confused on. One user turn in, one word-tagging
   * job out.
   */
  getLatestTurnMessages(): any[] {
    const out: any[] = [];
    const n = this.turns.length;
    if (n === 0) return out;

    const last = this.turns[n - 1]!;

    // 2026-07-02, round two: including the tutor's previous line (even as
    // its own message, even with an explicit "don't tag this" instruction)
    // was NOT enough — confirmed live, repeatedly, the model kept copying
    // the assistant's own sentence into the lexeme output as if the user
    // had said it (e.g. a 22-word Russian reply graded as "correct_use"
    // the user never spoke). A prompt instruction is not a hard constraint
    // for a 12B model; the only reliable fix is to not put the assistant's
    // text in front of it at all. Losing "scaffolded" detection accuracy
    // is a worthwhile trade for not writing hallucinated FSRS grades.
    if (last.role === 'user') {
      // A turn whose content is already the learner's real words (realtime
      // sessions: Gemini's inputTranscription) must go down the TEXT branch
      // even when an audio clip is attached. The clip is a tap segment whose
      // duration comes from text arrival, not speech — an 11-word turn logged
      // `dur=0.3s`, which caps the ceiling at 2 words and tells the model
      // "at most ~2 words could fit", while the analysis endpoint is
      // text-only anyway. Result before this fix: every realtime turn skipped
      // by the supervisor's audio-without-transcript guard (Sept 4) or
      // gutted by the hallucination ceiling. See docs: SRS wrote nothing
      // between 2026-09-03 and 2026-09-10 because of this.
      const placeholderTurn = /^\[audio key=/.test(last.content);
      if (last.audio && this.audioCapable && placeholderTurn) {
        // 2026-07-02: a 1.57s clip produced a fabricated 9-word English
        // sentence — physically impossible (speech tops out ~2-3
        // words/sec, so ~4 words max). The system prompt's "return empty
        // if unclear" is a soft judgment call the model doesn't reliably
        // follow; a computed, per-turn word ceiling is a hard number it
        // can actually check itself against.
        const maxWords = Math.max(2, Math.round(last.audio.durationSec * 3));
        out.push({
          role: 'user',
          content: [
            {
              type: 'text',
              text: `[User spoke for ${last.audio.durationSec.toFixed(2)}s — at most ~${maxWords} words could physically fit in that time. Grade only the words you clearly hear. Do not invent content beyond what's physically possible in this clip — if you can't make out real words, return an empty lexemes array.]`,
            },
            { type: 'audio_url', audio_url: { url: last.audio.audioUri } },
          ],
        });
      } else {
        out.push({ role: 'user', content: last.content });
      }
    }

    return out;
  }
}

// ============================================================================
// LOCAL SERVICE AUTO-START
// ============================================================================

function httpGet(url: string, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    http
      .get(url, (res) => {
        clearTimeout(timer);
        resolve(res.statusCode !== undefined && res.statusCode < 500);
      })
      .on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
  });
}

async function ensureLocalServices(): Promise<void> {
  // 2026-07-12: this runs from `prewarm`, which fires once per worker
  // process before any job (and therefore any per-session mode) exists —
  // a single worker process serves whichever mode the NEXT dispatch asks
  // for via job metadata (see resolveServiceMode), so this can't know in
  // advance which one that'll be. Check both local-service groups
  // unconditionally; skipped health checks just don't push a `checks`
  // entry, so this stays a no-op cost for whichever half turns out
  // unused this session.
  const ttsMode = process.env.TTS_MODE || 'local';
  const checks: Array<{ name: string; url: string }> = [];

  if (ttsMode === 'local') {
    checks.push({ name: 'TTS', url: 'http://localhost:8882/v1/audio/speech' });
  }

  // 2026-09-09: was hardcoded to :8093 (dead Gemma QAT box) so the probe
  // reported the LLM down even when :8889 was serving, and every session
  // logged a bogus `[LocalServices] Down: LLM` line. Follow the same env
  // chain the factory uses for the actual call.
  checks.push({
    name: 'LLM',
    url: `${(process.env.PROCESSOR_LLM_URL || process.env.LOCAL_LLM_URL || 'http://localhost:8889/v1').replace(/\/+$/, '')}/models`,
  });

  if (checks.length === 0) {
    return; // nothing local to check (e.g. gemini / cloud-only)
  }

  const t0 = Date.now();
  const results = await Promise.all(
    checks.map(async (c) => {
      const tStart = Date.now();
      const ok = await httpGet(c.url);
      return { ...c, ok, latencyMs: Date.now() - tStart };
    }),
  );
  const down = results.filter((r) => !r.ok);

  // Emit per-service health event so a dead backend is visible at session start
  // (not buried in agent_output.log).
  for (const r of results) {
    try {
      emitEvent('services.health', {
        name: r.name,
        url: r.url,
        healthy: r.ok,
        latencyMs: r.latencyMs,
      });
    } catch {
      /* trace not initialized in prewarm — harmless */
    }
  }

  if (down.length === 0) {
    console.log(`[LocalServices] All ${results.length} services healthy (${Date.now() - t0}ms)`);
    return;
  }

  console.warn(
    `[LocalServices] Down: ${down.map((d) => `${d.name}@${d.url}`).join(', ')} — agent will rely on fallbacks or fail. Start with systemd or check service health.`,
  );
}

// ============================================================================
// AGENT DEFINITION
// ============================================================================
// SESSION SUMMARY — canonical evidence, no extra LLM call
// ============================================================================

async function persistSessionSummaryAsync(
  userId: string,
  targetLang: string,
  startedAt: Date,
  runningSummary: string,
  canonicalTurns: SummaryTurn[],
  stats: {
    totalSrsUpdates: number;
    allErrors: Array<{ lemma: string; rule?: string }>;
  },
  capture?: SessionCaptureStats,
  nativeLanguage?: string,
): Promise<void> {
  const endedAt = new Date();
  const durationMinutes = Math.round((endedAt.getTime() - startedAt.getTime()) / 60_000);

  if (durationMinutes < 1) return; // too short to summarize

  // De-duplicate errors by lemma, keep last rule seen
  const errorMap = new Map<string, string>();
  for (const e of stats.allErrors) {
    errorMap.set(e.lemma, e.rule || 'error');
  }
  const errorsPattern =
    [...errorMap.entries()].map(([lemma, rule]) => `${lemma}: ${rule}`).join('; ') || null;

  const evidence = { turns: canonicalTurns, nativeLanguage, targetLanguage: targetLang, capture };
  const { nextSessionHint } = sessionContinuity(evidence);

  const summary = buildGroundedSessionSummary({
    durationMinutes,
    plannerSummary: runningSummary,
    totalSrsUpdates: stats.totalSrsUpdates,
    ...evidence,
  });

  await ContextManager.writeSessionSummary(userId, {
    languageCode: targetLang,
    startedAt,
    endedAt,
    durationMinutes,
    topicsCovered: null,
    wordsWorked: null,
    errorsPattern,
    summary,
    nextSessionHint,
  });
  console.log(`[Tutor-ED] Session summary written (${durationMinutes}min)`);
}

// ============================================================================

// 2026-07-12: mode is now a per-session choice made at connect time (see
// dashboard/server.ts's /api/token — the demo site offers "local" and
// "cloud" as two distinct connect options), carried through LiveKit's
// dispatch metadata rather than a single deployment-wide env var. A worker
// process is prewarmed once and then serves whichever mode each dispatch
// asks for, so the actual mode can only be resolved per-job, inside
// `entry`, once `ctx.job.metadata` is available — never in `prewarm`.
// Falls back to SERVICE_MODE (.env.local) for dispatches that don't carry
// mode metadata at all (manual CLI/dev runs, `pnpm dev:tutor-ed`).
// 2026-07-16: dashboard's "Local" button was temporarily pointed at 'audex'
// (Audex-30B-A3B cascaded s2s, ~/audex-quant/WIRING.md) for a live A/B
// comparison against 'local-gemma-audio'. Reverted 2026-07-21 — a live
// session produced 0-token LLM responses and empty STT transcripts despite
// Audex's /api/status reporting healthy (see project-linglang-audex-ab
// memory: known crash-prone shared vLLM engine, TTS 2.7-3.2x slower than
// real-time).
// 2026-07-21, same day: tried swapping again to 'local-qwen'
// (Qwen3.5-9B-FP8-dynamic) for more KV cache headroom — reverted same day,
// the FP8-dynamic quant produced degenerate garbage output on this Ampere
// (sm_86) GPU even at temperature 0 (see gemma4-qat-vllm's 2026-07-21
// comment: likely needs native FP8 tensor cores this card doesn't have).
// The local-qwen ServiceMode and its supporting code (GemmaAudioLLM's
// audioCapable option, ConversationHistory's audioCapable flag) are left
// in place for a retry with a weight-only quant (AWQ/W4A16) that wouldn't
// hit the same FP8-on-Ampere problem — only this mapping was reverted.
// There will only ever be one "local" option in the UI, so this is a
// straight swap, not an added mode.
function resolveServiceMode(
  ctx: JobContext,
): 'local' | 'cloud' | 'local-gemma-audio' | 'local-qwen' | 'gemini' | 'qwen-realtime' | 'audex' {
  try {
    const raw = ctx.job.metadata;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.mode === 'local') return 'local-gemma-audio';
      if (parsed?.mode === 'cloud') return 'gemini';
      if (parsed?.mode === 'qwen-realtime') return 'qwen-realtime';
    }
  } catch {
    // Malformed metadata — fall through to the env default below.
  }
  return (
    (process.env.SERVICE_MODE as
      | 'local'
      | 'cloud'
      | 'local-gemma-audio'
      | 'local-qwen'
      | 'gemini'
      | 'qwen-realtime'
      | 'audex') || 'local'
  );
}

// 2026-07-17: /api/token resolves the caller's Google API plan (BYO key vs
// shared-key budget, see lib/google-budget.ts) at dispatch time and hands
// the result down via job metadata — the agent worker has no direct HTTP
// session to ask the dashboard, so this is the only channel. `googleApiKey`
// is only present when the user has their own key; `billGoogleUsage` marks
// a gemini-mode session as needing to record its estimated cost against
// the shared key on disconnect (see the gemini usage-accrual block below).
function resolveGoogleBilling(ctx: JobContext): {
  googleApiKey?: string;
  billGoogleUsage: boolean;
} {
  try {
    const raw = ctx.job.metadata;
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        googleApiKey: parsed?.googleApiKey || undefined,
        billGoogleUsage: !!parsed?.billGoogleUsage,
      };
    }
  } catch {
    // Malformed metadata — no per-user key/billing info available.
  }
  // No metadata means this wasn't dispatched via the dashboard's
  // /api/token endpoint — the only other thing that lands here is the
  // anonymous demo worker (DEMO_SESSION_TIME_LIMIT_MS set), which LiveKit
  // auto-dispatches with no metadata at all, while still forcing gemini
  // mode against the shared production key. Without this, demo sessions'
  // Gemini usage was silently never recorded anywhere (see
  // resolveDemoBilling below for why it's billed against a global bucket
  // instead of this per-user one).
  return { billGoogleUsage: !!process.env.DEMO_SESSION_TIME_LIMIT_MS };
}

// 2026-09-02: BYO providers ride the same dispatch-metadata channel as
// googleApiKey (see /api/token in dashboard/server.ts). Already decrypted
// server-side by resolveProviders(); here we just lift them out of JSON.
// Type is structural (not imported) to keep the worker's import graph light.
function resolveProvidersFromMeta(
  ctx: JobContext,
): import('./lib/provider-config.js').ResolvedProviders | undefined {
  try {
    const raw = ctx.job.metadata;
    if (!raw) return undefined;
    const parsed = JSON.parse(raw);
    return parsed?.providers || undefined;
  } catch {
    return undefined;
  }
}

export default defineAgent({
  prewarm: async (proc: JobProcess) => {
    // Ensure local STT/TTS/LLM are running before we need them. Mode is
    // per-job (see resolveServiceMode) and unknown at this point, so this
    // always checks both local-service groups — see ensureLocalServices's
    // own comment.
    await ensureLocalServices();

    // VAD is cheap to prewarm and harmless even for a session that ends up
    // in gemini mode (RealtimeModel just won't use it) — unconditional
    // beats guessing the wrong mode here and needing a slow first-use load.
    console.log('[Tutor-ED] Prewarming VAD...');
    proc.userData.vad = await silero.VAD.load();
    console.log('[Tutor-ED] VAD prewarmed');
  },

  entry: async (ctx: JobContext) => {
    console.log('[Tutor-ED] Connecting to room...');
    await ctx.connect();
    console.log('[Tutor-ED] Connected to room');

    // `let`, because a realtime-only target language upgrades it below —
    // see the demo → account handover note further down.
    let resolvedMode = resolveServiceMode(ctx);
    // 2026-07-17: job metadata can carry a user's real Google API key (see
    // resolveGoogleBilling below) — never log it verbatim. Redact before
    // printing rather than dropping the log line, since the rest of the
    // metadata (mode, userId) is still useful for debugging dispatch issues.
    let redactedMetadata = ctx.job.metadata || '(none)';
    try {
      if (ctx.job.metadata) {
        const parsed = JSON.parse(ctx.job.metadata);
        if (parsed.googleApiKey) parsed.googleApiKey = '[redacted]';
        redactedMetadata = JSON.stringify(parsed);
      }
    } catch {
      // Malformed metadata — fall through and log the raw (non-JSON,
      // therefore not a valid carrier for a key) string as-is.
    }
    // 2026-09-02: BYO providers must be known BEFORE resolvedMode is frozen
    // into isGemini below — a user who BYO'd cascaded components but never
    // opted into realtime runs the cascaded stack even though 'cloud'
    // dispatch maps to gemini. (ServiceFactory mirrors this guard for
    // non-dashboard callers; here it must happen first because isGemini
    // gates STT/TTS construction ~500 lines later.)
    const byoProviders = resolveProvidersFromMeta(ctx);
    const { googleApiKey, billGoogleUsage } = resolveGoogleBilling(ctx);
    if (byoProviders) {
      const hasGoogleKey = !!(
        googleApiKey ||
        process.env.GOOGLE_API_KEY ||
        process.env.GEMINI_API_KEY
      );
      if (byoProviders.realtimeEnabled && hasGoogleKey && resolvedMode !== 'gemini') {
        console.log('[Tutor-ED] BYO realtime.enabled -> upgrading session mode to gemini');
        resolvedMode = 'gemini';
      } else if (
        resolvedMode === 'gemini' &&
        (byoProviders.stt || byoProviders.llm || byoProviders.tts) &&
        !byoProviders.realtimeEnabled
      ) {
        console.log(
          '[Tutor-ED] BYO providers present, no realtime opt-in -> staying cascaded (cloud)',
        );
        resolvedMode = 'cloud';
      }
    }
    console.log(
      `[Tutor-ED] Resolved service mode: ${resolvedMode} (job metadata: ${redactedMetadata})`,
    );

    // New explicit calls cannot leave an idle agent/provider alive forever if
    // the browser vanishes before its End request arrives. Temporary network
    // recovery retains the same worker for a bounded grace period.
    let callPresence: CallPresence | undefined;
    try {
      const metadataUserId = JSON.parse(ctx.job.metadata || '{}').userId;
      if (typeof metadataUserId === 'string' && callLanguagesFromMetadata(ctx.job.metadata, metadataUserId)) {
        callPresence = new CallPresence(metadataUserId, () => ctx.shutdown('call participant absent'));
        ctx.room.on('participantConnected', (p) => callPresence?.joined(p.identity));
        ctx.room.on('participantDisconnected', (p) => callPresence?.left(p.identity));
        ctx.room.once('disconnected', () => callPresence?.close());
        ctx.addShutdownCallback(async () => { callPresence?.close(); });
      }
    } catch { /* Legacy/manual dispatch has no explicit-call metadata. */ }
    const participant = await ctx.waitForParticipant();
    callPresence?.joined(participant.identity);
    const userId = participant.identity || 'test-user';
    const sessionFeatures = sessionFeaturesFromMetadata(ctx.job.metadata, userId);
    setSrsInsightsSessionEnabled(sessionFeatures.srsFeedback);
    console.log(`[Tutor-ED] Starting session for user: ${userId}`);
    setSessionId(`room-${ctx.room.name}-${userId}`);

    // Same signal the wrap-up/hard-stop timers below key off: this worker
    // is running the anonymous landing-page demo, not a real account.
    const isDemoSession = !!process.env.DEMO_SESSION_TIME_LIMIT_MS;

    // Demo sessions bypass the dashboard's /api/token endpoint entirely
    // (marketing site mints its own LiveKit token), so the per-user
    // budget/Turnstile/rate-limit checks that guard real dispatches never
    // run for them — Turnstile + per-IP/global rate limits live in the
    // marketing site's Netlify function as the first line of defense, but
    // per the ROADMAP's own "not done" item, there was no provider-side
    // spend cap as a backstop. Each demo visitor is also a disposable
    // one-off users row, so the per-user shared-key budget
    // (lib/google-budget.ts) doesn't actually cap anything in aggregate —
    // this checks a single global bucket instead (lib/demo-budget.ts).
    if (isDemoSession) {
      const { getDemoBudgetStatus } = await import('./lib/demo-budget.js');
      const demoBudget = await getDemoBudgetStatus();
      if (demoBudget.overBudget) {
        console.warn(
          `[Tutor-ED] Global demo budget exhausted (${demoBudget.spentMicros}/${demoBudget.limitMicros} micros) — declining session`,
        );
        await ctx.room.disconnect();
        return;
      }
    }

    // A demo visitor arrives having chosen nothing — the landing page's
    // only control is "Start talking". The tutor asks what they want to
    // learn as its opening line and commits the answer with the
    // set_target_language tool, so until that fires the session's language
    // is a placeholder, not a real choice.
    let languageUndecided = isDemoSession;
    let demoIntentCaptured = false;

    // === USER SETUP ===
    let user = await db.query.users.findFirst({
      where: eq(users.id, userId),
    });

    if (!user) {
      console.log(`[Tutor-ED] Creating new user: ${userId}`);
      await db.insert(users).values({
        id: userId,
        targetLanguage: process.env.DEFAULT_TARGET_LANGUAGE || null,
        nativeLanguage: process.env.DEFAULT_NATIVE_LANGUAGE || 'en',
        proficiencyLevel: 'beginner',
      });
      user = await db.query.users.findFirst({
        where: eq(users.id, userId),
      });
    }

    if (!user) throw new Error(`Failed to create user ${userId}`);
    // What the account held when this session read it. A mid-session switch
    // only overwrites this exact value, so a dashboard edit made meanwhile
    // is never clobbered (compare-and-set in persistTargetLanguageIfUnchanged).
    let accountTargetLanguage: string | null = user.targetLanguage ?? null;
    // New dashboard calls pin the confirmed language pair before any prompt,
    // cache, voice or processor is initialized. Reconnect never rereads a
    // subsequently edited account preference into an existing conversation.
    const callLanguages = callLanguagesFromMetadata(ctx.job.metadata, userId);
    const timeline = new CallTimeline(callLanguages?.callId, line => console.log(line));
    ctx.room.on('participantDisconnected', p => {
      if (p.identity === userId) timeline.mark('participant.left', 0);
    });
    ctx.room.on('participantConnected', p => {
      if (p.identity === userId) timeline.mark('participant.returned', 0);
    });
    ctx.room.on('reconnecting', () => timeline.mark('room.reconnecting', 0));
    ctx.room.on('reconnected', () => timeline.mark('room.reconnected', 0));
    if (callLanguages) {
      user = { ...user, targetLanguage: callLanguages.targetLanguage, nativeLanguage: callLanguages.nativeLanguage };
    } else if (/-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-(?:cloud|local)$/.test(ctx.room.name ?? '')) {
      throw new Error('Missing or invalid call language snapshot');
    }

    // === LANGUAGE CONFIG ===
    // Mutable: the processor can detect a language change request and
    // update this mid-session, then refresh instructions.
    // targetLanguage is nullable now: a real account must choose one before a
    // session can teach anything, so bail rather than silently picking one for
    // them (that fallback is exactly how everyone ended up in Russian).
    if (!user.targetLanguage && !isDemoSession) {
      console.warn(
        `[Tutor-ED] No target language selected for ${userId} — ending session; the app must onboard them first.`,
      );
      await ctx.room.disconnect();
      return;
    }
    // target === native leaves nothing to teach: the tutor degrades into a
    // generic assistant (2026-11-12, en/en account asked "which model are
    // you"). /api/token already refuses such pairs with an explicit message;
    // this covers legacy/manual dispatch. Demo rows keep a placeholder native
    // ('en'), so a demo visitor choosing English is not this case.
    if (!isDemoSession && isSameLanguagePair(user.targetLanguage, user.nativeLanguage)) {
      console.warn(
        `[Tutor-ED] Target language equals native language (${user.targetLanguage}) for ${userId} — ending session; the learner must pick a different language to learn.`,
      );
      await ctx.room.disconnect();
      return;
    }
    // A demo visitor deliberately arrives having chosen nothing (see
    // languageUndecided above): the placeholder only holds until
    // set_target_language commits their answer on the first turn. Typed
    // `string` rather than inferred, because applyTargetLanguage reassigns
    // this from inside a closure — inference would keep it `string | null`
    // and every downstream call site would have to re-narrow it.
    let targetLang: string = user.targetLanguage ?? SESSION_FALLBACK_LANGUAGE;

    // Demo → account handover. The demo runs in gemini and will teach any
    // language the realtime model knows; the app then defaults to `local`,
    // which only has voices for the seven curated ones. Someone who signed
    // up off the back of a Greek demo would therefore be dropped to English
    // on their first real session — the language they came for, silently
    // discarded to keep a speech stack happy.
    //
    // Upgrade the mode instead. Which STT/TTS runs is an implementation
    // detail; the language is the reason they're here. Only reached when
    // the code is one we actually know (isRealtimeOnlyLanguage), so a typo
    // or a junk code still falls through to the fallback below rather than
    // silently forcing a paid cloud session.
    if (isRealtimeOnlyLanguage(targetLang) && !REALTIME_MODE_NAMES.has(resolvedMode)) {
      console.log(
        `[Tutor-ED] "${targetLang}" has no local voice — running this session in gemini ` +
          `instead of ${resolvedMode}, rather than dropping the learner to English.`,
      );
      resolvedMode = 'gemini';
    }

    // Never getLanguageConfig() here: it throws for anything outside the
    // curated table, and throwing in the entry function drops the job before
    // the participant is ever spoken to. See resolveSessionLanguage().
    const resolvedLang = resolveSessionLanguage(targetLang, resolvedMode);
    // Session-pinned teaching locale. Keep targetLang='pt' for all evidence/SRS data.
    const languagePreferences = languagePreferencesFromMetadata(ctx.job.metadata, userId);
    const portugueseVariety = languagePreferences?.portugueseVariety ?? (isDemoSession ? 'pt-PT' : await portugueseVarietyStore.get(userId));
    let langConfig = withPortugueseVariety(resolvedLang.config, portugueseVariety);
    if (resolvedLang.fellBackFrom) {
      console.error(
        `[Tutor-ED] Cannot run "${resolvedLang.fellBackFrom}" in ${resolvedMode} mode — ` +
          `starting in ${langConfig.name} instead. The learner should be told and asked to pick again.`,
      );
      targetLang = langConfig.code;
    }
    // Both derived only now: the language reconciliation above can still
    // change resolvedMode, and buildDynamicInstructions() closes over
    // isGemini and is first *called* while constructing the Agent — far
    // below, but well before the ServiceFactory that used to define it.
    // As a const down there it was a temporal dead zone that threw
    // "Cannot access 'isGemini' before initialization" out of the entry
    // function on every session.
    const isGemini = resolvedMode === 'gemini';
    const isQwenRealtime = resolvedMode === 'qwen-realtime';
    const isNativeRealtime = isGemini || isQwenRealtime;
    const geminiSessionStartedAt = isGemini ? Date.now() : null;

    console.log(`[Tutor-ED] Language: ${langConfig.name}`);
    emitEvent('session.start', { userId, language: langConfig.name, mode: resolvedMode });

    // === INITIAL CONTEXT ===
    let initialContext = '';
    try {
      initialContext = await ContextManager.getInitialContext(userId);
      // Goal selection + teaching plan is handled by the Supervisor tool (on-demand + timer),
      // not baked into initialContext here.
    } catch (error) {
      console.error('[Tutor-ED] Failed to load context:', error);
      initialContext = `Learning: ${langConfig.name}\nProficiency: ${user.proficiencyLevel}`;
    }

    let usersNativeLanguage = nativeLanguageName(user.nativeLanguage || 'en');

    // 2026-06-25: per-language level inference. Reads all DB signals
    // (vocab state distribution, grammar coverage, sessions, lapse rate)
    // and produces a CEFR level. Manual override (dashboard) and onboarding
    // results are respected. Replaces user.proficiencyLevel (global).
    const { inferLevel } = await import('./lib/level-inference.js');
    const levelEstimate = await inferLevel(userId, targetLang);
    // let, not const: re-inferred once onboarding completes (see
    // submit_onboarding_verdict below) — without this, a session that
    // starts in onboarding would keep using the pre-onboarding cold-start
    // value for reply-length/mix-share prompt lines for its entire
    // duration, since buildDynamicInstructions closes over this variable
    // rather than re-reading it. Pre-existing staleness (the old
    // onboarding-anchor write had the same gap); fixed now because the new
    // probe-evidence flow (spec §6.5) is worthless if it doesn't take
    // effect until the NEXT session.
    console.log(
      `[Tutor-ED] Inferred level: ${levelEstimate.level} (${levelEstimate.source}, score=${levelEstimate.score.toFixed(1)}, conf=${levelEstimate.confidence.toFixed(2)})`,
    );

    // === ONBOARDING STATE ===
    // Check if this user has completed onboarding for this language.
    // If not, the agent runs the onboarding conversation first, then
    // switches to normal tutoring once the verdict JSON is emitted.
    let onboardingState = await getOnboardingState(userId, targetLang);
    let teachingContext = resolveTeachingContext({ languageCode: targetLang, estimate: levelEstimate, onboarding: onboardingState });
    let userLevel = teachingContext.level;
    let inOnboarding = !onboardingState?.isComplete;
    // Fetched once per session (not per buildDynamicInstructions call —
    // that runs on every refresh during the 5-8 turn intake) — real words
    // from frequency_rank data to ground the staircase, spec §9. Only
    // fetch when actually needed.
    let onboardingLadder = inOnboarding ? await getOnboardingLadder(targetLang) : [];
    if (inOnboarding) {
      console.log(
        `[Tutor-ED] Onboarding incomplete for ${userId}/${targetLang} — running intake flow (ladder: ${onboardingLadder.map((w) => w.lemma).join(', ') || 'none — falling back to unanchored'})`,
      );
      // While the demo's language is still undecided, targetLang is only a
      // placeholder — writing the intake row now files it under a language
      // the visitor never asked for (every demo pt session had its intake
      // stored under 'ru'). applyTargetLanguage() creates it for real once
      // they say what they want.
      if (!languageUndecided) await saveOnboardingData(userId, targetLang, {});
    } else {
      console.log(`[Tutor-ED] Onboarding complete for ${userId}/${targetLang}`);
    }

    // The persona/style profile is read fresh through readLearnerView on
    // every prompt build (§1/§4 of the redesign) — no session-local persona
    // or style cache. writePersona() call sites invalidate the cached view
    // so a patch takes effect on the very next build, not after a TTL.
    const {
      buildPersonaBlock,
      buildPersonaBlockSync,
      readPersona,
          readExplicitPreferences,
          readPersonaLayers,
          forgetInferredPersona,
      writePersona,
      parsePersonaRequest,
    } = await import('./lib/persona.js');

    // === DYNAMIC INSTRUCTIONS (Supervisor-driven teaching plan) ===
    let supervisorNudge = '';
    // Session-local open learner request; survives nudge replacement (lib/open-request.ts).
    const openRequests = new OpenRequestLedger();
    // The Agent's initial prompt is built before AgentSession exists. Bind
    // the live identity afterward; keep reading replacements, not a snapshot.
    let getPromptSessionScope = (): unknown => null;
    let nudgeIssuedAtTurn: number | null = null;
    // Realtime sessions deliver the volatile tail as injected context
    // rather than a system-prompt rewrite; these hold the last context
    // built and the last note actually sent, so identical guidance isn't
    // re-injected turn after turn.
    let lastPromptContext: PromptContext | null = null;
    let lastCoachNote: string | null = null;
    type QwenInstructionSnapshot = Readonly<{
      instructions: string;
      selection: SrsSelection | null;
      scope: unknown;
      version: number;
    }>;
    let acceptedQwenInstructions: QwenInstructionSnapshot | null = null;
    // Full Qwen prompts can change even when both coach/history notes dedup.
    // Track successful enqueueing separately from those content markers.
    let enqueuedQwenInstructionVersion = 0;
    let qwenInstructionSendsInFlight = 0;
    // A realtime coach packet is context, not a learner turn. Never append it
    // while Gemini is thinking/speaking: doing so races the Live API's active
    // turn and makes a harmless context update look like a new user event.
    let pendingCoachNote: {
      note: string;
      scope: unknown;
      qwenInstructions?: QwenInstructionSnapshot | null;
    } | null = null;
    let ordinaryCoachNoteSending = false;
    let instructionRefreshVersion = 0;
    const courseResearchRefresh = new CourseResearchContextRefresh(targetLang);
    let activeSrsSelection: SrsSelection | null = null;
    let startupSrsSelection: SrsSelection | null = null;
    let srsSessionStarted = false;
    const srsNoteSelections = new Map<string, SrsSelection>();
    const observeSrsSelection = (selection: SrsSelection | null, delivered: boolean) => {
      if (!srsInsightsEnabled() || !selection) return;
      try {
        const snapshot = { ...selection, delivered };
        if (delivered) activeSrsSelection = snapshot;
        emitEvent('srs.selection', { ...snapshot });
      } catch { console.warn('[SRS insights] Selection observation unavailable'); }
    };
    const coachContext = new CoachContext();
    const coachToolEnabled = isGemini && !isDemoSession && process.env.LINGLANG_COACH_TOOL === '1';
    const coachTools = coachToolEnabled
      ? [
          createCoachContextTool(coachContext, (snapshot) => {
            observeSrsSelection(srsNoteSelections.get(snapshot.guidance) ?? null, true);
            trace(
              'coach.tool.read',
              JSON.stringify({ version: snapshot.version, ageMs: snapshot.ageMs }),
            );
          }),
        ]
      : [];
    let runningSummary = '';
    let lastPlanAt = 0;
    const sessionStartedAt = new Date();
    const evidenceSessionId = `${getSessionId()}:${crypto.randomUUID()}`;
    // Immutable for this voice session. Preferences can refresh, model versions cannot.
    const modelIdentity = profileIdentity(
      resolveConversationRoute(resolvedMode, byoProviders, googleApiKey),
      targetLang,
    );
    const modelProfile = isDemoSession
      ? { revision: 0, guidance: null }
      : await readProfile(userId, modelIdentity.key);
    const turnShadow = isDemoSession ? undefined : startTurnShadow({
      userId, sessionId: evidenceSessionId, language: targetLang,
    });
    const archive = createConversationArchive(turnShadow);
    const archiveWrites = new Set<Promise<unknown>>();
    const archiveTurn = (
      event: Omit<ConversationEvent, 'userId' | 'sessionId' | 'language' | 'occurredAt'>,
    ) => {
      // Anonymous demos keep their existing non-retention promise.
      if (isDemoSession) return Promise.resolve();
      const write = archive
        .record({
          ...event,
          reviewLane: process.env.LINGLANG_REVIEW_LANE === 'beta-learning-v1' ? 'beta-learning-v1' : undefined,
          modelProfile: `${modelIdentity.key}:${modelProfile.revision}`,
          userId,
          sessionId: evidenceSessionId,
          language: targetLang,
          occurredAt: new Date().toISOString(),
        })
        .catch(() => {
          console.error('[Archive] Durable capture failed');
          emitEvent('session.error', {
            component: 'conversation-archive',
            archiveSessionId: evidenceSessionId,
          });
        });
      archiveWrites.add(write);
      void write.finally(() => archiveWrites.delete(write));
      return write;
    };
    const drainArchive = () =>
      archive
        .drain()
        .then((result) => {
          if (result.pending)
            console.warn(`[Archive] ${result.pending} events awaiting database delivery`);
        })
        .catch(() => console.error('[Archive] Outbox replay failed; retained on disk'));
    void drainArchive();
    const archiveTimer = setInterval(() => {
      void drainArchive();
    }, 5000);
    archiveTimer.unref();
    ctx.addShutdownCallback(async () => {
      clearInterval(archiveTimer);
      await Promise.allSettled([...archiveWrites]);
      turnShadow?.close();
      await Promise.race([drainArchive(), new Promise((resolve) => setTimeout(resolve, 3000))]);
    });

    // Cumulative session data for summary on disconnect
    // What the memory writer recorded this session, for the recap card.
    const sessionRecap = new SessionRecap();
    let lastTaughtSentence: { text: string; meaning: string } | null = null;
    const sessionStats = {
      totalSrsUpdates: 0,
      allErrors: [] as Array<{ lemma: string; rule?: string }>,
    };
    // Content-free capture counters (2026-11-12). Demo sessions retain no
    // conversation_events by design, so without these an empty demo summary
    // could not say whether the visitor stayed silent or audio was dropped.
    const captureStats: SessionCaptureStats = {
      learnerSpeechStarts: 0,
      learnerTranscripts: 0,
      transcriptRetention: !isDemoSession,
    };

    // 2026-07-16: self-watchdog against a real, repeatedly-observed hang
    // class — the job process gets stuck mid-turn (state stays 'thinking'
    // or 'speaking' forever) and pegs a CPU core indefinitely. Confirmed
    // live across BOTH local (OmniVoice) and cloud (Gemini Realtime) modes,
    // so it's not a backend-specific bug — `top -H` on stuck PIDs showed
    // the hot threads were native @livekit/rtc-node (Rust/WebRTC) worker
    // threads, not our own JS, so this isn't fixable by patching our own
    // pipeline code. Worse: the framework's OWN ping/pong health-check
    // (supervised_proc.ts) is supposed to catch an unresponsive job and
    // kill it, but in 2 of 4 real incidents today it never fired at all —
    // the hang can apparently happen in a window where that monitoring
    // isn't active. This is a defensive backstop: if the agent state
    // enters 'thinking'/'speaking' and doesn't return to 'listening'/'idle'
    // within AGENT_STUCK_TIMEOUT_MS, self-terminate so a fresh job process
    // takes over on the next connect, instead of silently burning a CPU
    // core for hours (observed: up to 22h before manual intervention).
    let agentBusySince: number | null = null;
    const AGENT_STUCK_TIMEOUT_MS = Number(process.env.AGENT_STUCK_TIMEOUT_MS || 40_000);
    const stuckWatchdog = setInterval(() => {
      if (agentBusySince !== null && Date.now() - agentBusySince > AGENT_STUCK_TIMEOUT_MS) {
        console.error(
          `[Tutor-ED] CRITICAL: agent state stuck for >${AGENT_STUCK_TIMEOUT_MS}ms — ` +
            `self-terminating job process to force recovery (see 2026-07-16 note above)`,
        );
        try {
          trace('watchdog.stuck_exit', `busyMs=${Date.now() - agentBusySince}`);
        } catch {
          /* best effort */
        }
        process.exit(1);
      }
    }, 10_000);

    // Initialized before cache warmup / the initial background planner.
    let voiceSessionClosed = false;

    // BEGIN PLANNER OWNERSHIP
    // IDs distinguish identical signals accepted at different times.
    let plannerInFlight: Promise<void> | null = null;
    let plannerQueuedReason: string | null = null;
    let plannerRequestVersion = 0;
    let plannerDecisionSequence = 0;
    let plannerAwaitingSettlement: Promise<unknown> | null = null;
    let plannerAbort: AbortController | null = null;
    let plannerFailure: { owner: unknown; key: string; attempts: number; nextAt: number; signalHighWater: number } | null = null;
    // The existing planner cache owns a revision, not just a wall-clock TTL.
    // Accepted evidence invalidates reads already in flight as well as later reads.
    let plannerContextRevision = 0;
    let plannerCacheRevision = -1;
    let plannerCacheRequest = 0;
    let plannerCacheOwner: unknown = null;
    let plannerCacheLanguage = '';
    // A validated decision resumes its remaining effects/publication before
    // new signals start another decision. Checkpoints are session-local only.
    let plannerPendingPublication: {
      owner: unknown;
      ownerId: string;
      language: string;
      signalKey: string;
      publish: (
        assertCurrent: () => void,
        owned: <T>(operation: () => Promise<T>) => Promise<T>,
        isCurrent: () => boolean,
      ) => Promise<void>;
    } | null = null;
    let plannerSignalSequence = 0;
    let plannerFlightSignalHighWater = 0;
    const pendingSignals: Array<{ id: number; value: string; ownerId: string; language: string }> = [];
    const queuePlannerSignal = (value: string, sourceScope = session.userData) => {
      if (voiceSessionClosed || sourceScope !== session.userData) {
        trace('planner.signal.disposition', JSON.stringify({ value, ownerId: sourceScope.userId, language: sourceScope.targetLanguage, disposition: voiceSessionClosed ? 'session_closed' : 'stale_scope' }));
        return false;
      }
      const signal = { id: ++plannerSignalSequence, value, ownerId: sourceScope.userId, language: sourceScope.targetLanguage };
      pendingSignals.push(signal);
      plannerContextRevision++;
      trace('planner.signal.accepted', JSON.stringify(signal));
      return true;
    };
    const retirePlannerScope = (disposition: string) => {
      plannerRequestVersion++;
      plannerContextRevision++;
      plannerAbort?.abort();
      plannerQueuedReason = null;
      plannerFailure = null;
      plannerPendingPublication = null;
      for (const signal of pendingSignals) {
        trace('planner.signal.disposition', JSON.stringify({ ...signal, disposition }));
      }
      pendingSignals.length = 0;
    };
    // END PLANNER OWNERSHIP

    // Minimal runtime introspection for the dashboard.
    let lastProcessorRun: any = null;
    let lastPlannerRun: any = null;
    const subagentChats: any[] = [];
    const sessionTrace: Array<{ at: number; event: string; detail?: string }> = [];

    const trace = (event: string, detail?: string, observerDetail?: string) => {
      timeline.coach(event);
      const entry = { at: Date.now(), event, detail };
      sessionTrace.push(entry);
      if (sessionTrace.length > 200) sessionTrace.shift();
      writeRuntimeStateSoon();
      // emitEvent handles both console.log and JSONL write
      emitEvent(event as any, { detail: detail || '' }, observerDetail);
    };

    // Decision model (LINGLANG_DECISION_SHADOW=1) and bridge mode
    // (LINGLANG_BRIDGE=1). Both read the emitted event stream, so they sit
    // outside the transcription and reply code and never block a reply.
    //
    // Decision model: after each tutor reply it is asked a fixed set of
    // questions about the last few lines and the answers are traced. On its
    // own it is a shadow: nothing reaches the tutor, planner, grader or DB.
    // In bridge mode a flag that stays up wakes the planner, and only the
    // planner: the flag never goes to the tutor.
    //
    // Bridge mode also re-sends the planner's summary when the tutor's
    // window has just slid (its reported input drops), and has the planner
    // rewrite the summary every few minutes while the call is moving.
    const decisionConfig = decisionShadowConfig(process.env);
    const bridgeMode = bridgeEnabled();
    if (decisionConfig || bridgeMode) {
      const decisionWindow = new DecisionWindow();
      const decisionWakes = new WakeTracker(decisionConfig?.threshold);
      let decisionChain: Promise<void> = Promise.resolve();
      let lastInputTokens: number | null = null;
      // What the planner reads in bridge mode: more of the call, with both
      // recognisers' hearing of the learner.
      const plannerWindow = new DecisionWindow(40);
      // Counted, model-free signals about the learner's replies: length and
      // share of target-language words, per recogniser, between tutor replies.
      const learnerSignals = new LearnerSignals();
      const heardSinceTutor: Record<'learner_a' | 'learner_b', string[]> = { learner_a: [], learner_b: [] };
      // Seconds from the end of the tutor's reply to the learner starting to speak, when the provider reports it.
      let latencySinceTutor: number | null = null;
      const measureLearnerTurn = async (hearings: string[]): Promise<LearnerTurnMeasure | null> => {
        const measures = await Promise.all(
          hearings.map(async (text) => {
            const coverage = await measureReplyCoverage(userId, targetLang, text).catch(() => null);
            const counted = coverage ? coverage.targetTokens + coverage.nativeTokens : 0;
            return {
              words: counted || text.trim().split(/\s+/).filter(Boolean).length,
              targetWords: coverage?.targetTokens ?? 0,
              nativeWords: coverage?.nativeTokens ?? 0,
            };
          }),
        );
        return pickHearing(measures);
      };
      setCallSummary('');
      setBridgeTranscript('');
      setLearnerFacts(null);
      onAgentEvent((type, data) => {
        // The planner's accepted reply is emitted just before it refreshes
        // the coach packet, so the summary is in place when the note is built.
        if (bridgeMode && type === 'planner.raw' && typeof data.response === 'string') {
          const parsed = parsePlannerFinal(data.response);
          if (parsed.ok) setCallSummary(parsed.summary);
          return;
        }
        if (bridgeMode && type === 'session.metrics_collected' && typeof data.detail === 'string') {
          const match = /"inputTokens":(\d+)/.exec(data.detail);
          if (!match) return;
          const inputTokens = Number(match[1]);
          if (detectWindowSlide(lastInputTokens, inputTokens)) {
            trace('bridge.window.slid', `${lastInputTokens}->${inputTokens}; re-sending the summary`);
            lastCoachNote = null;
            void refreshInstructions().catch(() => undefined);
          }
          lastInputTokens = inputTokens;
          return;
        }
        const line = decisionLineFromEvent(type, data);
        if (!line) return;
        if (bridgeMode) {
          plannerWindow.push(line);
          setBridgeTranscript(formatPlannerTranscript(plannerWindow.lines()));
        }
        if (decisionConfig) decisionWindow.push(line);
        if (line.role !== 'tutor') {
          heardSinceTutor[line.role].push(line.text);
          if (latencySinceTutor === null && typeof data.latencySec === 'number') latencySinceTutor = data.latencySec;
          return;
        }
        // A tutor reply closes the learner's turn.
        const hearings = bridgeMode
          ? [heardSinceTutor.learner_a.join(' '), heardSinceTutor.learner_b.join(' ')].filter(Boolean)
          : [];
        heardSinceTutor.learner_a = [];
        heardSinceTutor.learner_b = [];
        const latencySec = latencySinceTutor;
        latencySinceTutor = null;
        const askable = !!decisionConfig && line.text.trim().split(/\s+/).length >= 2;
        if (hearings.length === 0 && !askable) return;
        const state = askable ? buildDecisionState(decisionWindow.lines(), langConfig.name, usersNativeLanguage) : '';
        const questions = decisionQuestions(langConfig.name, usersNativeLanguage);
        // Chained so turns are observed in the order they were spoken.
        decisionChain = decisionChain
          .then(async () => {
            let countedTargetSpeech: boolean | undefined;
            if (hearings.length > 0) {
              const turn = await measureLearnerTurn(hearings);
              if (turn) {
                countedTargetSpeech = turn.targetWords > 0;
                learnerSignals.add(turn);
                setLearnerFacts(learnerSignals.factLine(langConfig.name));
                trace('learner.signals', JSON.stringify({ ...turn, latencySec, recent: learnerSignals.snapshot() }));
              }
            }
            if (!askable || !decisionConfig) return;
            const result = await askDecisionModel(state, questions, decisionConfig);
            const wakes = result.ok
              ? decisionWakes.observe(result.answers, countedTargetSpeech)
              : countedTargetSpeech === undefined
                ? []
                : decisionWakes.observeCountOnly(countedTargetSpeech);
            trace('decision.shadow', formatShadowDecision(result, wakes, decisionWakes.turnsSinceTargetSpeech));
            if (bridgeMode && wakes.length > 0) {
              for (const wake of wakes) queuePlannerSignal(`decision:${wake}`);
              // Do not wait for the next timer tick; the planner's own
              // cooldown still applies.
              updatePlanNow('decision').catch(() => undefined);
            }
          })
          .catch(() => undefined);
      });
      if (bridgeMode) {
        let turnsAtLastSummary = 0;
        const summaryTimer = setInterval(() => {
          if (voiceSessionClosed) {
            clearInterval(summaryTimer);
            return;
          }
          if (totalUserTurns > turnsAtLastSummary) {
            turnsAtLastSummary = totalUserTurns;
            queuePlannerSignal('summary_refresh');
          }
        }, Number(process.env.LINGLANG_SUMMARY_REFRESH_MS || 180_000));
        summaryTimer.unref?.();
      }
      console.log(`[Bridge] decision=${decisionConfig?.model ?? 'off'} bridge=${bridgeMode ? 'on' : 'off'}`);
    }

    const MAX_SUBAGENT_PREVIEW = 500;
    const addSubagentChat = (role: string, prompt: string, response: string) => {
      subagentChats.push({
        role,
        timestamp: Date.now(),
        prompt: prompt.substring(0, MAX_SUBAGENT_PREVIEW),
        response: response.substring(0, MAX_SUBAGENT_PREVIEW),
      });
      if (subagentChats.length > 20) subagentChats.shift();
    };

    const runtimeStatePath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      'runtime_state.json',
    );
    let runtimeStateWritePending: NodeJS.Timeout | null = null;
    const writeRuntimeStateSoon = () => {
      if (runtimeStateWritePending) return;
      runtimeStateWritePending = setTimeout(() => {
        runtimeStateWritePending = null;
        try {
          const state = {
            userId,
            targetLang,
            lastPlanAt,
            pendingSignals,
            supervisorNudge,
            lastProcessorRun,
            lastPlannerRun,
            subagentChats,
            sessionTrace,
            updatedAt: new Date(),
          };
          // Write atomically
          const tmp = runtimeStatePath + '.tmp';
          writeFile(tmp, JSON.stringify(state, null, 2), 'utf-8')
            .then(() => rename(tmp, runtimeStatePath))
            .catch(() => {});
        } catch {}
      }, 250);
    };

    // Will be populated by refreshDbContext(); remains null for initial instructions
    let greetingContext: string | null = null;

    // ── Adaptive state — computed each time buildDynamicInstructions runs ──
    // The conversation prompt adapts to session phase, error density, user
    // engagement, and detected style. These are signals the orchestrator
    // owns; the prompt builder is pure.
    const recentUserTurnWords: number[] = []; // word counts, last 3 turns

    // 2026-06-30: moved up from line ~1096. entry() calls
    // buildDynamicInstructions() at line 591, which captures this. A `let`
    // declared after the call site sits in the temporal dead zone when the
    // closure runs. Keep all state captured by buildDynamicInstructions
    // declared above its definition.
    let totalUserTurns = 0;
    // turnSeq of the exchange currently streaming/replying, captured ONCE at
    // the start of that exchange's token stream (see onLlmToken's isStart
    // branch below) and reused by every later `llm.token` delta AND by the
    // `agent.reply` emit for the same exchange. Do NOT read `totalUserTurns`
    // live from either of those emit sites — a new/interrupting user turn
    // can land (and bump totalUserTurns) before this exchange's stream
    // reaches isEnd, and a live read would mis-stamp the tail of an
    // in-flight exchange with the newer turn's id, reproducing the
    // duplicate-bubble bug fixed in Task 4a (see review notes on
    // tutor-event-driven.ts:1611/:1807).
    let currentExchangeTurnSeq = 0;

    const recentErrorCounts: number[] = []; // errors per processor run, last 3
    const MAX_RECENT = 3;

    // Nudge lifecycle (§5): a nudge older than this many turns is dropped
    // from the prompt so a stalled/failed planner cycle can't leave a stale
    // angle pinned indefinitely.
    const NUDGE_TTL_TURNS = 8;
    const setNudge = (text: string) => {
      supervisorNudge = text;
      nudgeIssuedAtTurn = totalUserTurns;
    };

    // Session mode (design doc §10): explicit user intent outranks the
    // planner's inference, same precedent as the curriculum_advance
    // trigger. 'mixed' is today's unchanged behavior. Session-local only —
    // resets each session by design (a review request is "for now," not a
    // standing preference; use persona/extraInstructions for that).
    let sessionMode: SessionMode = 'mixed';
    // The prompt context the session connected with (set once, below).
    let connectedPromptContext: PromptContext | null = null;

    // ── Comprehensible-input controller state (lib/language-mix.ts) ──
    // Measured target-language share of the tutor's own last reply
    // (script-based, null when unmeasurable), plus session-local distress
    // notches: difficulty_adjustment=easier drops the target share a
    // notch, and a notch decays after enough clean processor runs. This
    // is what makes "I'm drowning" persist past one turn instead of the
    // model apologizing in English once and reverting.
    let lastTutorMixShare: number | null = null;
    /** Per-language known-word coverage of tutor speech (lexicalLint.session at close). */
    const coverageTallies = new Map<string, CoverageTally>();
    let mixThrottleNotches = 0;
    let cleanRunsSinceThrottle = 0;
    let sessionTargetOnly = false;
    // Settings the learner asked for "just for now" (update_tutor_settings,
    // lasting=false). Layered over the stored persona on every build; never saved.
    let sessionPersonaOverlay: SettingsPatch = {};
    const THROTTLE_DECAY_RUNS = 8;

    // ── Reply-length watchdog ──
    // The connect-time contract asks for short, digestible turns, but
    // nothing verified the tutor obeyed. Track the tutor's own recent
    // reply word counts; when replies overshoot the target band for
    // several turns in a row, one plain observation line reaches the tutor
    // (prompt fact / coach note). Self-correcting: an in-band reply resets
    // the streak and the line disappears.
    const recentTutorReplyWords: number[] = [];
    const TUTOR_REPLY_WINDOW = 4; // replies considered
    const TUTOR_OVERSHOOT_STREAK = 3; // consecutive overshoots before tightening
    let tutorOvershootStreak = 0;
    function noteTutorReplyLength(text: string): void {
      const words = text.trim().split(/\s+/).filter(Boolean).length;
      recentTutorReplyWords.push(words);
      if (recentTutorReplyWords.length > TUTOR_REPLY_WINDOW) recentTutorReplyWords.shift();
      if (words > replyLengthCap() * 1.5) {
        tutorOvershootStreak++;
      } else {
        tutorOvershootStreak = 0;
      }
    }
    function replyLengthCap(): number {
      // Generous per-level word bands for a spoken turn.
      if (userLevel === 'pre_a1' || userLevel === 'a1') return 18;
      if (userLevel === 'a2' || userLevel === 'b1') return 30;
      return 45;
    }
    // Non-empty when the tutor has blown through the length band
    // TUTOR_OVERSHOOT_STREAK times in a row. Consumed once per prompt build (the
    // streak itself only resets on an in-band reply, so a persistently
    // verbose tutor stays tightened).
    let lengthWatchdogFired = false;
    function consumeLengthWatchdog(): string | null {
      if (tutorOvershootStreak >= TUTOR_OVERSHOOT_STREAK) {
        if (!lengthWatchdogFired) {
          trace(
            'length.watchdog',
            `streak=${tutorOvershootStreak} recent=${recentTutorReplyWords.join(',')}`,
          );
        }
        lengthWatchdogFired = true;
        // An observation, not a command: the tutor sees what happened and
        // adjusts. Rendered as one fact line / coach-note line (base.ts).
        return `Your last ${tutorOvershootStreak} replies ran long (${recentTutorReplyWords.slice(-TUTOR_OVERSHOOT_STREAK).join(', ')} words); keep the next one short enough to say in one breath.`;
      }
      lengthWatchdogFired = false;
      return null;
    }

    // Session phase (§3): signal-driven, not turn-count-driven. wrapup is
    // sticky once set — reached only via an explicit "wants_to_end" signal
    // or the participant leaving, never by turn count alone (a long
    // session used to lock into goodbye mode forever at turn 21).
    let forcedWrapup = false;

    function computeSessionPhase(turnCount: number): 'opening' | 'warmup' | 'flow' | 'wrapup' {
      if (forcedWrapup) return 'wrapup';
      if (turnCount === 0) return 'opening';
      if (turnCount <= 2) return 'warmup';
      return 'flow';
    }

    function computeEngagement(): 'fast' | 'medium' | 'slow' {
      if (recentUserTurnWords.length === 0) return 'medium';
      const avg = recentUserTurnWords.reduce((a, b) => a + b, 0) / recentUserTurnWords.length;
      if (avg < 3) return 'fast'; // terse
      if (avg > 12) return 'slow'; // long, detailed
      return 'medium';
    }

    // Turn-length trend and error trend — shared with the planner's
    // engagement block (§5) so its mandate has real inputs instead of
    // "care about enjoyment equally" with nothing to act on.
    function computeTurnLengthTrend(): 'growing' | 'shrinking' | 'steady' {
      if (recentUserTurnWords.length < MAX_RECENT) return 'steady';
      const first = recentUserTurnWords[0]!;
      const last = recentUserTurnWords[recentUserTurnWords.length - 1]!;
      if (last > first * 1.3) return 'growing';
      if (last < first * 0.7) return 'shrinking';
      return 'steady';
    }

    function computeErrorTrend(): 'rising' | 'falling' | 'steady' {
      if (recentErrorCounts.length < MAX_RECENT) return 'steady';
      const first = recentErrorCounts[0]!;
      const last = recentErrorCounts[recentErrorCounts.length - 1]!;
      if (last > first) return 'rising';
      if (last < first) return 'falling';
      return 'steady';
    }

    const buildDynamicInstructionsBody = async (
      capture?: (selection: SrsSelection | null, context: PromptContext | null) => void,
      isOwnerCurrent: () => boolean = () => true,
    ): Promise<string> => {
      const language = targetLang;
      const isCurrent = () => !voiceSessionClosed && isOwnerCurrent() && language === targetLang;
      if (!isCurrent()) return '';
      // Onboarding mode: use the intake prompt until the verdict tool is called
      if (inOnboarding) {
        const onboardingPersona = await readPersona(userId, language);
        if (!isCurrent()) return '';
        const loadedCourseExposure = isDemoSession || languageUndecided
          ? undefined : await loadCourseExposureContext(userId, language);
        if (!isCurrent()) return '';
        const courseExposure = isDemoSession || languageUndecided
          ? undefined : courseResearchRefresh.preserveOnUnavailable(language, loadedCourseExposure);
        const promptCtx: PromptContext = {
          targetLanguage: langConfig.name,
          nativeLanguage: usersNativeLanguage,
          userLevel,
          teachingContext,
          persona: buildPersonaBlock({ ...onboardingPersona, ...sessionPersonaOverlay }),
          // Onboarding still participates in the planner's private coach lane.
          // Do not acknowledge a plan while dropping its nudge at this branch.
          goalUpdate: nudgeIssuedAtTurn !== null && totalUserTurns - nudgeIssuedAtTurn > NUDGE_TTL_TURNS
            ? undefined : supervisorNudge || undefined,
          openRequest: openRequests.read({ scope: getPromptSessionScope(), language, turn: totalUserTurns }) ?? undefined,
          frontier: { state: 'balance', dueWords: '', newWords: '' },
          courseExposure,
        };
        capture?.(null, promptCtx);
        const instructions = buildOnboardingInstructions({
          targetLanguage: langConfig.name,
          teachingContext,
          nativeName: langConfig.nativeName,
          nativeLanguage: usersNativeLanguage,
          demo: isDemoSession,
          languageUndecided,
          // Hand-written hook, if one is configured — see DEMO_OPENING_LINE.
          openingLine: process.env.DEMO_OPENING_LINE?.trim() || undefined,
          existingData: onboardingState
            ? {
                priorStudy: onboardingState.priorStudy ?? undefined,
                studyDetails: onboardingState.studyDetails ?? undefined,
                goals: onboardingState.goals ?? undefined,
                goalDetails: onboardingState.goalDetails ?? undefined,
                selfRatedLevel: onboardingState.selfRatedLevel ?? undefined,
              }
            : undefined,
          ladderWords: onboardingLadder,
          courseExposure,
          persona: promptCtx.persona,

        });
        // Qwen sends the full instructions, not the separate coach-note text.
        // Carry the same TTL-filtered context using the normal prompt's label.
        const plannerGuidance = promptCtx.goalUpdate?.trim();
        const onboardingRequest = promptCtx.openRequest?.trim();
        return [
          instructions,
          onboardingRequest && `Open learner request: ${onboardingRequest}. Keep helping with it until they finish or move on.`,
          plannerGuidance && `Optional conversation context: ${plannerGuidance}`,
        ].filter(Boolean).join('\n\n');
      }

      const errorContext = formatRecentErrors(lastProcessorRun?.structuredErrors);

      const hintContext = lastProcessorRun?.grammarHints?.join(' ') || 'None';

      const phase = computeSessionPhase(totalUserTurns);
      const adaptive = {
        sessionPhase: phase,
        turnCount: totalUserTurns,
        lengthWatchdog: consumeLengthWatchdog(),
      } as const;

      // The one read path (§1): due/new words, frontier inputs, and the
      // persona row, all live off the DB with a short TTL — no session
      // cache to keep in sync by hand.
      const view = await readLearnerView(userId, language);
      if (!isCurrent()) return '';
      const frontier = buildFrontierInfo(
        view.dueWords,
        view.newWords,
        view.dueBacklog,
        view.recentSuccess,
        sessionMode,
      );
      // Selection = what the tutor is actually offered (see offeredWords).
      const selection = srsInsightsEnabled()
        ? createSrsSelection(targetLang, offeredWords(view, frontier).map((word) => ({
            lexemeId: word.lexemeId ?? null,
            lemma: word.lemma,
            translation: word.translation ?? null,
            reason: word.selectionReason ?? 'word_finding',
            dueAt: word.dueAt?.toISOString() ?? null,
            stability: word.stability ?? null,
          })))
        : null;

      const nudgeAgeTurns = nudgeIssuedAtTurn !== null ? totalUserTurns - nudgeIssuedAtTurn : null;
      const activeNudge =
        nudgeAgeTurns !== null && nudgeAgeTurns > NUDGE_TTL_TURNS ? '' : supervisorNudge;

      const mixTargetShare = computeTargetShare({
        userLevel,
        recentSuccess: view.recentSuccess,
        throttleNotches: mixThrottleNotches,
      });
      const mixLine = buildMixLine({
        teachingLevel: userLevel,
        needsSupport: mixThrottleNotches > 0,
        targetShare: mixTargetShare,
        lastMeasuredShare: lastTutorMixShare,
        targetLanguage: langConfig.name,
        nativeLanguage: usersNativeLanguage,
        targetOnly: sessionTargetOnly,
      });

      const plan = await readPlan(db.$client, userId, language, view.knownWords ?? [],
        !isDemoSession && !activeNudge && totalUserTurns === 0 && mixThrottleNotches === 0 &&
        process.env.LINGLANG_KNOWLEDGE_PLAN === '1');
      if (!isCurrent()) return '';
      const promptCtx = buildLearnerPromptContext({
        ...view,
        courseExposure: courseResearchRefresh.preserveOnUnavailable(targetLang, view.courseExposure),
      }, {
        modelGuidance: modelProfile.guidance ?? undefined,
        targetLanguage: langConfig.name,
        nativeLanguage: usersNativeLanguage,
        userLevel,
        teachingContext,
        persona: buildPersonaBlockSync(
          view.persona.personaOverride,
          sessionPersonaOverlay.tone ?? view.persona.tone,
          view.persona.correctionStyle,
          sessionPersonaOverlay.teachingMode ?? view.persona.teachingMode,
          view.persona.extraInstructions,
          { ...view.persona, ...sessionPersonaOverlay },
        ),

        frontier,
        recentErrors: errorContext,
        grammarHints: hintContext,
        // Re-enabled 2026-07-07 after redesigning the card format. The
        // original multi-field block (Topic:/Phrases:/Vocab:/Grammar:)
        // reproducibly broke real audio attention regardless of wording
        // around it (6/6 failures). Root cause wasn't token budget — a
        // length-matched non-topical filler survived at the same size —
        // it was the block reading as a directive ("the topic is X") vs
        // an optional aside. `card` is now a single short conditional
        // instruction ("If it fits naturally, ... they're studying ...",
        // capped ~60 tokens at ingestion — see ingest.ts) and verified 4/4
        // against real audio through this exact code path with a real
        // model-generated card, not a hand-crafted one. If the card format
        // or wrapper text ever changes, re-verify with real audio first —
        // this model's audio attention is measurably fragile to phrasing.
        goalUpdate: activeNudge || undefined,
        openRequest: openRequests.read({ scope: getPromptSessionScope(), language, turn: totalUserTurns }) ?? undefined,
        previousSessionContext:
          greetingContext ?? (language === startupMemoryLanguage ? startupMemory.context : null),
        mixLine,
        adaptive,
        specialInstructions: langConfig.pedagogy.specialInstructions,
        realtime: isNativeRealtime,
      }, undefined, totalUserTurns === 0 && mixThrottleNotches === 0 ? plan : undefined,
        !isDemoSession && !sessionTargetOnly && language === 'pt' &&
        totalUserTurns === 0 && process.env.LINGLANG_TRANSFER_CURRICULUM === '1' ? {
          reviewedCalls: view.record?.reviewedCalls ?? 0,
          anchors: [...(view.record?.stuckWords ?? []), ...(view.record?.helpedWords ?? []),
            ...view.demandWords.map(w => w.lemma)],
        } : undefined);
      promptCtx.goalUpdate ||= 'Just chat. React to what they say. If quiet, ask a simple question.';
      // Return the snapshot to the caller; only an accepted refresh publishes it.
      const instructions = buildInstructions(promptCtx);
      capture?.(selection ? selectionForPayload(selection, instructions, 'initial_instructions') : null, promptCtx);

      // Demo visitors are evaluating the product while they talk, so the
      // tutor needs to be able to field "what is this / what's it cost"
      // without guessing. Real accounts already know what they signed up
      // for — no reason to spend their context window on it.
      // Account facts (saved progress, Library, transcript history) are untrue
      // for an anonymous demo; swap in the demo's own facts on every provider.
      // The memory rule goes only where remember_preference is reachable:
      // never demo (no tool), never Qwen realtime (tool not forwarded).
      return isDemoSession
        ? `${instructions.replace(PRODUCT_KNOWLEDGE, DEMO_PRODUCT_KNOWLEDGE)}\n\n${PLATFORM_KNOWLEDGE}`
        : isQwenRealtime
          ? instructions
          : `${instructions}\n\n${REMEMBER_PREFERENCE_RULE}\n${SETTINGS_TOOLS_RULE}\n${LEARNER_RECORD_RULE}`;
    };

    // Every pre-connect refresh must retain the tool contract (not just the
    // Agent constructor). Otherwise initial context refresh erases it silently.
    const buildDynamicInstructions = async (
      capture?: (selection: SrsSelection | null, context: PromptContext | null) => void,
      isOwnerCurrent: () => boolean = () => true,
    ): Promise<string> => {
      const instructions = await buildDynamicInstructionsBody(capture, isOwnerCurrent);
      if (!coachToolEnabled) return instructions;
      return `${instructions}

${COACH_TOOL_INSTRUCTIONS}`;
    };

    // === ONBOARDING VERDICT TOOL (§10, revised 2026-07-10 per learner-field
    // spec §6.5) ===
    // No longer commits a level anchor — the model doesn't get to declare a
    // CEFR verdict from vibes on a 5-8 turn chat. Its only job now is to
    // end the intake conversation once background/goals/a language sample
    // have been captured; graded evidence from the staircase elicitation
    // (buildOnboardingInstructions) already accumulated via the normal
    // processor pipeline (provenance='probe') while the conversation ran —
    // level-inference.ts reads it directly on the very next inferLevel()
    // call, no separate commit step needed.
    const submitOnboardingVerdictTool = llm.tool({
      name: 'submit_onboarding_verdict',
      description: `Call this once you have background, goals, and have had them try producing some ${langConfig.name} from the onboarding conversation. Ends the intake and switches the session to normal tutoring. Do not call mid-conversation — only when you are ready to end the intake.`,
      parameters: z.object({
        priorStudy: z.enum(['none', 'self_taught', 'class', 'immersion', 'heritage']),
        studyDetails: z.string().optional().describe('Free text, e.g. "Duolingo 6 months"'),
        goals: z.array(z.enum(['travel', 'work', 'heritage', 'media', 'academic', 'other'])),
        goalDetails: z.string().optional(),
        selfRatedLevel: z
          .enum(['pre_a1', 'a1', 'a2', 'b1', 'b2', 'c1', 'c2'])
          .describe(
            'Their OWN self-report, for context only — this does not set their level. Their level comes from how they actually did on the words you asked them to try.',
          ),
      }),
      execute: async (args: any) => {
        const plannerSignalScope = session.userData;
        console.log(`[Onboarding] Verdict tool called: self-rated=${args.selfRatedLevel}`);
        trace('onboarding.verdict', `selfRated=${args.selfRatedLevel}`);

        await saveOnboardingData(userId, targetLang, {
          priorStudy: args.priorStudy,
          studyDetails: args.studyDetails,
          goals: args.goals,
          goalDetails: args.goalDetails,
          selfRatedLevel: args.selfRatedLevel,
        });
        await completeOnboarding(userId, targetLang, 'voice');

        inOnboarding = false;
        await refreshDbContext();
        // Re-infer NOW from whatever probe/conversation evidence just
        // accumulated during intake — see the `let userLevel` note above
        // for why this can't wait for the next session.
        const freshEstimate = await inferLevel(userId, targetLang);
        onboardingState = await getOnboardingState(userId, targetLang);
        teachingContext = resolveTeachingContext({ languageCode: targetLang, estimate: freshEstimate, onboarding: onboardingState });
        userLevel = teachingContext.level;
        console.log(
          `[Onboarding] Inferred level: ${freshEstimate.level}; teaching start: ${userLevel} (${teachingContext.source})`,
        );
        setNudge(
          `Onboarding complete. ${formatTeachingContext(teachingContext)} Pick up naturally from the intake conversation.`,
        );
        await refreshInstructions();
        if (queuePlannerSignal('onboarding_complete', plannerSignalScope)) {
          updatePlanNow('onboarding_complete').catch(() => {});
        }
        console.log(`[Onboarding] Complete — switched to normal tutoring`);

        return { ok: true };
      },
    });
    const onboardingTools = [submitOnboardingVerdictTool];

    // The conversation model hears the whole exchange, so it is the only
    // authority for switching language (lib/language-switch.ts). Demo:
    // commits the visitor's first answer on the next breath. Accounts: only
    // on a clear request or confirmation; the processor trigger is advisory.
    //
    // Qwen realtime has not proven it only calls the tool on a clear request,
    // so its switches also pass a server-side confirmation (LanguageSwitchGate:
    // the same language must be requested again after another learner turn).
    // The turn count is the provider's own committed-audio counter, never a
    // transcript, so it works in every language and does not wait for ASR.
    const languageSwitchDeps: SetTargetLanguageDeps = {
      isDemoSession,
      gate: isQwenRealtime
        ? new LanguageSwitchGate(
            () => (agent as any)._agentActivity?.realtimeSession?.learnerInputTurns ?? 0,
            () => isDemoSession && languageUndecided,
          )
        : undefined,
      onAsk: async (code: string) => {
        const scope = session.userData;
        setNudge(buildLanguageConfirmationNote(code, langConfig.name));
        await refreshInstructions(() => !voiceSessionClosed && scope === session.userData);
      },
      screen: (code: string) => {
        if (code === targetLang && !languageUndecided) return 'same';
        if (!isDemoSession && isSameLanguagePair(code, user?.nativeLanguage)) return 'native';
        return null;
      },
      apply: (code: string) => applyTargetLanguage(code, 'tool'),
      trace,
    };
    const setTargetLanguageTool = createSetTargetLanguageTool(languageSwitchDeps);
    // The held switch is carried out by a second, argument-free tool: models
    // that were happy to call set_target_language once did not repeat the same
    // call after the learner said yes (real-provider probe, 2026-11-15).
    const languageTools: llm.FunctionTool<any, any, any>[] = languageSwitchDeps.gate
      ? [setTargetLanguageTool, createConfirmLanguageSwitchTool(languageSwitchDeps)]
      : [setTargetLanguageTool];

    // Explicit "call me X" / "always correct me" requests are saved the moment
    // the learner makes them, by the conversation model that understood them,
    // instead of waiting on background planner/processor providers.
    const learnerSpeech = new LearnerSpeechWindow();
    const memoryTools = isDemoSession
      ? []
      : [
          createRememberPreferenceTool({
            isDemoSession,
            language: () => targetLang,
            languageName: () => langConfig.name,
            speech: learnerSpeech,
            save: async (language, patch) => {
              // Read both layers first so the chat card can show what changed and undo it exactly.
              const [before, explicitBefore] = await Promise.all([
                readPersona(userId, language).catch(() => null),
                readExplicitPreferences(userId, language).catch(() => ({} as Record<string, string | null>)),
              ]);
              await writePersona(userId, language, { ...patch, source: 'user_voice' });
              const keys = (['tutorName', 'correctionStyle'] as const).filter((key) => key in patch);
              if (keys.length) {
                chatCards.show({
                  kind: 'settings_change', scope: 'saved', languageCode: language, languageName: langConfig.name,
                  changes: keys.map((key) => ({
                    key, from: displayValue(key, before?.[key]), to: displayValue(key, patch[key] ?? null),
                    restore: explicitBefore[key] ?? null,
                  })),
                });
              }
            },
            read: (language) => readPersonaLayers(userId, language),
            forgetPickedUp: (language) => forgetInferredPersona(userId, language),
            afterSave: async (language) => {
              invalidateLearnerView(userId, language);
              plannerContextRevision++;
              await refreshInstructions();
            },
            isCurrent: () => !voiceSessionClosed,
            trace,
          }),
        ];

    // Realtime providers freeze the system prompt at connect, and the planner
    // cache that feeds greetingContext is only warmed after the session exists.
    // Read prior-session context now so the first build actually carries it.
    const startupMemoryLanguage = targetLang;
    const startupMemory = isDemoSession || languageUndecided
      ? { context: null, source: 'none' as const }
      : await readStartupSessionMemory({
          userId,
          language: targetLang,
          languageName: langConfig.name,
          sessionStartedAt,
          trace,
        });

    // === CREATE AGENT ===
    // 2026-07-09: @livekit/agents 1.5.0 broke the old `Record<string,
    // FunctionTool>` map shape for Agent({ tools }) — it now requires a
    // flat array, and llm.tool() requires an explicit `name` field (both
    // fixed at each tool's definition site). This was found while
    // investigating gemini mode's total audio silence — the old map shape
    // silently mismatching the new plugin's expectations is a real
    // candidate for that bug, on top of the confirmed realtime_input
    // media_chunks deprecation fixed by the upgrade itself.
    const initialPromptSnapshot: {
      selection: SrsSelection | null;
      context: PromptContext | null;
    } = { selection: null, context: null };
    const initialInstructions = await buildDynamicInstructions((selection, context) => {
      initialPromptSnapshot.selection = selection;
      initialPromptSnapshot.context = context;
    });
    // No session/refresh exists yet. Publish the completed startup snapshot once.
    timeline.mark('prompt.built', 0);
    startupSrsSelection = initialPromptSnapshot.selection;
    lastPromptContext = initialPromptSnapshot.context;
    connectedPromptContext = initialPromptSnapshot.context;
    courseResearchRefresh.seed(initialPromptSnapshot.context?.courseExposure);
    if (coachToolEnabled && initialPromptSnapshot.context) {
      coachContext.update(buildCoachNote(initialPromptSnapshot.context, null, initialPromptSnapshot.context) ?? '');
    }
    // Tool feedback in the chat (settings changes, overviews, navigation),
    // rendered client-side with the OpenUI component library.
    const chatCards = new ChatCards(() => totalUserTurns, (event) => emitEvent('chat.card', { ...event }));
    // A voice the learner asks for mid-call: reconnect the Live session with
    // it once the tutor has finished confirming (lib/voice-switch.ts). The
    // replayed history carries the conversation but not our private coach
    // notes, so the current one is sent again before the tutor is cued.
    const liveVoiceSwitch: LiveVoiceSwitch | null = isGemini && !isDemoSession && liveVoiceSwitchEnabled()
      ? new LiveVoiceSwitch({
          session: (): unknown => (agent as any)._agentActivity?.realtimeSession,
          isClosed: () => voiceSessionClosed,
          isBusy: () => agentBusySince !== null,
          afterSwitch: async () => {
            lastCoachNote = null;
            strayGuard?.noteToolExecuted();
            await refreshInstructions().catch(() => undefined);
            if (voiceSessionClosed) return;
            (agent as any)._agentActivity?.realtimeSession?.sendClientEvent?.({
              type: 'realtime_input',
              value: { text: VOICE_SWITCH_CUE },
            });
          },
          trace,
        })
      : null;
    const settingsTools = isDemoSession
      ? []
      : createSettingsTools({
          isDemoSession,
          voices: isGemini ? REALTIME_VOICES.map((voice) => voice.id) : null,
          voiceHints: VOICE_HINTS,
          switchVoice: liveVoiceSwitch ? (voice) => liveVoiceSwitch.request(voice) : undefined,
          language: () => targetLang,
          languageName: () => langConfig.name,
          effective: async (language) => ({ ...(await readPersona(userId, language)), ...sessionPersonaOverlay }),
          explicit: (language) => readExplicitPreferences(userId, language),
          save: (language, patch) => writePersona(userId, language, { ...patch, source: 'user_voice' }),
          overlay: (patch) => { sessionPersonaOverlay = { ...sessionPersonaOverlay, ...patch }; },
          afterChange: async (language) => {
            invalidateLearnerView(userId, language);
            plannerContextRevision++;
            await refreshInstructions();
          },
          show: (card: ChatCard) => chatCards.show(card),
          isCurrent: () => !voiceSessionClosed,
          trace,
        });
    const learnerRecordTools = isDemoSession
      ? []
      : createLearnerRecordTools({
          isDemoSession,
          language: () => targetLang,
          languageName: () => langConfig.name,
          record: (language) => readLearnerRecord(userId, language),
          level: async (language) => {
            const { inferLevel } = await import('./lib/level-inference.js');
            const estimate = await inferLevel(userId, language);
            return { level: estimate.level, source: estimate.source, basis: estimate.basis, words: estimate.signals?.productiveVocabulary?.words };
          },
          show: (card: ChatCard) => chatCards.show(card),
          trace,
        });
    const teachingVisuals = new TeachingVisuals(() => totalUserTurns, (event) => {
      if (event.card.kind === 'sentence') lastTaughtSentence = { text: event.card.text, meaning: event.card.translation };
      emitEvent('teaching.visual', { ...event });
    }, lookupTeachingImage, status => trace('teaching.image', status));
    // End-of-session recap: once, on the learner's wrap-up or when the call closes.
    const showRecap = (reason: 'wrapup' | 'close') => {
      if (isDemoSession) return;
      const { nextSessionHint } = sessionContinuity({
        turns: history.getCanonicalTurns().slice(summaryStart),
        targetLanguage: targetLang, nativeLanguage: user.nativeLanguage || 'en', capture: captureStats,
      });
      if (sessionRecap.showOnce((card) => chatCards.show(card), langConfig.name, nextSessionHint, lastTaughtSentence)) {
        trace('session.recap', `${reason} words=${sessionRecap.size}`);
      }
    };
    const agent = new voice.Agent({
      instructions: initialInstructions,
      // contentTools let the tutor collect a source's provenance in
      // conversation ('how far did you get with it?') instead of the
      // learner filling a form -- see tools/content-tools.ts. Excluded
      // from demo sessions: an anonymous visitor has no library, so the
      // tools would only ever return empty.
      tools: [
        ...dbTools,
        ...(isDemoSession ? [] : [createTeachingVisualTool(teachingVisuals)]),
        ...onboardingTools,
        ...coachTools,
        ...languageTools,
        ...memoryTools,
        ...settingsTools,
        ...learnerRecordTools,
        ...(isDemoSession ? [] : contentTools),
      ],
    });

    // === CREATE SERVICES (LOCAL, CLOUD, OR GEMINI) ===
    const { ServiceFactory } = await import('./services/factory.js');
    // Voice is connect-time provider config, so it has to be resolved
    // before the factory is built — the per-turn learner view comes too
    // late to influence it. Anonymous demo visitors have no saved setting.
    const sessionPersona = isDemoSession ? null : await readPersona(userId, targetLang);
    trace('services.voice', resolveVoice(sessionPersona?.voice));

    const serviceFactory = new ServiceFactory({
      mode: resolvedMode,
      targetLanguage: targetLang,
      portugueseVariety,
      // A demo connects before the visitor has chosen anything, so
      // targetLang is still the placeholder default — pinning speech
      // recognition to it made the model hear plain English as broken
      // Russian. What they're about to speak is their own language.
      speechLanguage: languageUndecided ? user.nativeLanguage || 'en' : undefined,
      // Same reason as speechLanguage: fixed at connect, so it can't be
      // inherited from a placeholder. One default across demo and app so
      // signing up doesn't change who the user is talking to; a signed-in
      // user's saved setting wins. See config/voices.ts.
      voice: resolveVoice(sessionPersona?.voice),
      userId,
      googleApiKey,
      // 2026-09-02: BYO per-component overrides (see lib/provider-config.ts).
      // Mode reconciliation already happened above; the factory's own
      // guard is a no-op here but stays for direct (non-dashboard) callers.
      providers: byoProviders,
    });

    const mode = serviceFactory.getMode();

    const sttService = isNativeRealtime ? undefined : serviceFactory.createSTT();

    // Wire real transcription into the STT node (see GemmaAudioSTT's
    // configureTranscription doc for the three live incidents that led
    // here). Closure reads langConfig/usersNativeLanguage live, so a
    // mid-session language change is picked up automatically.
    if (sttService instanceof GemmaAudioSTT) {
      sttService.configureTranscription(async (audioUri, durationSec, signal) => {
        // 2026-07-12: Qwen3-ASR is the primary transcription pass now — a
        // dedicated ASR model can't drop into Gemma's assistant-refusal
        // failure mode (see qwen3-asr-client.ts doc comment, confirmed
        // live: 0/3 refusals vs Gemma's 3/3 on the same hard clips). Falls
        // back to Gemma's own transcription if the Qwen3-ASR server is
        // unreachable (not always running) so this degrades gracefully
        // instead of losing transcription entirely.
        let transcript = await transcribeAudioWithQwen3ASR(audioUri, langConfig.code, { signal });
        if (signal?.aborted) return null;
        // 2026-07-21: the Gemma-audio fallback below sends a real audio_url
        // block to PROCESSOR_LLM_URL/LOCAL_LLM_URL — for local-qwen mode
        // that's the same text-only vLLM server this session's own LLM
        // uses, which 400s on audio content. Skip straight to "no
        // transcript" (placeholder-only, same as any other STT failure)
        // instead of making a doomed request.
        if (transcript === null && mode !== 'local-qwen') {
          const maxWords = Math.max(2, Math.round(durationSec * 3));
          transcript = await transcribeAudioWithLocalLLM(
            [
              {
                role: 'user',
                content: [
                  // Same physical word ceiling the processor's audio messages
                  // carry — the stated bound is what keeps the 12B from
                  // inventing words that couldn't fit in the clip.
                  {
                    type: 'text',
                    text: `[User spoke for ${durationSec.toFixed(2)}s — at most ~${maxWords} words could physically fit in that time. Transcribe only the words you clearly hear; if you can't make out real words, output nothing.]`,
                  },
                  { type: 'audio_url', audio_url: { url: audioUri } },
                ],
              },
            ],
            process.env.PROCESSOR_LLM_URL ||
              process.env.LOCAL_LLM_URL ||
              'http://localhost:8093/v1',
            process.env.PROCESSOR_LLM_MODEL || process.env.LOCAL_LLM_MODEL || 'gemma4-12b-it-qat',
            process.env.PROCESSOR_LLM_KEY || process.env.LOCAL_LLM_KEY || '',
            langConfig.name,
            usersNativeLanguage,
            signal,
          );
        }
        // Deterministic script guard: a transcript containing letters from
        // a script that is neither the target's nor Latin is a
        // hallucination by definition (live: Mandarin audio → Thai script).
        // Reject → placeholder-only fallback, strictly safer than anchoring
        // the conversation on hallucinated text.
        if (transcript) {
          const foreign = findForeignScriptChar(transcript, langConfig.code);
          if (foreign) {
            trace('stt.transcript.foreign_script_rejected');
            return null;
          }
        }
        return transcript;
      });
    }
    const llmService = await serviceFactory.createLLM();
    const ttsService = isNativeRealtime ? undefined : await serviceFactory.createTTS();

    console.log(`[Tutor-ED] Service mode: ${mode}`);

    // === WARM UP LOCAL LLM ===
    // llama-swap unloads models after idle TTL; first request after load takes 30s+.
    // Fire a tiny request to wake the model and populate the KV cache before the user speaks.
    if (!isNativeRealtime && mode !== 'audex' && (llmService as any).model) {
      // 2026-09-03: BYO endpoints must warm THEIR url — the hardcoded
      // :8082 default pointed at nothing and the cold llama-swap load then
      // raced the stuck-watchdog (49s page-in > 40s timeout = killed session).
      const warmUrl =
        byoProviders?.llm?.baseUrl || process.env.LOCAL_LLM_URL || 'http://localhost:8082/v1';
      const warmModel = (llmService as any).model;
      console.log(`[Warmup] Warming local LLM: ${warmModel}`);
      fetch(`${warmUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // 2026-09-03: cloud BYO endpoints (tokenrouter) 401'd the headerless
          // ping — warmup silently did nothing. Local llama-swap ignores it.
          ...(byoProviders?.llm?.apiKey
            ? { Authorization: `Bearer ${byoProviders.llm.apiKey}` }
            : {}),
        },
        body: JSON.stringify({
          model: warmModel,
          messages: [{ role: 'user', content: 'ready' }],
          max_tokens: 1,
        }),
      })
        .then(() => console.log(`[Warmup] Local LLM ready`))
        .catch((e: any) => console.log(`[Warmup] Failed (non-fatal): ${e.message}`));
    }
    // 2026-09-03: warm the BYO TTS too — OmniVoice's first synthesis pays a
    // ~6.5s voice-model load (measured: 6576ms TTFB cold vs ~420ms warm),
    // which lands squarely on the greeting the user hears first.
    if (!isNativeRealtime && mode !== 'audex' && byoProviders?.tts?.baseUrl) {
      const ttsBase = byoProviders.tts.baseUrl
        .replace(/\/v1\/audio\/speech\/?$/, '')
        .replace(/\/$/, '');
      console.log(`[Warmup] Warming BYO TTS: ${ttsBase}`);
      fetch(`${ttsBase}/v1/audio/speech`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'omnivoice',
          input: 'ready',
          voice: byoProviders.tts.voice || 'default',
          response_format: 'pcm',
        }),
      })
        .then(async (res) => {
          await res.arrayBuffer();
          console.log(`[Warmup] BYO TTS ready`);
        })
        .catch((e: any) => console.log(`[Warmup] TTS failed (non-fatal): ${e.message}`));
    }
    // Also warm the supervisor/processor model (think variant) in parallel.
    // 2026-07-17: skip in audex mode — SUPERVISOR_LLM_URL defaults to the
    // local port (8093) that audex's GPU-exclusive session doesn't run;
    // the .catch(() => {}) already made this a harmless no-op either way,
    // but there's no point firing a request known to fail.
    if (mode !== 'audex') {
      const supModel = process.env.SUPERVISOR_LLM_MODEL || process.env.LOCAL_LLM_MODEL;
      const supUrl =
        process.env.SUPERVISOR_LLM_URL || process.env.LOCAL_LLM_URL || 'http://localhost:8082/v1';
      if (supModel && supModel !== (llmService as any).model) {
        fetch(`${supUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: supModel,
            messages: [{ role: 'user', content: 'ready' }],
            max_tokens: 1,
          }),
        })
          .then(() => console.log(`[Warmup] Supervisor model ready`))
          .catch(() => {});
      }
    }
    if (!isDemoSession && mode === 'gemini') {
      configureVisualToolAudio(llmService);
    }
    trace(
      'services.created',
      `mode=${mode} stt=${sttService?.constructor?.name || 'none'} llm=${llmService?.constructor?.name || 'none'} model=${(llmService as any)?.model || 'unknown'} tts=${ttsService?.constructor?.name || 'none'}`,
    );
    if (sttService) {
      trace('services.stt.capabilities', JSON.stringify((sttService as any).capabilities));
    }
    if (ttsService) {
      trace('services.tts.capabilities', JSON.stringify((ttsService as any).capabilities));
    }
    if (llmService) {
      trace('services.llm.capabilities', JSON.stringify((llmService as any).capabilities || {}));
    }

    // === CREATE SESSION ===
    // RealtimeModel handles its own VAD, STT, and TTS internally
    const sessionConfig: any = {
      agent,
      llm: llmService,
      userData: { userId, targetLanguage: targetLang },
      userAwayTimeout: 120, // 2 min — default 15s is too aggressive for language tutoring
    };

    // Only add VAD/STT/TTS for non-RealtimeModel modes
    if (!isNativeRealtime) {
      sessionConfig.vad = ctx.proc.userData.vad as silero.VAD;
      sessionConfig.stt = sttService;
      sessionConfig.tts = ttsService;
    } else {
      // 2026-07-09: @livekit/agents 1.5.0 changed AgentSession's default —
      // if turnDetection isn't explicitly set, it now auto-applies a local
      // InferenceTurnDetector() (audio-level VAD + a turn-detector-v1
      // inference model) instead of leaving it unconfigured. Found live:
      // this local detector WAS firing (START_OF_SPEECH/END_OF_SPEECH,
      // real EOU predictions) while Gemini's own transcript came back
      // empty every turn — the local detector was intercepting/gating the
      // turn instead of the RealtimeModel's server-side detection ever
      // getting a real shot at the audio. Explicit 'realtime_llm' delegates
      // turn detection to the RealtimeModel itself, matching what
      // agent_activity.js's own capability check expects when
      // llm.capabilities.turnDetection is true (confirmed true in our
      // services.llm.capabilities trace).
      sessionConfig.turnDetection = 'realtime_llm';
      // Native generations can deliver their first audio after the SDK's 10s
      // TTS default (observed 22.9s). Keep a finite budget without discarding
      // that late speech. This does not make provider generation faster;
      // interruption/abort still closes the stream immediately.
      sessionConfig.forwardAudioIdleTimeout = 30_000;
      trace('rt.audio_forwarding_budget', 'idleTimeoutMs=30000');
    }

    const session = new voice.AgentSession<{ userId: string; targetLanguage: string }>(sessionConfig);
    getPromptSessionScope = () => session.userData;
    // Planner ownership must close before startup awaits, independently of
    // optional audio/STT lifecycle handlers registered later in entry().
    session.on(voice.AgentSessionEventTypes.Close, () => {
      voiceSessionClosed = true;
      retirePlannerScope('session_closed');
    });
    // Provider UserStateChanged can fire again during tool continuations;
    // it is not a new acoustic turn. Pictures are scoped to their visual ID,
    // superseded by the next visual, and discarded on closure/turn change.

    // === CONVERSATION TRACKING ===
    const history = new ConversationHistory(mode !== 'local-qwen');
    let summaryStart = 0;

    const origGenerateReply = session.generateReply.bind(session);
    session.generateReply = ((...args: any[]) => {
      trace('session.generateReply', `args=${JSON.stringify(args)}`);
      return origGenerateReply(...args);
    }) as typeof session.generateReply;

    const origLlmNode = agent.llmNode.bind(agent);
    agent.llmNode = (async (...args: any[]) => {
      const chatCtx = args[0];
      const itemCount = chatCtx?.items?.length ?? 'unknown';
      trace('agent.llmNode.start', `items=${itemCount}`);
      try {
        const stream = await origLlmNode(...(args as Parameters<typeof origLlmNode>));
        trace('agent.llmNode.ready', `hasStream=${stream !== null}`);
        return stream;
      } catch (error) {
        trace('agent.llmNode.error', String(error));
        throw error;
      }
    }) as typeof agent.llmNode;

    const origTtsNode = agent.ttsNode.bind(agent);
    agent.ttsNode = (async (...args: any[]) => {
      trace('agent.ttsNode.start');
      try {
        const stream = await origTtsNode(...(args as Parameters<typeof origTtsNode>));
        trace('agent.ttsNode.ready', `hasStream=${stream !== null}`);
        return stream;
      } catch (error) {
        trace('agent.ttsNode.error', String(error));
        throw error;
      }
    }) as typeof agent.ttsNode;

    const origSttNode = agent.sttNode.bind(agent);
    agent.sttNode = (async (...args: any[]) => {
      try {
        const activity = (agent as any)._agentActivity;
        const activityStt = activity?.stt as any;
        trace(
          'agent.sttNode.start',
          `activityStt=${activityStt?.constructor?.name || 'none'} capabilities=${JSON.stringify(activityStt?.capabilities)}`,
        );
        const stream = await origSttNode(...(args as Parameters<typeof origSttNode>));
        trace('agent.sttNode.ready', `hasStream=${stream !== null}`);
        return stream;
      } catch (error) {
        trace('agent.sttNode.error', String(error));
        throw error;
      }
    }) as typeof agent.sttNode;

    // === HELPERS: instruction refresh ===
    const deliverCoachNote = async (
      note: string,
      scope: unknown = session.userData,
      courseHistory = false,
      qwenInstructions: QwenInstructionSnapshot | null = null,
    ): Promise<boolean> => {
      if (voiceSessionClosed || scope !== session.userData) return false;
      const realtimeSession = (agent as any)._agentActivity?.realtimeSession;
      if (!realtimeSession) {
        trace('coach.note.undeliverable', 'no realtimeSession on agent._agentActivity');
        return false;
      }

      try {
        // Gemini's public Live API accepts incremental `clientContent`
        // messages with turnComplete=false. The LiveKit Google plugin
        // deliberately disables its managed updateChatCtx() path for
        // gemini-3.1, because it cannot represent message removal, but that
        // capability flag does not mean the underlying WebSocket cannot
        // accept an append-only content event.
        if (isQwenRealtime) {
          // The accepted refresh already built the complete immutable prompt,
          // including the tool wrapper. Reading again here can restore history
          // that a newer refresh retracted while that second read was pending.
          if (
            !qwenInstructions ||
            qwenInstructions.scope !== scope ||
            qwenInstructions.version !== instructionRefreshVersion
          ) {
            return false;
          }
          qwenInstructionSendsInFlight++;
          try {
            await realtimeSession.updateInstructions(qwenInstructions.instructions);
          } finally {
            qwenInstructionSendsInFlight--;
          }
          if (
            voiceSessionClosed || scope !== session.userData ||
            qwenInstructions.version !== instructionRefreshVersion
          ) {
            return false;
          }
          enqueuedQwenInstructionVersion = qwenInstructions.version;
          if (!courseHistory) {
            observeSrsSelection(
              qwenInstructions.selection
                ? { ...qwenInstructions.selection, deliveryPath: 'instruction_update' }
                : null,
              true,
            );
          }
          trace('coach.note.instructions_updated', note);
        } else if (isGemini || (llmService as any)?.capabilities?.midSessionChatCtxUpdate === false) {
          // Never route private coach notes through Google's managed context
          // updater: a pending interrupt can forward them as realtime_input.
          // This applies to 3.8 as well, despite its mutable-chat capability.
          // Acceptance is local enqueueing, not proof the model applied it.
          await realtimeSession.sendClientEvent({
            type: 'content',
            value: {
              turns: [{ role: 'user', parts: [{ text: note }] }],
              turnComplete: false,
            },
          });
          if (voiceSessionClosed || scope !== session.userData) return false;
          trace('coach.note.injected_direct', note);
        } else {
          const ctx = realtimeSession.chatCtx;
          ctx.addMessage({ role: 'user', content: note });
          await realtimeSession.updateChatCtx(ctx);
          if (voiceSessionClosed || scope !== session.userData) return false;
          trace('coach.note', note);
        }
        if (voiceSessionClosed || scope !== session.userData) return false;
        if (!courseHistory) {
          lastCoachNote = note;
          if (!isQwenRealtime) observeSrsSelection(srsNoteSelections.get(note) ?? null, true);
        }
        return true;
      } catch (error) {
        trace('coach.note.delivery_failed', String(error).slice(0, 240));
        return false;
      }
    };

    // === HELPERS: instruction refresh ===
    const flushPendingCoachNotes = async () => {
      if (voiceSessionClosed || agentBusySince !== null) return;
      let qwenDeliveryAttempted = false;
      const send = (...args: Parameters<typeof deliverCoachNote>) => {
        if (isQwenRealtime) qwenDeliveryAttempted = true;
        return deliverCoachNote(...args);
      };
      const flushOrdinary = async () => {
        if (ordinaryCoachNoteSending) return;
        ordinaryCoachNoteSending = true;
        try {
          while (!voiceSessionClosed && agentBusySince === null && pendingCoachNote) {
            // Reserve before awaiting. A concurrent refresh can replace the
            // pending slot, but cannot send this packet a second time.
            const packet = pendingCoachNote;
            pendingCoachNote = null;
            if (packet.scope !== session.userData || packet.note === lastCoachNote) continue;
            if (isQwenRealtime && packet.qwenInstructions?.version !== instructionRefreshVersion) {
              continue;
            }
            const delivered = await send(packet.note, packet.scope, false, packet.qwenInstructions);
            if (!delivered && !voiceSessionClosed && packet.scope === session.userData && !pendingCoachNote) {
              pendingCoachNote = packet;
              break; // Retry on a later idle/refresh, never a tight failure loop.
            }
            // Drain newer guidance in order. A failed/stale packet must never
            // replace it or publish dedup state in another language epoch.
          }
        } finally {
          ordinaryCoachNoteSending = false;
        }
      };
      const scope = session.userData;
      const qwenInstructions = isQwenRealtime ? acceptedQwenInstructions : null;
      // Both lanes reserve independently; a slow ordinary enqueue must not
      // hold history replacement/retraction hostage.
      await Promise.all([
        flushOrdinary(),
        courseResearchRefresh.flush((note) => send(note, scope, true, qwenInstructions)),
      ]);
      // Ordinary/history dedup describes their content, not whether this full
      // accepted prompt reached Qwen. Retry it even if both lanes discarded
      // their notes. Do not retry a failed attempt twice on the same flush or
      // duplicate an enqueue whose completion is still pending.
      if (
        !voiceSessionClosed &&
        isQwenRealtime &&
        !qwenDeliveryAttempted &&
        qwenInstructionSendsInFlight === 0 &&
        agentBusySince === null &&
        scope === session.userData &&
        qwenInstructions?.version === instructionRefreshVersion &&
        enqueuedQwenInstructionVersion !== qwenInstructions.version
      ) {
        await send('Retry accepted Qwen instructions', scope, true, qwenInstructions);
      }
    };

    const refreshInstructions = async (isOwnerCurrent: () => boolean = () => true) => {
      if (voiceSessionClosed || !isOwnerCurrent()) return false;
      trace('instructions.refresh');
      const scope = session.userData;
      const version = ++instructionRefreshVersion;
      const isRefreshCurrent = () => !voiceSessionClosed && isOwnerCurrent()
        && version === instructionRefreshVersion && scope === session.userData;
      // 2026-07-12: this used to hand-set `_instructions` and push it
      // through `agent.updateChatCtx()`. For a RealtimeModel session (see
      // agent_activity.ts's updateChatCtx), that path calls
      // `removeInstructions(chatCtx)` then `realtimeSession.updateChatCtx()`
      // — but Gemini Live's API has no message-removal support ("Gemini
      // Live does not support removing messages" WARN, live on every single
      // turn since this runs after every processor/planner update). The
      // failed removal was causing Gemini to treat the resend as "continue
      // the conversation," producing a spontaneous near-duplicate reply
      // ~1-2s after every real one — the "everything twice" bug. The SDK
      // has a purpose-built method for exactly this: agent.updateInstructions()
      // dispatches to `realtimeSession.updateInstructions()` for RealtimeModel
      // sessions (instructions-only, no chat-item churn) and to the normal
      // in-place instructions patch otherwise — correct for both modes.
      const observation: { selection: SrsSelection | null; context: PromptContext | null } = { selection: null, context: null };
      const instructions = await buildDynamicInstructions((selection, context) => { observation.selection = selection; observation.context = context; }, isRefreshCurrent);
      if (voiceSessionClosed || !isOwnerCurrent() || scope !== session.userData || version !== instructionRefreshVersion) return false;
      let instructionsDelivered = false;
      const canUpdateInstructions = !isNativeRealtime || isQwenRealtime ||
        (llmService as any)?.capabilities?.midSessionInstructionsUpdate === true;
      if (isQwenRealtime) qwenInstructionSendsInFlight++;
      try {
        if (canUpdateInstructions) {
          await agent.updateInstructions(instructions);
          instructionsDelivered = true;
        } else {
          // Gemini's updateInstructions marks the websocket for restart; it
          // is not an inert unsupported call. Refreshing during startup can
          // lose the greeting, and during speech can discard a live turn.
          // Keep the connect-time contract and use the existing coach lane.
          trace('instructions.refresh.context_only', 'provider system instructions are immutable');
        }
      } catch (error) {
        if (!isQwenRealtime) throw error;
        // Retain this accepted snapshot for the existing retry lanes. Failed
        // transport enqueueing must not publish delivery/selection markers.
        trace('coach.note.delivery_failed', String(error).slice(0, 240));
      } finally {
        if (isQwenRealtime) qwenInstructionSendsInFlight--;
      }
      if (voiceSessionClosed || !isOwnerCurrent() || scope !== session.userData || version !== instructionRefreshVersion) return false;
      const qwenInstructions = isQwenRealtime
        ? { instructions, selection: observation.selection, scope, version }
        : null;
      if (isQwenRealtime) acceptedQwenInstructions = qwenInstructions;
      lastPromptContext = observation.context;
      if (instructionsDelivered) {
        if (isQwenRealtime) enqueuedQwenInstructionVersion = version;
        if (!srsSessionStarted) startupSrsSelection = observation.selection;
        else if (!isNativeRealtime || isQwenRealtime) {
          observeSrsSelection(
            observation.selection
              ? { ...observation.selection, deliveryPath: 'instruction_update' }
              : null,
            true,
          );
        }
      }
      if (!isNativeRealtime && observation.context) {
        courseResearchRefresh.seed(observation.context.courseExposure);
      }

      // Gemini Live takes its system instruction once, in the setup message.
      // Avoid updateInstructions-driven restarts above. Its adaptive tail
      // (planner nudge, frontier words, error
      // treatment, mix line) has to travel as conversation instead —
      // updateChatCtx delivers only on models advertising mutable chat context.
      // Gemini 3.1 rejects this path; do not confuse a no-op with delivery.
      // deliverCoachNote always selects the non-turn-completing direct lane
      // for Gemini, independently of midSessionChatCtxUpdate.
      // Without a supported transport the whole
      // adaptive loop runs, logs, and changes nothing the learner hears.
      //
      // It goes to the realtime session directly rather than through
      // agent.updateChatCtx(), which calls removeInstructions() on the
      // copy first and hands Gemini a diff containing a removal it can't
      // honour. Building on the plugin's own chat context instead makes
      // the diff exactly one added message.
      if (isNativeRealtime && observation.context) {
        if (!srsSessionStarted && instructionsDelivered) {
          courseResearchRefresh.seed(observation.context.courseExposure);
        } else {
          courseResearchRefresh.observe(observation.context.courseExposure);
        }
        // A new snapshot can restore the last delivered guidance while a
        // different packet is queued/in flight. Deduplicate only at a stable
        // boundary; the sender also checks after draining the earlier packet.
        const note = buildCoachNote(
          observation.context,
          ordinaryCoachNoteSending || pendingCoachNote ? null : lastCoachNote,
          // The system prompt this session connected with already carries
          // that persona; only a changed style earns a coach-note slot.
          connectedPromptContext,
        );
        if (note) {
          if (observation.selection && srsInsightsEnabled()) {
            const snapshot = selectionForPayload(observation.selection, note, coachToolEnabled ? 'coach_tool' : 'coach_note');
            srsNoteSelections.set(note, snapshot);
            if (srsNoteSelections.size > 64) srsNoteSelections.delete(srsNoteSelections.keys().next().value!);
            observeSrsSelection(snapshot, false);
          }
          // 2026-08-04: this read `_activity`, which has NEVER existed on
          // the SDK's Agent - the field is `_agentActivity` in both
          // @livekit/agents 1.2.3 and 1.5.0 (see agent.js's
          // getActivityOrThrow). Optional chaining made it fail silently,
          // so on every Gemini session the whole adaptive loop - planner
          // nudge, frontier words, error treatment, grammar hints, mix
          // line, wrapup - was computed, logged, and dropped. Live logs
          // showed 9 instructions.refresh and 0 coach.note, ever. Since
          // this is the ONLY channel that reaches a realtime session
          // mid-call (the system prompt is frozen at connect), the tutor
          // was effectively running on its opening prompt all session.
          // The failure is now traced instead of swallowed.
          if (coachToolEnabled) {
            coachContext.update(note);
            trace(
              'coach.note.cached',
              `version=${coachContext.read().version}; awaits model tool call`,
            );
          } else {
            // Refreshes can run after the learner's turn has already caused
            // Gemini to start speaking. Queue the packet for the next idle
            // boundary rather than mutating an active Live API turn.
            pendingCoachNote = { note, scope, qwenInstructions };
            if (agentBusySince !== null) {
              trace('coach.note.queued', `busy=${Date.now() - agentBusySince}ms ${note}`);
            }
          }
        }
        // History uses this changed-only lane even when ordinary guidance
        // uses the optional model-pulled coach tool cache.
        await flushPendingCoachNotes();
      }
      // Local snapshot acceptance only: enqueue/provider application have
      // separate receipts. Supersession is not successful publication.
      return isRefreshCurrent();
    };

    // Single place that actually moves a session to another language, so
    // the processor's language_change trigger and the tutor's own
    // set_target_language tool can't drift apart. Returns false (leaving
    // everything untouched) if the switch is impossible or a no-op, so
    // callers can just carry on.
    async function applyTargetLanguage(
      newLang: string,
      source: 'trigger' | 'tool',
    ): Promise<LanguageApplyResult> {
      if (voiceSessionClosed) return { ok: false, reason: 'failed' };
      const originalScope = session.userData;
      const resolved = resolveLanguageConfig(newLang);
      if (!resolved) {
        console.warn(`[Lang:${source}] Unsupported language: ${newLang}`);
        return { ok: false, reason: 'unsupported' };
      }
      if (newLang === targetLang && !languageUndecided) return { ok: false, reason: 'same' };
      if (!isDemoSession && isSameLanguagePair(newLang, user?.nativeLanguage)) {
        console.warn(`[Lang:${source}] Refusing switch to the learner's native language (${newLang})`);
        return { ok: false, reason: 'native' };
      }

      const newConfig = withPortugueseVariety(resolved, portugueseVariety);
      const previousName = langConfig.name;
      let savedToAccount: boolean;
      let accountLanguage: string | null | undefined;
      try {
        const committed = await commitTargetLanguage(db, userId, accountTargetLanguage, newLang, {
          allowNative: isDemoSession,
        });
        savedToAccount = committed.savedToAccount;
        accountLanguage = committed.accountLanguage;
        if (voiceSessionClosed || originalScope !== session.userData) return { ok: false, reason: 'failed' };
        // Advance the session's expected account value only on a real save.
        // After a rival (dashboard) edit the stale expectation is kept on
        // purpose, so every later voice switch in this call also stays
        // session-only: the dashboard choice is never overwritten implicitly
        // (integration review 2026-11-15).
        if (savedToAccount) accountTargetLanguage = newLang;
        console.log(
          `[Lang:${source}] Language set: ${targetLang} → ${newLang}` +
            (savedToAccount ? '' : ' (this conversation only: account language changed elsewhere, left as is)'),
        );
      } catch (err) {
        console.error(`[Lang:${source}] Failed to update DB:`, err);
        return { ok: false, reason: 'failed' };
      }

      const wasUndecided = languageUndecided;
      targetLang = newLang;
      summaryStart = history.getCanonicalTurns().length;
      // Replace, don't mutate: pending tools/refreshes retain the old identity.
      session.userData = { ...session.userData, targetLanguage: newLang };
      retirePlannerScope('language_changed');
      lastProcessorRun = null;
      const plannerSignalScope = session.userData;
      const isLanguageCurrent = () => !voiceSessionClosed && plannerSignalScope === session.userData;
      runningSummary = '';
      instructionRefreshVersion++;
      acceptedQwenInstructions = null;
      pendingCoachNote = null;
      lastCoachNote = null;
      lastPromptContext = null;
      courseResearchRefresh.switchLanguage(newLang);
      langConfig = newConfig;
      languageUndecided = false;
      sessionTargetOnly = false;

      // Update TTS voice to match the new language
      const ttsService = session.tts as any;
      if (ttsService?.updateVoice) {
        ttsService.updateVoice(
          newConfig.tts.omnivoiceVoice || 'auto',
          newConfig.tts.omnivoiceLanguage || newLang,
        );
      } else if (!isNativeRealtime) {
        console.warn(
          `[Lang:${source}] TTS does not support updateVoice — voice will stay as the old language`,
        );
      }

      // Now that the language is real, open the intake record against it.
      if (wasUndecided) {
        await saveOnboardingData(userId, newLang, {}).catch((err: any) =>
          console.warn('[Lang] Could not open onboarding row:', err?.message),
        );
        if (!isLanguageCurrent()) return { ok: false, reason: 'failed' };
      }

      // Demo sessions start with an English placeholder before the learner
      // names the language they want. Reload every target-scoped onboarding
      // input after that choice; otherwise the first real prompt can retain
      // the placeholder language's ladder, intake answers, and level.
      const nextOnboarding = await getOnboardingState(userId, newLang);
      if (!isLanguageCurrent()) return { ok: false, reason: 'failed' };
      const nextInOnboarding = !nextOnboarding?.isComplete;
      const nextLadder = nextInOnboarding ? await getOnboardingLadder(newLang) : [];
      if (!isLanguageCurrent()) return { ok: false, reason: 'failed' };
      const freshLanguageEstimate = await inferLevel(userId, newLang);
      if (!isLanguageCurrent()) return { ok: false, reason: 'failed' };
      onboardingState = nextOnboarding;
      inOnboarding = nextInOnboarding;
      onboardingLadder = nextLadder;
      teachingContext = resolveTeachingContext({ languageCode: newLang, estimate: freshLanguageEstimate, onboarding: onboardingState });
      userLevel = teachingContext.level;

      await refreshDbContext(isLanguageCurrent);
      if (!isLanguageCurrent()) return { ok: false, reason: 'failed' };
      invalidateLearnerView(userId, newLang);
      setNudge(
        buildLanguageSwitchedNote({
          newName: newConfig.name,
          previousName,
          nativeName: usersNativeLanguage,
          firstChoice: wasUndecided,
          savedToAccount,
          accountName: accountLanguage ? resolveLanguageConfig(accountLanguage)?.name : null,
        }),
      );
      await refreshInstructions(isLanguageCurrent);
      if (!isLanguageCurrent()) return { ok: false, reason: 'failed' };
      if (queuePlannerSignal('language_changed', plannerSignalScope)) {
        updatePlanNow('user_request').catch(() => {});
      }
      if (!isDemoSession) {
        chatCards.show({
          kind: 'settings_change', scope: savedToAccount ? 'saved' : 'session', languageCode: newLang,
          languageName: newConfig.name, changes: [{ key: 'language', from: previousName, to: newConfig.name }],
        });
      }
      return { ok: true, savedToAccount, firstChoice: wasUndecided, accountLanguage };
    }

    // === SUPERVISOR (background planner) ===

    // Cache DB context between planner cycles — SRS state doesn't shift much in 30s.
    // Refresh on session start and after processor runs (when SRS actually updates).
    let cachedDbContext = '';
    let cachedNotes = '';
    let cachedSessions = '';
    let lastSessionHint: string | null = null;
    let lastSessionEndedAt: Date | null = null;
    let dbContextAt = 0;

    const refreshDbContext = async (isOwnerCurrent: () => boolean = () => true) => {
      const scope = session.userData;
      const language = targetLang;
      const revision = plannerContextRevision;
      const request = ++plannerCacheRequest;
      const current = () => !voiceSessionClosed && isOwnerCurrent() && scope === session.userData && language === targetLang
        && revision === plannerContextRevision && request === plannerCacheRequest;
      if (!current()) return false;
      try {
      const [dbContext, notes, sessions] = await Promise.all([
        ContextManager.getInitialContext(userId, { language, isCurrent: current }),
        ContextManager.getNotesContext(userId),
        ContextManager.getSummariesContext(userId, language),
      ]);
      if (!current()) return false;
      // 2026-06-25: pull the most-recent session's nextSessionHint so the
      // greeting can use it. Without this the agent opens every session
      // with the same hardcoded greeting — even if the previous session
      // explicitly wrote "next time focus on Bom dia" to the DB.
      // 2026-07-02: scoped to targetLang — this used to pull the most
      // recent session across ALL languages, so a Russian session's hint
      // could open a Portuguese session.
      const recent = await ContextManager.getRecentSummaries(userId, language, 1);
      if (!current()) return false;
      cachedDbContext = dbContext;
      cachedNotes = notes;
      cachedSessions = sessions;
      const last = recent[0];
      lastSessionHint = last?.nextSessionHint ?? null;
      lastSessionEndedAt = last?.endedAt ? new Date(last.endedAt) : null;
      dbContextAt = Date.now();
      plannerCacheRevision = revision;
      plannerCacheOwner = scope;
      plannerCacheLanguage = language;
      return true;
      } catch (error) {
        if (!current()) return false;
        throw error;
      }
    };

    // Warm the cache at session start
    await refreshDbContext().catch(() => {});

    // === BUILD GREETING CONTEXT ===
    // 2026-06-25: instead of a hardcoded greeting string, the LLM
    // generates the opening itself — but with the previous session's
    // nextSessionHint + gap foregrounded in the system prompt so the
    // agent naturally picks up where it left off. The greeting line
    // itself comes from the persona + hint, not a template.
    // When the most recent session is still unsummarized, an older summary's
    // hint is not "last session" and must not open this one.
    greetingContext = startupMemory.source === 'pending'
      ? null
      : lastSessionHint
      ? formatPriorSessionHint(lastSessionHint, lastSessionEndedAt, new Date())
      : null;

    // === HELPERS: supervisor trigger handling ===
    // Called after processor runs. Handles immediate-action triggers
    // detected by the processor (language change, difficulty adjustment,
    // goal change, session feedback) without waiting for the planner timer.
    const languageCandidates = new LanguageCandidateLedger();
    const handleSupervisorTriggers = async (
      triggers: any[],
      plannerSignalScope: typeof session.userData,
      learnerTurn?: { text: string; basisTurn: number },
    ) => {
      // A processor completion belongs to its original turn, not the scope
      // that happens to be active when the asynchronous result arrives.
      const language = targetLang;
      const isCurrent = () => !voiceSessionClosed && plannerSignalScope === session.userData && language === targetLang;
      if (!isCurrent()) return;
      for (const trigger of triggers) {
        if (!isCurrent()) return;
        emitEvent('supervisor.trigger', trigger as any);
        console.log(`[Trigger] ${trigger.type}: ${trigger.value || trigger.reason || ''}`);

        // language_change (and a goal_change that only names a language) is a
        // candidate, not a switch: the processor sees one utterance and has
        // mistaken "What about Russian?" for a request. The tutor's
        // set_target_language tool owns switching; see lib/language-switch.ts.
        if (trigger.type === 'language_change' || trigger.type === 'goal_change') {
          const routed = await routeLanguageTrigger(
            trigger,
            {
              currentTarget: targetLang,
              currentName: langConfig.name,
              nativeLanguage: user.nativeLanguage,
              isDemoSession,
              languageUndecided,
              // Qwen realtime forwards only the allowlisted language tool,
              // and only when LINGLANG_QWEN_REALTIME_TOOLS is explicitly on (opt-in).
              toolAvailable: !isQwenRealtime || qwenRealtimeToolsEnabled(),
            },
            {
              apply: (code) => applyTargetLanguage(code, 'trigger'),
              advise: async (note, code) => {
                trace('language.candidate', code);
                setNudge(note);
                await refreshInstructions(isCurrent);
              },
              ledger: languageCandidates,
              log: (message) => console.log(message),
            },
          );
          // A successful switch intentionally retires this entire old batch.
          if (!isCurrent()) return;
          if (routed !== 'not-language') continue;
        }

        if (trigger.type === 'difficulty_adjustment' && trigger.value) {
          const direction = trigger.value;
          if (direction !== 'easier' && direction !== 'harder') continue;

          // Comprehensible-input throttle: "easier" also drops the
          // language-mix target a notch so the complaint has a mechanical,
          // persistent effect on how much target language the tutor speaks
          // — not just on vocabulary difficulty.
          if (direction === 'easier' && mixThrottleNotches < MAX_THROTTLE_NOTCHES) {
            mixThrottleNotches++;
            cleanRunsSinceThrottle = 0;
            console.log(
              `[Trigger] Mix throttle: notch ${mixThrottleNotches} — reducing target-language share`,
            );
            trace('mix.throttle', `notches=${mixThrottleNotches}`);
          } else if (direction === 'harder' && mixThrottleNotches > 0) {
            mixThrottleNotches--;
            trace('mix.throttle', `notches=${mixThrottleNotches} (released by harder)`);
          }

          // A session-local support request is not a proficiency assessment.
          // Keep the existing support throttle, but never rewrite the learner's
          // profile or label them a beginner because they asked for clarity.
          setNudge(buildSupportNudge(direction, { targetLanguage: langConfig.name, targetOnly: sessionTargetOnly }));
          trace('difficulty.support', `${direction}; session-local; stored proficiency unchanged`);
          await refreshInstructions(isCurrent);
          if (!isCurrent()) return;
        }

        if (trigger.type === 'goal_change' && trigger.value) {
          // The processor already identified a new task. Keep its actual
          // learner wording, not a competing older, more concrete TASK.
          const disposition = openRequests.apply({
            task: learnerTurn?.text || trigger.value,
            basisTurn: learnerTurn?.basisTurn ?? totalUserTurns,
            scope: plannerSignalScope,
            language,
          });
          if (disposition === 'stale') continue;
          // Retire an in-flight planner before any publication await: even a
          // same-turn snapshot may still contain the previous task.
          plannerRequestVersion++;
          setNudge(
            `The user wants to focus on: ${trigger.value}. Adjust your teaching to cover this topic.`,
          );
          await refreshInstructions(isCurrent);
          if (!isCurrent()) return;
          queuePlannerSignal('goal_changed', plannerSignalScope);
          void updatePlanNow('user_request').catch(() => {});
        }

        if (trigger.type === 'onboarding_signal') {
          try {
            // Documented fields only. A malformed or empty signal writes nothing and says so
            // (live 2026-12-10: value ":{" threw here and the learner's goal was lost).
            const data = parseOnboardingSignal(trigger);
            if (!data) {
              trace('onboarding.signal.ignored', `unusable value=${JSON.stringify(trigger.value ?? null).slice(0, 80)}`);
              continue;
            }
            const signalLang = targetLang;
            await saveOnboardingData(userId, signalLang, data);
            if (!isCurrent()) return;
            const savedText = JSON.stringify(data);
            trace('onboarding.signal.saved', savedText.substring(0, 120));
            console.log(`[Onboarding] Signal saved: ${savedText.substring(0, 80)}`);
            const signalState = await getOnboardingState(userId, signalLang);
            // Presentation only; never publish an old language's report after a switch.
            if (!isCurrent()) return;
            if (targetLang === signalLang) {
              onboardingState = signalState;
              // Reuse this language's evidence snapshot: inferLevel can write proficiency.
              teachingContext = {
                ...resolveTeachingContext({
                  languageCode: signalLang,
                  estimate: {
                    level: teachingContext.evidenceLevel,
                    confidence: teachingContext.evidenceConfidence,
                    source: teachingContext.source === 'manual' ? 'manual' : 'inferred',
                  },
                  onboarding: onboardingState,
                  preferredStart: teachingContext.source === 'preferred_start'
                    ? { languageCode: signalLang, level: teachingContext.level } : undefined,
                }),
                evidenceBasis: teachingContext.evidenceBasis,
              };
              userLevel = teachingContext.level;
              await refreshInstructions(isCurrent);
              if (!isCurrent()) return;
            }
          } catch (err) {
            console.warn('[Onboarding] Failed to save or refresh onboarding_signal:', err);
          }
        }

        if (trigger.type === 'session_feedback') {
          queuePlannerSignal('user_feedback', plannerSignalScope);
          // Signal-driven wrapup (§3): the only way into wrapup phase is
          // explicit evidence the user is done — never turn count alone.
          if (trigger.value === 'wants_to_end' && !forcedWrapup) {
            forcedWrapup = true;
            trace('session.wrapup.triggered', trigger.reason || 'wants_to_end');
            showRecap('wrapup');
            await refreshInstructions(isCurrent);
            if (!isCurrent()) return;
          }
        }

        // session_mode_change: explicit user intent for THIS session's
        // shape — outranks the frontier's computed state entirely (design
        // doc §10, same trust-the-user precedent as language_change).
        if (trigger.type === 'session_mode_change' && trigger.value) {
          const requested = trigger.value as SessionMode;
          if (requested === 'review' || requested === 'new' || requested === 'mixed') {
            sessionMode = requested;
            trace('session.mode_change', requested);
            const modeLine =
              requested === 'review'
                ? `The user asked to focus on review — work only with due/known words for now, no new material, until they say otherwise.`
                : requested === 'new'
                  ? `The user asked for new material — lead with new words for now, still weave in due words when they fit.`
                  : `The user asked to go back to normal pacing.`;
            setNudge(modeLine);
            await refreshInstructions(isCurrent);
            if (!isCurrent()) return;
          } else {
            console.warn(`[Trigger] session_mode_change: unrecognized value "${trigger.value}"`);
          }
        }

        // curriculum_advance: explicit user request to move on — no
        // coverage check at all, same trust-the-user precedent as
        // language_change above. See lib/curriculum.ts's skipActiveChunk.
        if (trigger.type === 'curriculum_advance') {
          const advancedChunkId = await skipActiveChunk(userId, targetLang).catch((err) => {
            console.error('[Trigger] curriculum_advance failed:', err);
            return null;
          });
          if (!isCurrent()) return;
          if (advancedChunkId) {
            trace('curriculum.advanced', `chunkId=${advancedChunkId} reason=user_request`);
            setNudge(
              `The user asked to move on from the current material — they said they know it or want to skip ahead. Honor it immediately, no pushback, and pick up the next topic naturally.`,
            );
            await refreshInstructions(isCurrent);
            if (!isCurrent()) return;
          }
        }

        // persona_update: user said "be more X" or similar — parse and apply
        if (trigger.type === 'persona_update' && trigger.value) {
          const personaPatch = parsePersonaRequest(trigger.value);
          if (personaPatch) {
            // Processor output is an inference, not an authenticated user setting.
            personaPatch.source = 'supervisor';
            await writePersona(userId, language, personaPatch);
            if (!isCurrent()) return;
            invalidateLearnerView(userId, targetLang);
            setNudge(
              `The user asked to adjust the teaching style: "${trigger.value}". Acknowledge briefly and adapt.`,
            );
            await refreshInstructions(isCurrent);
            if (!isCurrent()) return;
            trace('trigger.persona_update', JSON.stringify(personaPatch));
          }
        }
      }
    };

    const updatePlanNow = (reason: string): Promise<void> => {
      if (voiceSessionClosed || plannerAwaitingSettlement) {
        trace('planner.update.deferred', voiceSessionClosed ? 'session_closed' : 'operation_unsettled');
        return Promise.resolve();
      }
      if (plannerInFlight) {
        // A polling tick is not a newer intent. Otherwise requests slower
        // than PLAN_TICK_MS could be superseded forever without publishing.
        if (reason === 'timer' && plannerSignalSequence <= plannerFlightSignalHighWater)
          return plannerInFlight;
        if (reason !== 'timer') plannerRequestVersion++;
        if (!plannerQueuedReason || reason !== 'timer') plannerQueuedReason = reason;
        trace('planner.update.queued', `reason=${reason}`);
        return plannerInFlight;
      }
      plannerRequestVersion++;
      if (reason === 'user_request') plannerFailure = null;
      const runCycle = async (reason: string, version: number, queued: boolean) => {
        const owner = session.userData;
        const ownerId = userId;
        const language = targetLang;
        // Freeze the processor evidence before any preparation/model await.
        // A later completion must not change an already accepted decision.
        const recentAnalysis = lastProcessorRun?.structuredErrors
          ? structuredClone({
              errors: lastProcessorRun.structuredErrors,
              grammarHints: lastProcessorRun.grammarHints || [],
            })
          : undefined;
        const signalSnapshot = pendingSignals.slice();
        const basisTurn = totalUserTurns;
        plannerFlightSignalHighWater = plannerSignalSequence;
        const decisionId = ++plannerDecisionSequence;
        const receipt = {
          decisionId,
          ownerId,
          language,
          reason,
          signalIds: signalSnapshot.map((signal) => signal.id),
        };
        const pendingPublication = plannerPendingPublication;
        const resumePublication = pendingPublication && pendingPublication.owner === owner &&
          pendingPublication.ownerId === ownerId && pendingPublication.language === language;
        const signalKey = resumePublication ? pendingPublication.signalKey :
          `${language}:${signalSnapshot.map((signal) => signal.id).join(',')}`;
        const configuredTimeout = Number(process.env.PLAN_TIMEOUT_MS || 60_000);
        const timeoutMs = Number.isFinite(configuredTimeout)
          ? Math.max(10, Math.min(120_000, configuredTimeout))
          : 60_000;
        const deadline = Date.now() + timeoutMs;
        let timedOut = false;
        const abort = new AbortController();
        plannerAbort = abort;
        const isCurrent = () =>
          !timedOut &&
          !voiceSessionClosed &&
          owner === session.userData &&
          ownerId === userId &&
          language === targetLang &&
          version === plannerRequestVersion;
        const assertCurrent = () => {
          if (!isCurrent()) throw new Error('planner_superseded');
        };
        const owned = async <T,>(operation: () => Promise<T>): Promise<T> => {
          assertCurrent();
          const operationPromise = operation();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const result = await Promise.race([
              operationPromise,
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => {
                    timedOut = true;
                    // A timed-out dependency may ignore abort (notably DB writes).
                    // Keep the lane blocked until it settles; never overlap it or
                    // treat the timeout as proof that persistence was rolled back.
                    plannerAwaitingSettlement = operationPromise;
                    const settled = () => {
                      if (plannerAwaitingSettlement === operationPromise)
                        plannerAwaitingSettlement = null;
                    };
                    void operationPromise.then(settled, settled);
                    abort.abort();
                    reject(new Error('planner_timeout_outcome_unknown'));
                  },
                  Math.max(1, deadline - Date.now()),
                );
              }),
            ]);
            assertCurrent();
            return result;
          } finally {
            if (timer) clearTimeout(timer);
          }
        };
        try {
          assertCurrent();
          const now = Date.now();
          trace('planner.update.start', JSON.stringify(receipt));
          if (
            plannerFailure?.owner === owner &&
            plannerFailure.key === signalKey &&
            (now < plannerFailure.nextAt ||
              (plannerFailure.attempts >= 2 && plannerSignalSequence <= plannerFailure.signalHighWater))
          ) {
            trace(
              'planner.update.deferred',
              plannerFailure.attempts >= 2
                ? 'retry_exhausted; explicit retry available'
                : 'retry_backoff',
            );
            return;
          }
          const cooldownMs = Number(process.env.PLAN_COOLDOWN_MS || 30_000);
          if (!queued && lastPlanAt && now - lastPlanAt < cooldownMs && reason !== 'user_request') {
            trace('planner.update.skipped', `reason=${reason} cooldownMs=${cooldownMs}`);
            return;
          }

          if (resumePublication) {
            await pendingPublication.publish(assertCurrent, owned, isCurrent);
            return;
          }

          // Refresh DB cache if stale (older than 60s) or on session start
          if (!cachedDbContext || reason === 'session_start' || now - dbContextAt > 60_000 ||
              plannerCacheRevision !== plannerContextRevision || plannerCacheOwner !== owner || plannerCacheLanguage !== language) {
            if (await owned(() => refreshDbContext(isCurrent)) === false) throw new Error('planner_cache_superseded');
          }

          const recentHistory = currentBridgeTranscript() || history.getContext();
          const dbContext = cachedDbContext;

          // Skip LLM call on session_start if there's no vocab to plan from.
          if (reason === 'session_start' && !dbContext.trim()) {
            setNudge(`${formatTeachingContext(teachingContext)} Follow their current topic.`);
            lastPlanAt = now;
            trace('planner.update.skipped', 'reason=no_vocab');
            await owned(() => refreshInstructions(isCurrent));
            return;
          }

          // Preparation stays read-only. Goal maintenance runs only after
          // final validation, through the retained accepted-decision checkpoint.
          const goalNote = await owned(() => readPlannerGoalContext(ownerId, language, isCurrent));
          trace(
            'planner.goals.disposition',
            'read_only_preparation; maintenance_after_valid_final',
          );

          const notes = cachedNotes;
          const recentSessions = cachedSessions;

          const plannerUrl =
            process.env.SUPERVISOR_PLANNER_LLM_URL ||
            process.env.SUPERVISOR_LLM_URL ||
            process.env.LOCAL_LLM_URL ||
            'http://localhost:8082/v1';
          const plannerModel =
            process.env.SUPERVISOR_PLANNER_LLM_MODEL ||
            process.env.SUPERVISOR_LLM_MODEL ||
            process.env.LOCAL_LLM_MODEL ||
            'gemma4-26b';
          const plannerKey =
            process.env.SUPERVISOR_PLANNER_LLM_KEY ||
            process.env.SUPERVISOR_LLM_KEY ||
            process.env.LOCAL_LLM_KEY ||
            '';

          const systemPrompt = plannerSystemPrompt();

          // Planner is text-only by design (see role→model contract, spec §11) —
          // it reads pre-aggregated text (DB state, engagement trends, history),
          // it doesn't need audio itself.
          const previousNudgeAgeTurns =
            nudgeIssuedAtTurn !== null ? totalUserTurns - nudgeIssuedAtTurn : null;
          // Cheap: readLearnerView has its own 10s TTL cache, so this is not an
          // extra DB round-trip on every planner cycle.
          const plannerView = await owned(() => readLearnerView(ownerId, language));
          const userPrompt = buildPlannerPrompt({
            targetLanguage: langConfig.name,
            teachingContext,
            dbContext,
            preferences: buildPersonaBlock(plannerView.persona),
            goalNote,
            recentHistory,
            previousNudge: supervisorNudge || null,
            previousNudgeAgeTurns,
            runningSummary,
            openRequest: openRequests.read({ scope: owner, language, turn: totalUserTurns }),
            reason,
            signals: signalSnapshot.map((signal) => signal.value),
            notes,
            recentSessions,
            engagement: {
              turnLengthTrend: computeTurnLengthTrend(),
              pacing: computeEngagement(),
              errorTrend: computeErrorTrend(),
            },
            curriculum: plannerView.activeChunk
              ? {
                  sourceTitle: plannerView.activeChunk.sourceTitle,
                  chunkTitle: plannerView.activeChunk.chunkTitle,
                  ord: plannerView.activeChunk.ord,
                  totalChunks: plannerView.activeChunk.totalChunks,
                  coverage: plannerView.activeChunk.coverage,
                  // Interpolated directly into the planner prompt (supervisor.ts) —
                  // fall back rather than let a literal "null" show up in-prompt
                  // for the rare case distillation hasn't finished/failed yet.
                  summary: plannerView.activeChunk.summary ?? '(not yet analyzed)',
                  nextChunk: plannerView.activeChunk.nextChunk
                    ? {
                        title: plannerView.activeChunk.nextChunk.title,
                        summary: plannerView.activeChunk.nextChunk.summary ?? '(not yet analyzed)',
                      }
                    : null,
                }
              : null,
          });
          const plannerMessages: any[] = [{ role: 'user', content: userPrompt }];

          console.log(`[Planner] mode=text model=${plannerModel} url=${plannerUrl}`);

          // 2026-06-25: planner now text-only. 300 tokens is plenty for
          // NUDGE + SUMMARY (2-3 short sentences).
          // 2026-09-04: all analysis jobs on K2 (:8889) now. K2 exposes thinking
          // depth via chat_template_kwargs.reasoning_effort (high|medium|low);
          // the planner is background (not on any turn budget) so it gets full
          // 'high' thinking. The kwarg only rides K2/local requests — if the
          // planner is ever pointed back at OpenRouter, it goes out bare.
          const plannerEffort = process.env.SUPERVISOR_PLANNER_REASONING_EFFORT || 'high';
          const plannerIsLocal = plannerUrl.includes('localhost') || plannerUrl.includes('127.0.0.1');
          // 2026-11-15: status is checked before the body is parsed, and a
          // non-2xx carries a redacted typed cause (e.g. OpenRouter
          // limit_source=openrouter_credits) — see llm/planner-request.ts.
          // Same url/model/key/payload as before; no fallback route here.
          const data = (await owned(() =>
            postPlannerCompletion(
              { url: plannerUrl, model: plannerModel, key: plannerKey, source: plannerIsLocal ? 'local' : 'cloud' },
              {
                model: plannerModel,
                messages: [{ role: 'system', content: systemPrompt }, ...plannerMessages],
                temperature: 0.2,
                max_tokens: 2000,
                // K2 thinking dial. High effort hides its <ifm|think> block as
                // reasoning_content (or burns it as EOS) — content stays clean.
                ...(plannerIsLocal
                  ? { chat_template_kwargs: { reasoning_effort: plannerEffort } }
                  : {}),
              },
              abort.signal,
            ),
          )) as any;
          if (!isCurrent()) {
            trace(
              'planner.update.superseded',
              JSON.stringify({ ...receipt, disposition: 'superseded', work: 'retained' }),
            );
            return;
          }
          const msg = data.choices?.[0]?.message;
          // Only final content is actionable. Never inspect or publish private reasoning.
          const content = typeof msg?.content === 'string' ? msg.content.trim() : '';
          if (!content) {
            trace('planner.output.rejected', 'empty_final; work retained');
            throw new Error('empty_final');
          }

          // Strict NUDGE/SUMMARY/TASK/NOTE/PERSONA/CURRICULUM contract, see
          // lib/planner-final.ts. Only final content is parsed, never reasoning.
          const parsedFinal = parsePlannerFinal(content);
          if (!parsedFinal.ok) {
            trace('planner.output.rejected', 'invalid_final; work retained');
            throw new Error('invalid_final');
          }
          const { actions, task: parsedTask } = parsedFinal;
          const parsedNudge = parsedFinal.nudge;
          const parsedSummary = parsedFinal.summary;

          // Retain the validated decision, including unexecuted later actions.
          // Record successful returns before ownership fencing: a superseded
          // continuation does not undo a database mutation that already returned.
          const completedEffects = new Map<string, unknown>();
          const uncertainEffects = new Set<string>();
          const maintenanceCheckpoint = { completed: new Map<number, unknown>(), uncertain: new Set<number>() };
          const publication = { owner, ownerId, language, signalKey, publish: async (
            assertCurrent: () => void,
            owned: <T>(operation: () => Promise<T>) => Promise<T>,
            isCurrent: () => boolean,
          ) => {
            const effect = async <T,>(key: string, operation: () => Promise<T>): Promise<T> => {
              assertCurrent();
              if (completedEffects.has(key)) return completedEffects.get(key) as T;
              if (uncertainEffects.has(key)) throw new Error('planner_effect_outcome_unknown');
              uncertainEffects.add(key);
              return owned(async () => {
                let result: T;
                try {
                  result = await operation();
                } catch (error) {
                  // Rejection cannot prove that persistence did not commit. Keep
                  // this decision blocked for reconciliation rather than replay it.
                  throw new Error(`planner_effect_outcome_unknown: ${String(error)}`);
                }
                completedEffects.set(key, result);
                uncertainEffects.delete(key);
                plannerContextRevision++;
                return result;
              });
            };
            if (!completedEffects.has('goal_maintenance')) {
              if (uncertainEffects.has('goal_maintenance')) throw new Error('planner_effect_outcome_unknown: goal_maintenance');
              await owned(async () => {
                const outcome = await ContextManager.maintainPlannerGoals(
                  ownerId, recentAnalysis, { language, isCurrent }, maintenanceCheckpoint,
                );
                // Only completed maintenance may advance this decision. Each
                // returned read/write is journaled by the helper before fencing.
                if (outcome.disposition !== 'completed') {
                  if (outcome.disposition === 'outcome_unknown') uncertainEffects.add('goal_maintenance');
                  throw new Error(outcome.disposition === 'outcome_unknown'
                    ? 'planner_effect_outcome_unknown: goal_maintenance'
                    : `planner_goal_${outcome.disposition}`);
                }
                completedEffects.set('goal_maintenance', outcome);
                plannerContextRevision++;
              });
            }
            {
              for (const [lineIndex, action] of actions.entries()) {
                const m = action.note;
                if (m) {
                  const category = m[1]!;
                  const noteText = m[2]!;
                  const noteId = await effect(`note:${lineIndex}`, () =>
                    ContextManager.writeNote(ownerId, category, noteText, 'observed'),
                  );
                  if (!noteId) {
                    // The API does not distinguish duplicate from invalid. Do not
                    // invent a success receipt or promote a rejected observation.
                    trace(
                      'planner.note.not_written',
                      `category=${category} disposition=duplicate_or_invalid`,
                    );
                    continue;
                  }
                  trace('planner.note.written', `id=${noteId} category=${category}`);

                  // NOTE[preference] also feeds into persona — parse it as a natural-language request
                  if (category === 'preference') {
                    const personaPatch = parsePersonaRequest(noteText);
                    if (personaPatch) {
                      personaPatch.source = 'supervisor';
                      await effect(`preference:${lineIndex}`, () => writePersona(ownerId, language, personaPatch));
                      invalidateLearnerView(ownerId, language);
                      trace('planner.persona.updated', JSON.stringify(personaPatch));
                    }
                  }
                }

                // CURRICULUM: planner-suggested skip/revisit — only "skip" is
                // wired (calls the same skipActiveChunk write path the
                // curriculum_advance voice trigger uses). "revisit" would mean
                // reactivating a DONE chunk, which no write path supports yet —
                // logged, not silently dropped, so a real ask for it is visible.
                const cm = action.curriculum;
                if (cm) {
                  const action = cm[1]!.toLowerCase();
                  if (action === 'skip') {
                    const chunkId = await effect(`curriculum:${lineIndex}`, () => skipActiveChunk(ownerId, language));
                    if (chunkId)
                      trace('curriculum.advanced', `chunkId=${chunkId} reason=planner_suggested`);
                  } else {
                    console.warn(
                      `[Planner] CURRICULUM: revisit requested — not yet implemented (no write path to reactivate a done chunk).`,
                    );
                  }
                }

                // PERSONA: direct structured patch from supervisor
                const patch = action.persona;
                if (patch) {
                  if (Object.keys(patch).length) {
                    // Persistence failure is not a parse failure; retain work.
                    await effect(`persona:${lineIndex}`, () =>
                      writePersona(ownerId, language, { ...patch, source: 'supervisor' }),
                    );
                    invalidateLearnerView(ownerId, language);
                    trace(
                      'planner.persona.patched',
                      JSON.stringify({ ...receipt, disposition: 'write_returned', layer: 'inferred' }),
                    );
                  }
                }
              }
            }

            // Read committed state before accepting the summary/prompt. Failed
            // readback retries reads without repeating saved actions.
            if (await owned(() => refreshDbContext(isCurrent)) === false) throw new Error('planner_cache_superseded');
            assertCurrent();
            // Only bump the nudge's issue-turn when it actually changed — an
            // unchanged nudge keeps aging toward its TTL (§5).
            if (parsedNudge) {
              setNudge(parsedNudge);
            } else if (!supervisorNudge) {
              setNudge('Continue the conversation naturally.');
            }
            runningSummary = parsedSummary || runningSummary;
            const requestDisposition = openRequests.apply({ task: parsedTask, basisTurn, scope: owner, language });
            if (requestDisposition !== 'unchanged') {
              trace('planner.request', JSON.stringify({ decisionId, basisTurn, disposition: requestDisposition }));
            }

            lastPlannerRun = {
              at: now,
              reason,
              rawPrompt: systemPrompt + '\n\n' + userPrompt,
              rawResponse: content,
            };
            addSubagentChat('Planner (Supervisor)', systemPrompt + '\n\n' + userPrompt, content);

            writeRuntimeStateSoon();

            // Emit structured planner events for dashboard
            emitEvent('planner.nudge', {
              ...receipt,
              nudge: supervisorNudge,
              disposition: 'local_guidance',
              providerDelivery: 'not_verified',
            });
            emitEvent('planner.raw', {
              ...receipt,
              responseChannel: 'final',
              prompt: (systemPrompt + '\n\n' + userPrompt).substring(0, 4000),
              response: content.substring(0, 4000),
            });

            if (await owned(() => refreshInstructions(isCurrent)) === false) throw new Error('planner_publication_superseded');
            lastPlanAt = Date.now();
            const consumedIds = new Set(signalSnapshot.map((signal) => signal.id));
            for (let i = pendingSignals.length - 1; i >= 0; i--) {
              if (consumedIds.has(pendingSignals[i]!.id)) {
                trace(
                  'planner.signal.disposition',
                  JSON.stringify({ ...pendingSignals[i], decisionId, disposition: 'consumed' }),
                );
                pendingSignals.splice(i, 1);
              }
            }
            plannerFailure = null;
            trace(
              'planner.update.done',
              JSON.stringify({
                ...receipt,
                disposition: 'local_guidance_accepted',
                providerDelivery: 'not_verified',
              }),
            );
            if (plannerPendingPublication === publication) plannerPendingPublication = null;
          } };
          plannerPendingPublication = publication;
          await publication.publish(assertCurrent, owned, isCurrent);
        } catch (planErr) {
          if (!timedOut && !isCurrent()) {
            trace(
              'planner.update.superseded',
              JSON.stringify({ ...receipt, disposition: 'superseded', work: 'retained' }),
            );
            return;
          }
          const attempts =
            plannerFailure?.owner === owner && plannerFailure.key === signalKey
              ? plannerFailure.attempts + 1
              : 1;
          const failureDisposition = plannerFailureDisposition(planErr, {
            timedOut,
            attempts,
            now: Date.now(),
            pauseMs: defaultProviderPauseMs(),
          });
          plannerFailure = { owner, key: signalKey, attempts, nextAt: failureDisposition.nextAt, signalHighWater: plannerFlightSignalHighWater };
          if (failureDisposition.providerFailure) {
            trace('planner.provider.failure', formatProviderFailure(failureDisposition.providerFailure));
          }
          trace(
            'planner.update.disposition',
            JSON.stringify({
              disposition: failureDisposition.disposition,
              ...receipt,
              attempts,
            }),
          );
          console.warn(`[Planner] updatePlanNow failed: ${String(planErr).substring(0, 120)}`);
          trace('planner.update.error', String(planErr));
        } finally {
          if (plannerAbort === abort) plannerAbort = null;
        }
      };
      // One active cycle plus one coalesced rerun per kick. Further demand
      // stays queued for the timer; a busy producer cannot create a retry spin.
      plannerInFlight = (async () => {
        let nextReason = reason;
        for (let pass = 0; pass < 2; pass++) {
          plannerQueuedReason = null;
          await runCycle(nextReason, plannerRequestVersion, pass > 0);
          if (!plannerQueuedReason || plannerAwaitingSettlement || voiceSessionClosed) break;
          nextReason = plannerQueuedReason;
        }
      })().finally(() => {
        plannerInFlight = null;
      });
      return plannerInFlight;
    };

    // Timer: replan at regular intervals or when signals accumulate
    const PLAN_TICK_MS = Number(process.env.PLAN_TICK_MS || 30_000);
    const planTimer = setInterval(() => {
      // Bridge mode: the planner is woken by the decision model, by the
      // summary refresh and by explicit events, not by every learner turn.
      const signalWakes = process.env.LINGLANG_BRIDGE === '1'
        ? pendingSignals.some((signal) => !/^(?:learner_turn:|processor_analysis$|srs_updated$)/.test(signal.value))
        : pendingSignals.length > 0;
      if (signalWakes || plannerQueuedReason || !lastPlanAt) {
        updatePlanNow('timer').catch(() => {});
      }
    }, PLAN_TICK_MS);

    // Generate an initial plan in the background — NOT awaited. Desired
    // flow: the conversation agent greets immediately with a simple,
    // low-latency opener; the planner pulls last-session context
    // concurrently; once it lands, the next refreshInstructions() (already
    // wired into updatePlanNow) picks up "Current angle" for the *next*
    // turn. Blocking the greeting on an LLM round-trip added latency for
    // no real benefit now that the conversation agent isn't trying to
    // synthesize continuity itself (see computeOpeningLine).
    updatePlanNow('session_start').catch(() => {});

    await refreshInstructions();

    // === PROCESSOR (DB population) ===
    // Batch ingestion: run the processor every N user turns and feed it the last N turns.
    const PROCESSOR_TURN_INTERVAL = Number(process.env.PROCESSOR_TURN_INTERVAL || 1);
    const pendingUserTurns: string[] = [];
    const transcriptDeduplicator = new TranscriptDeduplicator();

    // === REALTIME UTTERANCE SEGMENTATION (2026-09-09) ===
    // A realtime (S2S) session has no STT node and no VAD end-of-utterance:
    // the plugin streams cumulative input transcription per *generation*, and
    // one generation can span several learner utterances (speak → model starts
    // → barge in → speak again). Feeding that blob straight through merged
    // unrelated turns into 200-word "user" bubbles. Segment it into real
    // utterances from the session's own speaking/listening transitions and
    // re-enter the handler once per span — see lib/realtime-utterances.ts.
    // The audio tap restores the PCM the STT node used to provide (playback +
    // duration context); kill switch: LINGLANG_REALTIME_AUDIO_TAP=0.
    const rtAudioTap =
      isNativeRealtime && process.env.LINGLANG_REALTIME_AUDIO_TAP !== '0'
        ? new UserAudioTap(ctx.room)
        : null;
    let rtAudioEvidenceStart = Date.now();
        // Canonical learner evidence is independent ASR unless a worker explicitly
        // selects LINGLANG_GEMINI_TRANSCRIPTION_SOURCE=native (demo/trial). The
        // model name no longer implies the trial: stable's cwd .env.local sets
        // gemini-3.8-live, which silently routed every call to native text
        // (learner, 2026-11-29). Gemini still hears the audio and drives replies.
        // Intake calls (inOnboarding) never use native captions even when native is selected: those
    // words seed a new learner's profile and Gemini's captions of unfamiliar accents were junk
    // ("Hanko de Musli" for an English sentence). LINGLANG_ONBOARDING_NATIVE_STT=1 allows them.
    const useGeminiInputTranscription = isGemini &&
      !(inOnboarding && process.env.LINGLANG_ONBOARDING_NATIVE_STT !== '1') &&
      process.env.LINGLANG_GEMINI_TRANSCRIPTION_SOURCE === 'native';
    trace('rt.transcription.source', useGeminiInputTranscription
      ? 'gemini-live-input-transcription' : 'independent');
    if (isNativeRealtime && !independentSpeechSupported(langConfig.code)) {
      trace('rt.independent_stt.unavailable', `language=${langConfig.code} reason=unsupported-language learning=text-fallback`);
    }
    // Gemini's own caption stays on screen until the independent transcript of
    // the same speech replaces it in place. Turns independent STT drops keep
    // the caption (unverified, never graded) instead of vanishing.
    const rtCaptions = new ProvisionalCaptions();
    const transcriptSummary = new TranscriptSummary();
    // Learner record, part 1: keep each learner speech span so the after-call
    // review can re-hear turns whose two transcripts disagree. Off unless
    // LINGLANG_CALL_AUDIO_DIR is set; never for demo visitors.
    const keepLearnerAudio = (meta: AudioSpanMeta) => {
      if (isDemoSession) return;
      const uri = audioPayloadRegistry.get(meta.audioId)?.uri;
      if (!uri) return;
      // Keyed by the archive's session id, which is how the review finds a call.
      saveAudioSpan(evidenceSessionId, meta, uri).catch((err) =>
        trace('call_audio.save_failed', String(err).slice(0, 120)),
      );
    };
    const rtIndependentStt =
      isNativeRealtime && !useGeminiInputTranscription && rtAudioTap && independentSpeechSupported(langConfig.code) && process.env.LINGLANG_REALTIME_INDEPENDENT_STT !== '0'
        ? new RealtimeIndependentStt({
            languageCode: langConfig.code,
            // Beta-release scoping (ported via frontier 3c7773a): audio belongs
            // to the language/owner it was spoken under, and its evidence is
            // judged against the history snapshot from when it was spoken.
            getLanguageCode: () => langConfig.code,
            captureContext: (phase) => ({
              timelineTurn: phase === 'speech' ? timeline.begin('asr.segment') : undefined,
              scope: session.userData,
              language: langConfig.code,
              history: history.snapshotContext(),
              selection: activeSrsSelection,
            }),
            isContextCurrent: (context) => {
              const captured = context as { scope: typeof session.userData; language: string };
              return !voiceSessionClosed && captured.scope === session.userData
                && captured.language === langConfig.code && independentSpeechSupported(langConfig.code);
            },
            isContextOwned: (context) => {
              const captured = context as { scope: typeof session.userData; language: string };
              return captured.scope === session.userData && captured.language === langConfig.code;
            },
            // Explicit variant request budget also bounds waiting behind one
            // request. A fixed 5s queue expiry discarded every waiting turn
            // during a valid 30s HTTP attempt. Total enqueue-to-evidence age
            // stays unchanged; waiting consumes the next request's budget.
            // Absent selector retains common defaults; HTTP timeout stays separate.
            ...(process.env.LINGLANG_INDEPENDENT_STT_TIMEOUT_MS ? {
              sttTimeoutMs: getQwen3ASRTimeoutMs(process.env.LINGLANG_INDEPENDENT_STT_TIMEOUT_MS),
              maxQueueAgeMs: Math.max(5_000, getQwen3ASRTimeoutMs(process.env.LINGLANG_INDEPENDENT_STT_TIMEOUT_MS)),
              maxEvidenceAgeMs: getQwen3ASRTimeoutMs(process.env.LINGLANG_INDEPENDENT_STT_TIMEOUT_MS) + 5_000,
            } : {}),
            registerAudio: registerUserAudioSpan,
            getAudioUri: (audioId) => audioPayloadRegistry.get(audioId)?.uri,
            transcribe: (audioUri, languageCode, signal) =>
              transcribeAudioWithQwen3ASR(audioUri, languageCode, {
                signal,
                throwOnError: true,
                nativeLangCode: user.nativeLanguage || 'en',
              }),
            trace,
            onTranscript: (u) => {
              trace(
                'rt.independent_stt.turn',
                `dur=${u.durationSec}s audio=${u.audio.audioId}`,
              );
              const [captionId, ...mergedCaptions] = rtCaptions.claim(u.startedAt, u.endedAt, Date.now());
              for (const id of mergedCaptions) {
                transcriptSummary.record('merged-into-independent-stt');
                emitEvent('user.transcript.rejected', {
                  itemId: id,
                  reason: 'merged-into-independent-stt',
                  source: 'gemini-live-input-transcription',
                });
              }
              // Take over the caption's bubble and archive turn so its words are
              // replaced in place rather than duplicated by a second bubble.
              const span = captionId ? { ...u, itemId: captionId, singleCaptionClaim: mergedCaptions.length === 0 } : u;
              if (captionId) {
                trace('rt.caption.replaced', `caption=${captionId} audio=${u.audio.audioId} merged=${mergedCaptions.length}`);
              }
              keepLearnerAudio({
                audioId: u.audio.audioId, turnId: captionId ?? null, startedAt: u.startedAt, endedAt: u.endedAt,
                durationSec: u.durationSec, sttText: u.text, rejection: null,
              });
              return userInputTranscribedHandler({
                transcript: u.text,
                isFinal: true,
                itemId: span.itemId,
                __rt: span,
                __canonicalSource: u.source,
                __ingressContext: u.context,
              });
            },
            onReject: (rejection, context) => {
              timeline.mark('asr.rejected', (context as { timelineTurn?: number })?.timelineTurn ?? 0, { reason: rejection.reason });
              transcriptSummary.record(rejection.reason);
              // Already traced by the queue; never archive an old scope's
              // rejection under the current session language.
              if (rejection.reason === 'scope-retired') return;
              const itemId = rejection.itemId ?? rejection.audioId ?? crypto.randomUUID();
              if (rejection.audioId) {
                keepLearnerAudio({
                  audioId: rejection.audioId, turnId: null, startedAt: rejection.startedAt ?? 0, endedAt: rejection.endedAt ?? 0,
                  durationSec: rejection.durationSec ?? 0, sttText: null, rejection: rejection.reason,
                });
              }
              emitEvent('user.transcript.rejected', {
                itemId,
                reason: rejection.reason,
                source: 'qwen3-asr-openrouter',
              });
              // Dashboard events are durable. Never follow a rejection with a preview.
              void archiveTurn({
                role: 'learner',
                turnId: String(itemId),
                text: `[independent STT skipped: ${rejection.reason}]`,
                status: 'rejected',
                reason: rejection.detail
                  ? `${rejection.stage}:${rejection.reason} ${rejection.detail}`
                  : `${rejection.stage}:${rejection.reason}`,
                interrupted: null,
                source: 'qwen3-asr-openrouter',
              });
            },
          })
        : null;
    const removeRtIndependentFrameListener = rtIndependentStt
      ? rtAudioTap?.addFrameListener((ev) => rtIndependentStt.pushFrame(ev.frame, ev.t))
      : undefined;
    let rtRealtimeCleanupStarted = false;
    const cleanupRealtimeAudio = (reason: string) => {
      if (rtRealtimeCleanupStarted) return;
      rtRealtimeCleanupStarted = true;
      removeRtIndependentFrameListener?.();
      const closePromise = rtIndependentStt?.close(reason, { drainMs: 0 }) ?? Promise.resolve();
      void closePromise.finally(() => {
        // Queue close reports pending and in-flight drops before settling. No room/user IDs.
        console.log('[TranscriptSummary] ' + JSON.stringify(transcriptSummary.snapshot()));
        timeline.mark('worker.cleanup', 0);
        rtAudioTap?.stop();
        trace('rt.audio_tap.stopped', reason);
      });
    };
    if (rtAudioTap) {
      rtAudioTap.start();
      trace(
        'rt.audio_tap.started',
        `independentStt=${rtIndependentStt ? 'qwen3-asr-openrouter' : 'off'}`,
      );
    }
    let rtNativeTranscriptQueue = Promise.resolve();
    const rtTracker = isNativeRealtime
      ? new RealtimeUtteranceTracker({
          audioTap: null,
          registerAudio: null,
          onUtterance: (u) => {
            if (useGeminiInputTranscription || !independentSpeechSupported(langConfig.code)) {
              if (rtRealtimeCleanupStarted) return;
              const transcriptOwner = session.userData;
              const transcriptLanguage = langConfig.code;
              const ingressContext = {
                timelineTurn: timeline.begin('asr.native'),
                history: history.snapshotContext(),
                selection: activeSrsSelection,
              };
              const transcriptSource = isQwenRealtime
                ? 'qwen-realtime-input-transcription' : 'gemini-live-input-transcription';
              // Capture each final's evidence before queued archival can delay it.
              const evidenceEnd = Date.now();
              const guardEvidence = rtAudioTap ? {
                nearbyPeak: rtAudioTap.peakIn(rtAudioEvidenceStart, evidenceEnd),
                tapHealthy: rtAudioTap.hasSeenSpeech,
                tutorText: history.getRecentTutorText(),
              } : undefined;
              rtAudioEvidenceStart = evidenceEnd;
              // Serialize canonical ingestion, not provider speech. Do not claim
              // acoustic timing from the tracker's text-arrival spans.
              rtNativeTranscriptQueue = rtNativeTranscriptQueue.then(async () => {
                if (rtRealtimeCleanupStarted || transcriptOwner !== session.userData || transcriptLanguage !== langConfig.code) return;
                trace('rt.native_text.turn', `item=${u.itemId} language=${transcriptLanguage} source=${transcriptSource} modality=text`);
                await userInputTranscribedHandler({
                  transcript: u.text,
                  isFinal: true,
                  itemId: u.itemId,
                  __ingressContext: ingressContext,
                  __rt: { ...u, latencySec: null, durationSec: undefined, audio: null, guardEvidence },
                  __canonicalSource: transcriptSource,
                });
              }).catch(() => trace('rt.gemini_native.failed', 'canonical ingestion failed'));
              return;
            }
            const source = isQwenRealtime
              ? 'qwen-realtime-input-transcription'
              : 'gemini-live-input-transcription';
            transcriptSummary.record(isQwenRealtime ? 'raw-qwen' : 'raw-gemini');
            trace(
              isQwenRealtime ? 'rt.qwen_raw_utterance' : 'rt.gemini_raw_utterance',
              `reason=${u.reason} dur=${u.durationSec}s`,
              isQwenRealtime ? undefined : `text=${JSON.stringify(u.text.slice(0, 140))}`,
            );
            // Partials streamed on the base generation id; keep that bubble as an
            // unverified caption until independent STT replaces it, unless the
            // independent transcript of this speech already landed.
            const captionId = u.itemId.split('#')[0] || u.itemId;
            const keepCaption = !isQwenRealtime && !!rtIndependentStt && rtCaptions.offer(
              captionId, Date.now(), u.text, (itemId) => {
                transcriptSummary.record('merged-into-native-caption');
                emitEvent('user.transcript.rejected', {
                  itemId, reason: 'merged-into-native-caption', source: 'qwen3-asr-openrouter',
                });
              },
            );
            if (keepCaption) {
              emitEvent('user.transcript.partial', { text: u.text, itemId: captionId, source, verified: false });
            } else {
              emitEvent('user.transcript.rejected', {
                itemId: captionId,
                reason: isQwenRealtime ? 'raw-qwen-not-canonical' : 'raw-gemini-not-canonical',
                source,
              });
            }
            void archiveTurn({
              role: 'learner',
              turnId: captionId,
              text: u.text,
              status: 'rejected',
              provisionalCaption: keepCaption,
              reason: `Live ${isQwenRealtime ? 'Qwen' : 'Gemini'} caption, never graded; shown until the independent Qwen3-ASR transcript of the same speech replaces it.`,
              interrupted: null,
              source,
            });
          },
        })
      : null;
    if (rtTracker) {
      session.on(voice.AgentSessionEventTypes.UserStateChanged, (ev: any) =>
        rtTracker.onUserState(ev.newState),
      );
      session.on(voice.AgentSessionEventTypes.AgentStateChanged, (ev: any) =>
        rtTracker.onAgentState(ev.newState),
      );
      ctx.room.once('disconnected', () => rtTracker.stop());
      rtTracker.start();
      trace(
        'rt.tracker.ready',
        `audioTap=${rtAudioTap ? 'on' : 'off'} independentStt=${rtIndependentStt ? 'qwen3-asr-openrouter' : 'off'}`,
      );
    }

    // === STRAY-GENERATION GUARD (2026-09-09) ===
    // gemini-3.1-flash-live-preview sometimes emits a second model turn for one
    // input — greeting split in two, or an extra unprompted question ~1-6s
    // after the previous turn. The SDK hands us the SpeechHandle before it is
    // authorized, so interrupting it there drops the audio and the transcript
    // bubble. See lib/stray-generation-guard.ts for the evidence and the
    // discriminator. Realtime only — the cascaded path creates handles per
    // pipeline step and must never be cancelled this way.
    const strayGuard =
      isNativeRealtime && !isQwenRealtime
        ? new StrayGenerationGuard({ forceCancel: process.env.LINGLANG_STRAY_GUARD_FORCE === '1' })
        : null;
    if (strayGuard && rtAudioTap) {
      // Earliest possible "the learner is speaking" signal (beats Gemini's own
      // transcription by hundreds of ms, and survives its transcription drops).
      rtAudioTap.onSpeechEnergy = () => strayGuard.noteLearnerSpeech();
    }

    const commitPttAfterFinalTranscript = () => {
      // PTT: commit when the turn is actually over. In realtime mode this can
      // be Gemini's own final input-transcription lifecycle; in cascaded mode
      // it is the STT final. Learning uses the selected canonical transcript source.
      // A provider lifecycle final is not necessarily accepted canonical text.
      // Keep the timeout until the canonical handler drains its held buffer.
      if (pttSegmentTexts.length > 0) return;
      if (!pttHeld && (pttCommitPending || (!isQwenRealtime && pttMode === 'ptt'))) {
        const reason = pttCommitPending
          ? 'final transcript arrived'
          : 'strand recovery — manual mode, no hold in progress';
        pttCommitPending = false;
        if (pttCommitTimer) {
          clearTimeout(pttCommitTimer);
          pttCommitTimer = null;
        }
        trace('ptt.commit', reason);
        try {
          if (isNativeRealtime) {
            trace('ptt.commit.provider_only', 'Realtime audio was already committed; ASR is evidence only');
          } else {
            session.commitUserTurn();
          }
        } catch (err) {
          console.warn('[PTT] commitUserTurn failed:', String(err).slice(0, 100));
        }
      }
    };

    const processorTasks = new BackgroundTasks(2, 8);
    const userInputTranscribedHandler = async (ev: any) => {
      const plannerSignalScope = session.userData;
      const processorIdentity = {
        targetIso: targetLang,
        targetLanguage: langConfig.name,
        nativeLanguage: usersNativeLanguage,
        nativeIso: user.nativeLanguage || 'en',
        provenance: inOnboarding ? 'probe' as const : 'conversation' as const,
      };
      const isInputCurrent = () => !voiceSessionClosed && plannerSignalScope === session.userData
        && processorIdentity.targetIso === targetLang;
      if (!isInputCurrent()) return;
      trace(
        'session.user_input_transcribed',
        `final=${!!ev.isFinal}`,
      );
      if (!ev.isFinal) return;

      const transcription = ev.transcript || ev.text || '';
      if (!transcription) return;

      // Detect audio transcripts from GemmaAudioSTT. The STT emits
      // `[audio key=<id> dur=<n>s] <transcript>` (transcript may be absent
      // if the transcription call failed — placeholder-only fallback) and
      // stashes the real audio URI in audioPayloadRegistry. We pull the URI
      // here so the Processor and Planner can analyze pronunciation.
      const audioKeyMatch = transcription.match(
        /^\[audio key=([A-Za-z0-9]+)(?: dur=([0-9.]+)s)?\](?:\s+([\s\S]+))?$/,
      );
      const inlineTranscript = audioKeyMatch?.[3]?.trim() || undefined;
      let audioAttachment: AudioAttachment | undefined;
      // Realtime sessions have no STT node, so the placeholder path above
      // never fires there. The segmenter's audio tap already registered the
      // PCM for this span — attach it the same way the STT placeholder does,
      // so playback and the duration-based guards keep working.
      const rtSpan = (ev as any).__rt as
        | {
            singleCaptionClaim?: boolean;
            itemId?: string;
            latencySec?: number | null;
            durationSec?: number;
            startedAt?: number;
            endedAt?: number;
            audio?: { audioId: string; durationSec: number; rms?: number; peak?: number } | null;
            source?: string;
            guardEvidence?: {
              nearbyPeak: number | null;
              tapHealthy: boolean;
              tutorText: string;
            };
          }
        | undefined;
      const canonicalSource = (ev as any).__canonicalSource as string | undefined;
      const isIndependentRealtime = canonicalSource === 'qwen3-asr-openrouter';
      const isCanonicalRealtime = isIndependentRealtime ||
        ((useGeminiInputTranscription || (isNativeRealtime && !independentSpeechSupported(langConfig.code))) &&
          canonicalSource === (isQwenRealtime ? 'qwen-realtime-input-transcription' : 'gemini-live-input-transcription'));
      if (isCanonicalRealtime && rtRealtimeCleanupStarted) return;
      const timelineTurn = ev.__ingressContext?.timelineTurn ?? timeline.begin(
        isCanonicalRealtime ? 'asr.native' : 'asr.cascaded',
      );
      timeline.mark('asr.final', timelineTurn, {
        reason: audioKeyMatch && !inlineTranscript ? 'audio-placeholder' : undefined,
      });
      if (rtSpan?.audio) {
        const entry = audioPayloadRegistry.get(rtSpan.audio.audioId);
        if (entry) {
          audioAttachment = {
            audioId: rtSpan.audio.audioId,
            audioUri: entry.uri,
            durationSec: entry.durationSec,
          };
          console.log(
            `[User] Realtime span audio: key=${rtSpan.audio.audioId} ` +
              `dur=${entry.durationSec.toFixed(2)}s (${(entry.uri.length / 1024).toFixed(1)} KB)`,
          );
        }
      }
      if (audioKeyMatch) {
        const audioId = audioKeyMatch[1];
        const entry = audioPayloadRegistry.get(audioId);
        if (entry) {
          audioAttachment = {
            audioId,
            audioUri: entry.uri,
            durationSec: entry.durationSec,
          };
          console.log(
            `[User] Audio turn: key=${audioId} dur=${entry.durationSec.toFixed(2)}s ` +
              `(${(entry.uri.length / 1024).toFixed(1)} KB)` +
              (inlineTranscript ? ' (transcribed)' : ' (no transcript)'),
          );
        } else {
          console.warn(
            `[User] Audio key=${audioId} not in registry ` +
              `(size=${audioPayloadRegistry.size}) — Processor will see placeholder only`,
          );
        }
      }

      // Reject phantom learner turns. Gemini sometimes reports an
      // `inputTranscription` that is its OWN text (see the header of
      // lib/realtime-transcript-guard.ts for the live evidence: a 0.20s
      // digital-silence clip transcribed as the tutor's greeting). Those turns
      // used to reach the bubble, the session summary and the processor, which
      // is how a beginner's session got summarised as "repeating the tutor
      // verbatim" — a description of the bug. Now that grading actually runs,
      // an invented turn would write FSRS grades for words never spoken, so it
      // is dropped here, before history/planner/processor see it.
      // Placeholder turns are exempt: GemmaAudioSTT transcribed real audio.
      if (!audioKeyMatch && rtAudioTap && !isIndependentRealtime) {
        // Input transcription can arrive seconds after the actual speech.
        // Inspect all audio since the preceding final, not a window around text.
        let guardEvidence = rtSpan?.guardEvidence;
        if (!guardEvidence) {
          const evidenceEnd = Date.now();
          guardEvidence = {
            nearbyPeak: rtAudioTap.peakIn(rtAudioEvidenceStart, evidenceEnd),
            tapHealthy: rtAudioTap.hasSeenSpeech,
            tutorText: history.getRecentTutorText(),
          };
          rtAudioEvidenceStart = evidenceEnd;
        }
        const verdict = assessRealtimeTranscript({
          text: transcription,
          ...guardEvidence,
          spanSec: rtSpan?.durationSec ?? null,
        });
        if (!verdict.accept) {
          transcriptSummary.record(verdict.reason);
          timeline.mark('asr.rejected', timelineTurn, { reason: verdict.reason });
          trace('session.user_input_rejected', verdict.reason ?? 'unknown');
          await archiveTurn({
            role: 'learner',
            turnId: String(rtSpan?.itemId ?? ev.itemId ?? crypto.randomUUID()),
            text: transcription,
            status: 'rejected',
            reason: verdict.reason ?? undefined,
            interrupted: null,
            source: 'realtime-guard',
          });
          emitEvent('user.transcript.rejected', {
            itemId: rtSpan?.itemId ?? ev.itemId ?? null,
            reason: verdict.reason,
          });
          return;
        }
      }

      // Identity, not phrase equality: repeating an answer is legitimate practice.
      // Validate first so rejected provisional text cannot consume an utterance ID.
      if (!transcriptDeduplicator.accept(transcription, rtSpan?.itemId ?? ev.itemId)) {
        transcriptSummary.record('duplicate-turn');
        timeline.mark('asr.rejected', timelineTurn, { reason: 'duplicate-turn' });
        trace('session.user_input_duplicate');
        return;
      }
      const sourceTurnId = String(
        rtSpan?.itemId ?? ev.itemId ?? audioAttachment?.audioId ?? crypto.randomUUID(),
      );
      const ingressContext = ev.__ingressContext as {
        history: ConversationHistory;
        selection: typeof activeSrsSelection;
      } | undefined;
      const evidenceHistory = ingressContext?.history ?? history;
      const srsSelectionAtUtterance = ingressContext ? ingressContext.selection : activeSrsSelection;
      // Legacy echo qualification also needs this snapshot when insights are off.
      const srsTutorAtUtterance = evidenceHistory.getTutorEvidenceText();
      const learnerSource = audioKeyMatch
        ? 'stt'
        : isIndependentRealtime
          ? 'qwen3-asr-openrouter'
          : isCanonicalRealtime ? canonicalSource! : 'realtime';
      const canonicalPreferenceText = inlineTranscript ?? (audioKeyMatch ? '' : transcription);
      // Conversation context must not depend on the vocabulary processor or
      // wait behind unrelated persistence. Wake the existing planner even for
      // native-language preferences/requests that yield no graded lexemes.
      history.addUserTurn(transcription, audioAttachment);
      learnerSpeech.note(canonicalPreferenceText);
      // Only after guards and dedup may the private ingress snapshot gain this
      // accepted turn. Shared conversation/planner publication stays unchanged.
      if (evidenceHistory !== history) evidenceHistory.addUserTurn(transcription, audioAttachment);
      totalUserTurns++;
      const turnSeq = totalUserTurns;
      timeline.mark('turn.accepted', timelineTurn, { turnSeq });
      // Claim cadence, batch membership and this turn's history atomically.
      // Archival/instruction awaits below can complete out of acceptance order.
      const processorDue = turnSeq % PROCESSOR_TURN_INTERVAL === 0;
      pendingUserTurns.push(transcription);
      if (pendingUserTurns.length > PROCESSOR_TURN_INTERVAL) {
        pendingUserTurns.shift();
      }
      const processorBatch = pendingUserTurns.slice();
      const batchUtterance = processorBatch.join('\n');
      const historyMessages = evidenceHistory.getLatestTurnMessages();
      const lastExchange = evidenceHistory.getLastExchangeText();
      const evidenceTurnsAtUtterance = evidenceHistory.getEvidenceTurns();
      // Buffer accepted text before any persistence await. The buffer itself
      // owns the deferred wakeup; cancellation/retirement cannot replay it.
      if (pttSegmentTexts.some(segment => segment.scope !== plannerSignalScope || segment.language !== targetLang)) {
        pttSegmentTexts = [];
        pttSegmentAudioIds = [];
      }
      const heldPttInput = pttMode === 'ptt' && pttHeld;
      const combinedTranscript = [...pttSegmentTexts.map(segment => segment.text), inlineTranscript ?? transcription].join(' ');
      const combinedAudioIds = [...pttSegmentAudioIds, ...(audioAttachment ? [audioAttachment.audioId] : [])];
      if (heldPttInput) {
        pttSegmentTexts.push({
          text: inlineTranscript ?? transcription,
          scope: plannerSignalScope,
          language: processorIdentity.targetIso,
          signal: canonicalPreferenceText.trim() ? `learner_turn:${turnSeq}` : null,
        });
        if (audioAttachment) pttSegmentAudioIds.push(audioAttachment.audioId);
        trace('ptt.segment.buffered', `${pttSegmentTexts.length} segment(s) held`);
      } else {
        if (canonicalPreferenceText.trim() || pttSegmentTexts.some(segment => segment.signal)) {
          queuePlannerSignal(`learner_turn:${turnSeq}`, plannerSignalScope);
        }
        pttSegmentTexts = [];
        pttSegmentAudioIds = [];
      }
      commitPttAfterFinalTranscript();
      const languagePreference = detectLanguageUsePreference(canonicalPreferenceText, {
        targetLanguage: langConfig.name,
        nativeLanguage: usersNativeLanguage,
      });
      if (languagePreference === 'target_only' && !sessionTargetOnly) {
        sessionTargetOnly = true;
        mixThrottleNotches = 0;
        cleanRunsSinceThrottle = 0;
        trace('mix.preference', `${langConfig.name}-only`);
        await refreshInstructions();
      } else if (languagePreference === 'native_help' && sessionTargetOnly) {
        setNudge(
          `The learner asked for ${usersNativeLanguage} help on the current point. Help briefly in ${usersNativeLanguage}, then return to their ${langConfig.name}-only preference.`,
        );
        trace('mix.preference', `${usersNativeLanguage} help requested within target-only session`);
        await refreshInstructions();
      }
      if (!isInputCurrent() || (isCanonicalRealtime && rtRealtimeCleanupStarted)) return;
      if (audioKeyMatch && !inlineTranscript) transcriptSummary.record('audio-placeholder');
      const archivedEventId = await archiveTurn({
        role: 'learner',
        turnId: sourceTurnId,
        text: inlineTranscript ?? transcription,
        status: audioKeyMatch && !inlineTranscript ? 'rejected' : 'final',
        reason:
          audioKeyMatch && !inlineTranscript
            ? 'No independent STT transcript; audio placeholder is not learner evidence'
            : undefined,
        interrupted: null,
        source: learnerSource,
        ...(isIndependentRealtime && rtSpan?.singleCaptionClaim ? {singleCaptionClaim:true} : {}),
      });
      if (!isInputCurrent() || (isCanonicalRealtime && rtRealtimeCleanupStarted)) return;
      // Bridge mode: preferences are saved by the tutor through
      // remember_preference, aloud, where the learner hears it and can undo
      // it. This pattern match on recognised text wrote them silently.
      const explicitPreference = process.env.LINGLANG_BRIDGE === '1' ? null : parsePersonaRequest(canonicalPreferenceText);
      if (explicitPreference) {
        await writePersona(userId, processorIdentity.targetIso, { ...explicitPreference, source: 'user_voice' });
        invalidateLearnerView(userId, processorIdentity.targetIso);
        if (!isInputCurrent()) return;
        plannerContextRevision++;
        await refreshInstructions(isInputCurrent);
      }
      if (!isInputCurrent() || (isCanonicalRealtime && rtRealtimeCleanupStarted)) return;
      // Background confirmations become visible on the next accepted learner
      // turn after the learner-view TTL (10s). Do not depend on processor
      // success and do not poll: realtime delivery still waits for idle.
      void refreshInstructions().catch((error) => {
        trace('instructions.learner_refresh_failed', String(error).slice(0, 240));
      });
      // turnSeq: monotonic per-user-turn id, threaded through the related
      // processor.analysis / agent.reply / llm.token events below so the
      // dashboard frontend can correlate them without guessing from arrival
      // order or timestamps (see Task 4a — useConversationStream rewrite).
      // Frontend chat shows the real words when we have them, not the
      // bracket placeholder. Mid-hold segments buffer instead of emitting
      // (see pttSegmentTexts) — the user's bubble appears once, on commit,
      // with the whole utterance.
      if (!heldPttInput) {
        emitEvent('user.transcript', {
          text: combinedTranscript,
          isFinal: true,
          turnSeq,
          audioIds: combinedAudioIds,
          // Realtime spans carry a stable per-utterance id and the learner's
          // response latency. The frontend keys the bubble on itemId when
          // present, so a split generation can't collide on a stale turnSeq.
          itemId: rtSpan?.itemId ?? (srsInsightsEnabled() ? sourceTurnId : null),
          latencySec: rtSpan?.latencySec ?? null,
          source: learnerSource,
          verified: isIndependentRealtime || Boolean(audioKeyMatch && inlineTranscript),
        });
      }

      // The visitor's first real answer is the single most valuable thing
      // the demo produces: it's them saying, unprompted and in their own
      // words, why they're here ("I'm going to Japan in April", "I want to
      // talk to my grandmother"). Vocabulary can be re-earned in a minute
      // of conversation; this can't, and it's what lets their first real
      // session pick up where the demo left off instead of starting cold.
      if (isDemoSession && !demoIntentCaptured && transcription.trim().split(/\s+/).length >= 3) {
        demoIntentCaptured = true;
        const intent = transcription.trim().slice(0, 200);
        ContextManager.writeNote(userId, 'goal', `Said at the demo: "${intent}"`, 'demo').catch(
          (err: any) => console.warn('[Demo] intent note failed:', err?.message),
        );
        saveOnboardingData(userId, targetLang, { goalDetails: intent }).catch((err: any) =>
          console.warn('[Demo] intent onboarding save failed:', err?.message),
        );
        console.log(`[Demo] Captured stated intent: "${intent}"`);
      }

      // Adaptive: track turn length for engagement detection.
      // Real transcript when we have one; duration estimate for
      // placeholder-only audio turns; actual word count for text.
      const isAudioTurn = transcription.startsWith('[audio key=');
      const wordCount = isAudioTurn
        ? inlineTranscript
          ? inlineTranscript.split(/\s+/).filter((w: string) => w.length > 0).length
          : Math.round((audioAttachment?.durationSec ?? 0) * 2.5)
        : transcription.split(/\s+/).filter((w: string) => w.length > 0).length;
      recentUserTurnWords.push(wordCount);
      if (recentUserTurnWords.length > MAX_RECENT) recentUserTurnWords.shift();

      // Only run the processor every N turns
      if (!processorDue) {
        timeline.mark('grade.deferred', timelineTurn, { turnSeq });
        return;
      }

      // The learner's words, when we have them without an STT placeholder.
      // Anchor analysis to the selected source's exact transcript. Recognition
      // provenance does not imply acoustic truth or corrected learner grammar.
      const gradingTranscript =
        inlineTranscript ?? (audioKeyMatch ? undefined : transcription.trim() || undefined);
      const srsTurnContext = srsInsightsEnabled() ? {
        language: targetLang,
        quote: gradingTranscript ?? '',
        turnSeq,
        itemId: rtSpan?.itemId ?? sourceTurnId,
        sessionKey: evidenceSessionId,
        selection: srsSelectionAtUtterance,
        tutorRecentText: srsTutorAtUtterance,
        singleTurn: processorBatch.length === 1 && !heldPttInput,
        sourceVerified: !!gradingTranscript && (!isNativeRealtime || isCanonicalRealtime),
      } : null;
      // Freeze context now: endpoint resolution and analysis happen asynchronously.
      // No audio-derived claims, no placeholders, and no shadow writes into legacy FSRS.
      const evidencePacket =
        evidenceMode() === 'shadow' && gradingTranscript && !languageUndecided
          ? buildEvidencePacket({
              userId,
              sessionId: evidenceSessionId,
              turnId: String(turnSeq),
              language: targetLang,
              text: gradingTranscript,
              occurredAt: new Date().toISOString(),
              turns: evidenceTurnsAtUtterance,
              measurements: rtSpan
                ? {
                    source: 'realtime-event-span',
                    responseLatencyMs: rtSpan.latencySec == null ? null : rtSpan.latencySec * 1000,
                    speechDurationMs: rtSpan.durationSec == null ? null : rtSpan.durationSec * 1000,
                  }
                : undefined,
            })
          : null;
      // Only STT placeholder turns carry a clip whose duration is real speech
      // time. A realtime turn's clip span comes from text arrival (an 11-word
      // turn logged dur=0.3s), so using it here capped every analysis at 2
      // lexemes and the guard below threw the rest away.
      const placeholderTurn = Boolean(audioKeyMatch);

      // Physical lexical ceiling for the hallucination guard. Real STT
      // placeholders are bounded by clip duration; canonical transcripts are
      // bounded by script-aware text length (Mandarin has no spaces). Do not
      // use realtime span duration here — those spans measure event timing,
      // not reliable speech duration.
      const maxLexemes = gradingTranscript
        ? lexicalCeiling(gradingTranscript, targetLang)
        : audioAttachment && placeholderTurn
          ? Math.max(2, Math.round(audioAttachment.durationSec * 3))
          : lexicalCeiling(batchUtterance, targetLang);

      // Cloud-mode sessions never populate audio_url content in
      // historyMessages (Gemini Realtime hands back transcripts, not raw
      // audio — see analyzeUtteranceWithLocalLLM's hasAudioMessages check),
      // so it's safe to route cloud-mode grading to the cheaper text-only
      // 26B-A4B model. Local mode's Processor call DOES send real audio for
      // pronunciation/tone judgment, so it must stay on the local
      // audio-capable model — do not apply this swap there.
      // 2026-07-16: audex mode joins this group too — AudexSTT returns real
      // ASR text (not the `[audio key=...]` placeholder GemmaAudioSTT uses),
      // so historyMessages has no audio_url here either. It also MUST use
      // the cloud route rather than the "local" default: audex owns the GPU
      // exclusively while it's running (vllm-qat/omnivoice-tts stopped), so
      // the local processor URL (port 8082/8093) is unreachable during an
      // audex session.
      const usesTextOnlyProcessor = isNativeRealtime || mode === 'audex';
      // Within the local branch, prefer whichever analysis model is already
      // warm and fall back to OpenRouter when none is — see
      // analysis-endpoint.ts. Resolved per batch, not once at startup: a
      // session outlives any given local model's residency, and a cold
      // local model would otherwise stall a live turn on a 15GB load.
      // 2026-09-03: BYO sessions run analysis on the user's own LLM. The
      // env-based local default (gemma4-31b-qat) can't co-reside with the
      // voice stack on the 3090, and its failed load 502'd every batch —
      // which silently stopped vocabulary mining (the whole implicit-SRS
      // loop). BYO llm wins when configured; otherwise env resolution.
      // 2026-09-09: realtime opt-in bypasses BYO cascaded components for
      // STT/TTS/LLM (see the mode-resolution guards above) — analysis must
      // follow the same rule. Without this, a BYO llm pointing at a local
      // endpoint that is DOWN (GPU off) hijacked every processor batch even
      // though the session itself ran fine on Gemini Live: each batch 502'd
      // and vocabulary mining — the whole implicit-SRS loop — silently
      // stopped. Real-time opt-in => analysis resolves via env (cloud
      // CLOUD_PROCESSOR_LLM_*, i.e. gemma-4-31b-it).
      const byoLlm =
        !byoProviders?.realtimeEnabled && byoProviders?.llm?.baseUrl
          ? {
              url: byoProviders.llm.baseUrl,
              model: byoProviders.llm.model || 'gpt-4o-mini',
              key: byoProviders.llm.apiKey || '',
              source: 'byo' as const,
            }
          : null;
      void processorTasks.run(() => Promise.resolve(
        byoLlm ?? resolveAnalysisEndpoint('PROCESSOR', { allowCloud: usesTextOnlyProcessor }),
      ).then((endpoint) => {
        if (!isInputCurrent()) return;
        console.log(`[Processor] Analysis via ${endpoint.source}: ${endpoint.model}`);
        if (evidencePacket) {
          void runShadow(evidencePacket, endpoint)
            .then((result) => trace('evidence.shadow', JSON.stringify(result)))
            .catch(() =>
              console.warn(
                '[Evidence] Shadow observation could not be persisted; conversation unaffected',
              ),
            );
        }
        // Per-word grading decision log (off unless LINGLANG_GRADING_DECISION_LOG=1): the trail is filled while grading.
        const gradingTrail = gradingDecisionLogEnabled(process.env) ? newGradingTrail() : undefined;
        timeline.mark('grade.started', timelineTurn, { turnSeq, batchSize: processorBatch.length });
        let receivedResult = false;
        return runProcessor(userId, batchUtterance, lastExchange, {
          maxLexemes,
          useGemini: false,
          llmUrl: endpoint.url,
          llmModel: endpoint.model,
          llmKey: endpoint.key,
          recentHistory: lastExchange,
          historyMessages,
          tutorRecentText: srsTutorAtUtterance,
          // Independence context frozen at ingress (grading-eligibility.ts).
          priorLearnerTexts: priorLearnerTextsFrom(evidenceTurnsAtUtterance),
          transcriptVerification: isIndependentRealtime || Boolean(audioKeyMatch && inlineTranscript)
            ? 'verified' as const : 'unverified' as const,
          ...processorIdentity,
          // STT already transcribed this turn (see configureTranscription
          // above) — hand it over so the processor skips its own pass 1 and
          // grading stays anchored to the SAME text the conversation saw.
          knownTranscript: gradingTranscript,
          isCurrent: isInputCurrent,
          trail: gradingTrail,
        })
          .then((result) => {
            receivedResult = true;
            timeline.graded(timelineTurn, turnSeq, result.analysis?.lexemes?.length ?? 0,
              !result.analysis || !!result.errors?.length, result.srsUpdates ?? []);
            if (gradingTrail && result.analysis?.lexemes?.length) {
              // Logged even when the call has moved on: the decision was made and must be explainable.
              void logGradingDecisions({
                userId,
                lexemes: result.analysis.lexemes as unknown as Array<Record<string, unknown>>,
                tutorRecentText: srsTutorAtUtterance,
                provenance: processorIdentity.provenance,
                evidenceContext: {
                  learnerText: gradingTranscript,
                  modality: 'text',
                  tutorRecentText: srsTutorAtUtterance,
                  priorLearnerTexts: priorLearnerTextsFrom(evidenceTurnsAtUtterance),
                  transcriptVerification: isIndependentRealtime || Boolean(audioKeyMatch && inlineTranscript) ? 'verified' : 'unverified',
                },
                trail: gradingTrail,
                tracking: ((result.analysis as { tracking?: string[] }).tracking ?? []) as string[],
                updates: (result.srsUpdates ?? []) as any,
                context: { sessionId: getSessionId(), turnSeq },
              });
            }
            // Distinct accepted turns still own their historical evidence, but
            // only the newest completion may publish current hints or triggers.
            if (!isInputCurrent() || (lastProcessorRun?.turnSeq ?? -1) >= turnSeq) return;
            // Missing evidence is not a clean turn, nor a reason to clear a hint.
            if (!result.analysis) {
              trace('processor.abstained', `turn=${turnSeq} reason=${result.abstention ?? 'missing'}`);
              return;
            }
            lastProcessorRun = {
              turnSeq,
              at: Date.now(),
              batch: processorBatch,
              analysisLexemeCount: result.analysis?.lexemes?.length || 0,
              srsUpdateCount: result.srsUpdates?.length || 0,
              errors: result.errors,
              rawPrompt: result.rawPrompt,
              rawResponse: result.rawResponse,
              // These three feed buildDynamicInstructions's tail lines directly —
              // they must be here for the error/hint/pronunciation lines to work.
              structuredErrors: result.structuredErrors,
              grammarHints: result.grammarHints,
            };

            // Give the text-only planner eyes on what the user said: swap the
            // opaque audio placeholder for the words the processor extracted.
            // (Only target-language words + substitutions are tagged now, so
            // pure-native chatter keeps its placeholder — still better than
            // nothing for the turns that matter.)
            const heardForms = (result.analysis?.lexemes ?? [])
              .map((l: any) => l.form || l.lemma)
              .filter(Boolean);
            // The STT-inline transcript already gives the planner/LLM real
            // words in the turn text itself; the lexeme-forms annotation and
            // the registry transcript are only worth writing when the inline
            // transcription failed (placeholder-only turn).
            // Placeholder turns only: a realtime turn already holds the learner's
            // real words, and this would overwrite them with "(heard: ...)".
            if (audioAttachment && placeholderTurn && !inlineTranscript && heardForms.length > 0) {
              history.annotateUserTurnByAudioKey(
                audioAttachment.audioId,
                `(heard: ${heardForms.join(' ')})`,
              );
            }
            if (audioAttachment && placeholderTurn && !inlineTranscript && result.transcript) {
              setAudioTranscript(audioAttachment.audioId, result.transcript);
              void archiveTurn({
                role: 'learner',
                turnId: sourceTurnId,
                text: result.transcript,
                status: 'corrected',
                revisionOf: typeof archivedEventId === 'string' ? archivedEventId : undefined,
                source: 'processor-transcript',
                interrupted: null,
              });
            }

            // Adaptive: track error count for error density computation
            const errorCount = (result.analysis?.lexemes ?? []).filter(
              (l: any) => l.performance === 'wrong_use' || l.performance === 'recall_fail',
            ).length;
            recentErrorCounts.push(errorCount);
            if (recentErrorCounts.length > MAX_RECENT) recentErrorCounts.shift();

            // Mix-throttle decay: a distress notch releases only after a run
            // of clean turns — the learner has to re-earn immersion, it never
            // snaps back the moment they stop complaining.
            if (mixThrottleNotches > 0) {
              if (errorCount === 0) {
                cleanRunsSinceThrottle++;
                if (cleanRunsSinceThrottle >= THROTTLE_DECAY_RUNS) {
                  mixThrottleNotches--;
                  cleanRunsSinceThrottle = 0;
                  trace(
                    'mix.throttle',
                    `notches=${mixThrottleNotches} (decayed after ${THROTTLE_DECAY_RUNS} clean runs)`,
                  );
                }
              } else {
                cleanRunsSinceThrottle = 0;
              }
            }

            // Accumulate for session summary
            sessionStats.totalSrsUpdates += result.srsUpdates?.length || 0;
            if (result.structuredErrors) {
              for (const e of result.structuredErrors) {
                sessionStats.allErrors.push({ lemma: e.lemma, rule: e.grammarRule?.rule });
              }
            }

            sessionRecap.noteProcessorResult(result);
            addSubagentChat(
              'Processor',
              result.rawPrompt || 'No prompt',
              result.rawResponse || 'No response',
            );
            writeRuntimeStateSoon();

            // Discourse memory (Phase M, record-only — see design doc §7).
            // Fire-and-forget: a failure here must never affect the live loop.
            // Prefer the cascade's clean transcript for audio turns; falls
            // back to the raw batched text for text-only turns.
            recordUtterance({
              userId,
              sessionId: getSessionId(),
              turnSeq,
              language: processorIdentity.targetIso,
              transcript: result.transcript || batchUtterance,
              analysis: result.analysis,
            })
              .then((utteranceId) => {
                if (isInputCurrent() && result.structuredErrors?.length) {
                  recordErrorObservations({
                    userId,
                    language: processorIdentity.targetIso,
                    utteranceId,
                    errors: result.structuredErrors,
                  }).catch(() => {});
                }
              })
              .catch(() => {});

            // Emit structured processor events for dashboard.
            // Decorate each lexeme with its tracking status so the UI can color-code:
            //   'tracked'  — DB row created or updated (color by performance: green/red/yellow/orange/blue)
            //   'analyzed' — LLM classified but no DB row (function words, displayed as neutral grey)
            //   'noop'     — looked up but no row modified (displayed but no change)
            const trackingArr: ('tracked' | 'analyzed' | 'noop')[] =
              (result.analysis as any)?.tracking || [];
            const decoratedLexemes = (result.analysis?.lexemes || []).map((lex, i) => ({
              ...lex,
              tracking: trackingArr[i] || 'analyzed',
            }));

            emitEvent('processor.analysis', {
              // turnSeq of the last (most recent) user turn in this batch —
              // when PROCESSOR_TURN_INTERVAL > 1 this analysis covers multiple
              // prior turns joined into `utterance`, but the frontend still
              // needs a single anchor point to attach it to; the newest turn
              // in the batch is the natural choice since the batch only fires
              // once that turn lands.
              turnSeq: srsTurnContext?.turnSeq ?? turnSeq,
              // Realtime spans are keyed by itemId in the UI (turnSeq can repeat
              // when a generation covers several utterances), so pass it through
              // for analysis attachment.
              itemId: rtSpan?.itemId ?? (srsInsightsEnabled() ? sourceTurnId : null),
              utterance: batchUtterance,
              lexemes: decoratedLexemes,
              srsUpdates: result.srsUpdates || [],
              lexemeCount: result.analysis?.lexemes?.length || 0,
              srsUpdateCount: result.srsUpdates?.length || 0,
              errors: result.errors,
              structuredErrors: result.structuredErrors || [],
              grammarHints: result.grammarHints || [],
              supervisorTriggers: result.supervisorTriggers || [],
            });
            emitEvent('processor.raw', {
              prompt: (result.rawPrompt || '').substring(0, 4000),
              response: (result.rawResponse || '').substring(0, 4000),
            });
            if (srsTurnContext) {
              try {
                const outcomes = buildSrsOutcomes({
                  ...srsTurnContext,
                  lexemes: result.analysis?.lexemes ?? [],
                  updates: result.srsUpdates ?? [],
                  tracking: (result.analysis as any)?.tracking ?? [],
                  persistenceFailed: result.errors.some((error) => /SRS update failed/i.test(error)),
                });
                if (outcomes.outcomes.length) emitEvent('srs.outcomes', { ...outcomes });
              } catch { console.warn('[SRS insights] Outcome observation unavailable'); }
            }

            // === DEMO MODE: mirror the processor's tracked words onto the
            // LiveKit data channel so the marketing site's live memory graph
            // can render them in real time. Only active when
            // DEMO_SESSION_TIME_LIMIT_MS is set (this worktree only — see
            // ROADMAP.md in the marketing-site repo; production's own copy of
            // this file is untouched). Deliberately reads the same
            // decoratedLexemes the dashboard's SSE stream already gets, just
            // delivered over the room's own (already-public) data channel
            // instead of the admin dashboard's not-yet-exposed SSE endpoint.
            if (process.env.DEMO_SESSION_TIME_LIMIT_MS && decoratedLexemes.length > 0) {
              try {
                // The graph is the only proof a visitor gets that anything
                // was actually processed, so it needs the two distinctions the
                // processor already makes and used to discard here:
                //   - `exposed` — the tutor said it and they repeated it. New
                //     to them, not yet evidence of knowing it (echo gate,
                //     supervisor-functions.ts §3.3).
                //   - `tracked` + isNew — they produced it unprompted, first
                //     time. That's the good one, and it should look like it.
                // Mastery comes from FSRS state (0 new / 1 learning / 2 review
                // / 3 relearning) and the grade the word just earned, matched
                // back through lexemeIndex.
                const updateByIndex = new Map<number, any>(
                  (result.srsUpdates || []).map((u: any) => [u.lexemeIndex, u]),
                );
                const payload = JSON.stringify({
                  type: 'linglang.demo.words',
                  lexemes: decoratedLexemes.map((lex: any, i: number) => {
                    const upd = updateByIndex.get(i);
                    return {
                      lemma: lex.lemma,
                      translation: lex.translation,
                      tracking: lex.tracking,
                      // Tutor-introduced, or produced cold for the first time.
                      isNew: lex.tracking === 'exposed' ? true : (upd?.isNew ?? false),
                      // Only meaningful for graded words; absent for exposures.
                      grade: upd?.grade,
                      state: upd?.newState,
                    };
                  }),
                });
                ctx.room.localParticipant?.publishData(new TextEncoder().encode(payload), {
                  reliable: true,
                  topic: 'linglang-demo-events',
                });
              } catch (err: any) {
                console.warn('[Tutor-ED] demo word-event publish failed:', err?.message);
              }
            }

            if (result.errors.length) {
              console.warn('[Processor] Errors:', result.errors);
            }

            // Any processor run is a potential supervisor trigger (signals accumulate for timer-based replanning).
            if ((result.analysis?.lexemes?.length || 0) > 0) {
              queuePlannerSignal('processor_analysis', plannerSignalScope);
            }
            if ((result.srsUpdates?.length || 0) > 0) {
              queuePlannerSignal('srs_updated', plannerSignalScope);
            }

            // Handle immediate-action triggers from the processor
            // (language change, difficulty adjustment, goal change, session feedback)
            if (result.supervisorTriggers && result.supervisorTriggers.length > 0) {
              handleSupervisorTriggers(result.supervisorTriggers, plannerSignalScope, { text: batchUtterance, basisTurn: turnSeq }).catch((err) => {
                console.error('[Trigger] Handler failed:', err);
              });
            }

            // Mark so supervisor considers a refresh on the next timer tick.
            // Also refresh DB cache since SRS state has changed — and drop the
            // learner-view cache so the frontier reflects it on the very next
            // prompt build instead of waiting out the TTL (§2: "clearing the
            // due queue mid-session changes tutor behavior within a turn").
            if ((result.srsUpdates?.length || 0) > 0) {
              void refreshDbContext(isInputCurrent).catch((error) => {
                trace('planner.cache.refresh_failed', String(error).slice(0, 240));
              });
              invalidateLearnerView(userId, processorIdentity.targetIso);
              // Curriculum coverage (no-op today — no content has been ingested
              // yet, so no user_content_progress row is ever 'active'; wired
              // now so it starts working the moment Phase 2 ingests a source).
              recomputeActiveChunkCoverage(userId, processorIdentity.targetIso).catch(() => {});
            }
            writeRuntimeStateSoon();
            refreshInstructions().catch(() => {});
          })
          .catch((err) => {
            timeline.mark(receivedResult ? 'grade.callback_failed' : 'grade.failed', timelineTurn, { turnSeq });
            console.error('[Processor] Failed:', err);
            trace('processor.error', String(err));
          });
      }), isInputCurrent).catch((error) => {
        timeline.mark('grade.failed', timelineTurn, { turnSeq });
        trace('processor.task.failed', `turn=${turnSeq} language=${processorIdentity.targetIso} reason=${String(error).slice(0, 160)}`);
      });
    };

    // Realtime mode: deltas (isFinal=false) never reach the cascaded handler —
    // they feed the segmenter, which re-enters it once per real utterance.
    session.on(voice.AgentSessionEventTypes.UserInputTranscribed, async (ev: any) => {
      // Grounding only: lets remember_preference confirm a name was actually said.
      learnerSpeech.note(ev.transcript || ev.text || '', { final: ev.isFinal === true });
      // Any transcription at all — partial or final — proves the learner made
      // a real turn, so a generation that follows must not be treated as stray.
      if (strayGuard) strayGuard.noteLearnerSpeech();
      if (rtTracker) {
        if (ev.isFinal && (ev.transcript || ev.text || '').trim()) {
          commitPttAfterFinalTranscript();
        }
        // LIVE TRANSCRIPT (2026-09-09): the plugin streams partial input
        // transcription as the learner speaks. Previously these were dropped
        // (`if (!ev.isFinal) return` below), so the learner's words only
        // appeared after Gemini closed the turn — the "transcript isn't live"
        // complaint. Push the in-flight span to the UI; the finalized
        // utterance replaces it on the same itemId.
        if (!ev.isFinal) {
          const liveText = rtTracker.currentText || (ev.transcript || ev.text || '').trim();
          if (liveText) {
            emitEvent('user.transcript.partial', {
              text: liveText,
              // Use the SDK event's base generation id first. The tracker may
              // append `#segment` to its internal id for barge-ins, while the
              // final transcript arrives with the base id; emitting the base
              // here lets the frontend morph partial -> final in place.
              itemId: ev.itemId || rtTracker.currentItemId || null,
              source: 'gemini-live-input-transcription',
              verified: false,
            });
          }
        }
        // Native learning must wait for the provider final. Feeding interim
        // text to the grace timer would grade fragments during ordinary pauses.
        if ((!useGeminiInputTranscription && independentSpeechSupported(langConfig.code)) || ev.isFinal) {
          rtTracker.onTranscription(ev.itemId, ev.transcript || ev.text || '', !!ev.isFinal);
        }
        return;
      }
      await userInputTranscribedHandler(ev);
    });

    // Cleanup timer on disconnect
    ctx.room.once('disconnected', () => {
      clearInterval(planTimer);
      clearInterval(stuckWatchdog);
      cleanupRealtimeAudio('room-disconnected');
    });

    // === PUSH-TO-TALK TURN CONTROL (2026-07-10) ===
    // The frontend's PTT button only mutes/unmutes the mic, so server-side
    // VAD used to commit the turn on any mid-hold pause — the turn "sent
    // itself" while the user was still holding the button (live report).
    // Protocol (topic 'linglang.ptt', published by VoiceControl.tsx):
    //   {type:'mode', mode:'ptt'|'handsFree'} — sent on connect + mode
    //     switch. 'ptt' → manual turn detection (VAD still segments and STT
    //     still transcribes; only the COMMIT is gated). 'handsFree' → back
    //     to automatic detection (null = SDK auto-selection).
    //   {type:'release'} — commit the turn. The STT's inline transcription
    //     lands ~1s AFTER the mic mutes, so we commit on the next final
    //     transcript rather than immediately; if none arrives in 4s the
    //     hold contained nothing transcribable (silence/mic tap) and the
    //     turn is cleared instead — committing an empty turn would make
    //     the agent reply to nothing.
    //   {type:'cancel'} — swipe-up cancel: discard the pending turn.
    const realtimePttEnd = new RealtimePttEnd(
      async () => {
        if (voiceSessionClosed || !isNativeRealtime) return;
        const rt = (agent as any)._agentActivity?.realtimeSession;
        if (!rt) throw new Error('No active realtime session at PTT release');
        try {
          await rt.commitAudio();
          trace('ptt.audio_stream_end', 'flushed realtime input before transcript wait');
        } finally {
          if (rtIndependentStt?.flushActive('ptt-release')) {
            trace('rt.independent_stt.flush', 'active segment closed on PTT release');
          }
        }
      },
      (error) => console.warn('[PTT] Realtime stream-end failed:', String(error)),
      (llmService as any).model === 'gemini-3.8-live'
        ? () => {
            if (voiceSessionClosed) return;
            const rt = (agent as any)._agentActivity?.realtimeSession;
            if (!rt) throw new Error('No active realtime session during PTT tail');
            // 20ms PCM16 silence at 16kHz. Provider-only: never enters the
            // microphone capture, independent ASR, or learner evidence.
            rt.sendClientEvent({ type: 'realtime_input', value: { audio: {
              mimeType: 'audio/pcm;rate=16000', data: Buffer.alloc(640).toString('base64'),
            } } });
          }
        : undefined,
    );
    let pttCommitPending = false;
    let pttCommitTimer: NodeJS.Timeout | null = null;
    // Hold-state tracking (2026-07-11): lets the transcript handler tell
    // "mid-hold pause — wait for release" from "nobody is holding — this
    // transcript will strand if we don't commit it." The live failure: a
    // turn spoken during a hands-free→PTT mode switch landed in manual
    // mode with no release ever coming (the user never held the button for
    // it) — stranded turn, agent silent.
    let pttMode: 'ptt' | 'handsFree' = 'handsFree';
    let pttHeld = false;
    // Mid-hold transcript buffer (2026-07-11): VAD segments on every pause
    // even while the button is down — that's fine for the commit logic
    // (held segments don't commit), but each segment used to emit its own
    // user.transcript to the frontend the moment it transcribed, so the
    // user watched their words "send" mid-hold and read it as VAD
    // bypassing PTT (live report). Segments now buffer here and emit as
    // ONE combined message at commit.
    let pttSegmentTexts: { text: string; scope: typeof session.userData; language: string; signal: string | null }[] = [];
    // Parallel to pttSegmentTexts — audio dump keys for in-chat playback.
    let pttSegmentAudioIds: string[] = [];
    const { createFeedbackRefreshHandler } = await import('./lib/tutor-feedback-refresh.js');
    const feedbackRefresh = createFeedbackRefreshHandler({
      userId, language: () => targetLang, closed: () => voiceSessionClosed || isDemoSession,
      refresh: async () => {
        invalidateLearnerView(userId, targetLang);
        await refreshInstructions();
        trace('feedback.refreshed', `language=${targetLang}; coaching refreshed, not proof of model adherence`);
      },
    });
    ctx.room.on('dataReceived' as any, (payload: Uint8Array, participant: any, _kind: any, topic?: string) => {
      void feedbackRefresh(payload, participant, topic).catch(() => trace('feedback.refresh_failed', 'Preference refresh failed'));
    });
    ctx.room.on(
      'dataReceived' as any,
      (payload: Uint8Array, _participant: any, _kind: any, topic?: string) => {
        if (topic !== 'linglang.ptt' || voiceSessionClosed || rtRealtimeCleanupStarted) return;
        try {
          const msg = JSON.parse(new TextDecoder().decode(payload));
          if (msg.type === 'mode') {
            realtimePttEnd.cancel();
            pttCommitPending = false;
            if (pttCommitTimer) clearTimeout(pttCommitTimer);
            pttCommitTimer = null;
            pttSegmentTexts = [];
            pttSegmentAudioIds = [];
            const manual = msg.mode === 'ptt';
            pttMode = manual ? 'ptt' : 'handsFree';
            if (!manual) pttHeld = false;
            // Gemini owns server VAD even during PTT: manual SDK detection does
            // not switch Google's server detection off. Never fall back to null
            // on hands-free, which re-enables local interruption bookkeeping.
            session.updateOptions({ turnHandling: { turnDetection: manual && (!isNativeRealtime || isQwenRealtime) ? 'manual' : isNativeRealtime ? 'realtime_llm' : null } });
            const rt = (agent as any)._agentActivity?.realtimeSession;
            rt?.setManualTurnDetection?.(manual);
            trace('ptt.mode', `${msg.mode} → turnDetection=${isNativeRealtime && !isQwenRealtime ? 'realtime_llm (provider VAD)' : manual ? 'manual' : 'auto'}`);
          } else if (msg.type === 'hold') {
            realtimePttEnd.cancel();
            pttCommitPending = false;
            if (pttCommitTimer) clearTimeout(pttCommitTimer);
            pttCommitTimer = null;
            if (!pttHeld) {
              pttSegmentTexts = [];
              pttSegmentAudioIds = [];
            }
            pttHeld = true;
            const rt = (agent as any)._agentActivity?.realtimeSession;
            rt?.beginManualInput?.();
            trace('ptt.hold', 'press started');
          } else if (msg.type === 'release') {
            pttHeld = false;
            if (isNativeRealtime) realtimePttEnd.release();
            pttCommitPending = true;
            if (pttCommitTimer) clearTimeout(pttCommitTimer);
            // 12s, was 4s (2026-07-10, live failure): VAD end-of-speech can
            // lag the mic mute by several seconds and a degenerate
            // transcription decode ran 5.9s — the 4s timer fired first. And
            // the old timeout action, clearUserTurn(), RESTARTS the STT node
            // ("agent.sttNode.start" right after every timeout in the log),
            // which killed the in-flight transcription and orphaned the turn
            // entirely — the agent just went silent. Timeout now COMMITS
            // whatever the turn holds instead: worst case the agent responds
            // to a sparse turn, which beats responding to nothing. cancel
            // (deliberate user gesture) remains the only clearUserTurn path.
            const releaseScope = session.userData;
            const releaseLanguage = targetLang;
            const timer = setTimeout(() => {
              if (!pttCommitPending || pttCommitTimer !== timer || pttHeld) return;
              pttCommitPending = false;
              pttCommitTimer = null;
              if (voiceSessionClosed || rtRealtimeCleanupStarted || pttMode !== 'ptt' || releaseScope !== session.userData || releaseLanguage !== targetLang ||
                  pttSegmentTexts.some(segment => segment.scope !== session.userData || segment.language !== targetLang)) {
                pttSegmentTexts = [];
                pttSegmentAudioIds = [];
                return;
              }
              trace('ptt.commit.timeout', isNativeRealtime
                ? 'no transcript within 12s — UI flush only; provider owns realtime turn'
                : 'no transcript within 12s of release — committing as-is');
              try {
                if (!isNativeRealtime) session.commitUserTurn();
              } catch {
                /* nothing to commit — fine */
              }
              // 2026-07-11: flush whatever was buffered from mid-hold segments
              // — the ONLY other flush site is inside the UserInputTranscribed
              // handler below, gated on a NEW transcript arriving. On a timeout
              // (no new transcript came, that's WHY it timed out) that handler
              // never runs, so buffered segments — and their audio-dump ids,
              // meaning the in-chat playback feature — silently never reached
              // the frontend. The conversation reply itself was never affected
              // (that reads the SDK's own turn state, not this buffer). The
              // accepted text also owns one planner wakeup, independent of SRS.
              if (pttSegmentTexts.length > 0) {
                const signal = pttSegmentTexts.filter(segment => segment.signal).at(-1)?.signal;
                if (signal) queuePlannerSignal(signal, releaseScope);
                emitEvent('user.transcript', {
                  text: pttSegmentTexts.map(segment => segment.text).join(' '),
                  isFinal: true,
                  turnSeq: totalUserTurns,
                  audioIds: pttSegmentAudioIds,
                });
                pttSegmentTexts = [];
                pttSegmentAudioIds = [];
              }
            }, 12000);
            pttCommitTimer = timer;
            trace('ptt.release', 'awaiting final transcript to commit');
          } else if (msg.type === 'cancel') {
            realtimePttEnd.cancel();
            pttHeld = false;
            pttCommitPending = false;
            pttSegmentTexts = [];
            pttSegmentAudioIds = [];
            if (pttCommitTimer) {
              clearTimeout(pttCommitTimer);
              pttCommitTimer = null;
            }
            try {
              session.clearUserTurn();
            } catch {
              /* no pending turn — fine */
            }
            trace('ptt.cancel', 'turn discarded');
          }
        } catch (err) {
          console.warn('[PTT] Bad data message:', String(err).slice(0, 80));
        }
      },
    );

    session.on(voice.AgentSessionEventTypes.Close, (ev: any) => {
      voiceSessionClosed = true;
      realtimePttEnd.cancel();
      pttCommitPending = false;
      if (pttCommitTimer) clearTimeout(pttCommitTimer);
      pttCommitTimer = null;
      pttSegmentTexts = [];
      pttSegmentAudioIds = [];
      teachingVisuals.close();
      showRecap('close');
      chatCards.close();
      cleanupRealtimeAudio('session-close');
      for (const [lang, tally] of coverageTallies) trace('lexicalLint.session', `lang=${lang} ${tally.summary()}`);
      trace('session.closed', String(ev.reason || 'closed'));
      // A dead voice session must not remain as a healthy room participant.
      // VoiceControl already detects agent departure and shows reconnect UI.
      void ctx.room.disconnect().catch((error: unknown) => {
        console.warn('[Session] Disconnect after close failed:', String(error));
      });
    });

    session.on(voice.AgentSessionEventTypes.Error, (ev: any) => {
      console.error('[Session] Error:', ev.error || ev);
      trace('session.error', String(ev.error || ev));
    });

    session.on(voice.AgentSessionEventTypes.SpeechCreated, (ev: any) => {
      timeline.created(ev.speechHandle);
      trace('session.speech_created', `source=${ev.source} userInitiated=${!!ev.userInitiated}`);
      // Realtime generations all arrive with userInitiated=false (only an
      // explicit generateReply() sets it), so the guard has to decide from
      // session state whether this turn was earned. Interrupt before the
      // handle is authorized and the generation never plays.
      if (!strayGuard || ev.userInitiated) return;
      if (strayGuard.onGenerationStart()) {
        trace(
          'session.stray_generation_cancelled',
          `gen=${strayGuard.generationCount} source=${ev.source}`,
        );
        try {
          ev.speechHandle?.interrupt?.(true);
        } catch (err) {
          trace('session.stray_generation_cancel_failed', String(err).slice(0, 120));
        }
      }
    });

    session.on(voice.AgentSessionEventTypes.AgentStateChanged, (ev: any) => {
      trace('session.agent_state_changed', String(ev.newState));
      emitEvent('agent.state_change', { from: ev.oldState || 'unknown', to: String(ev.newState) });
      // Watchdog liveness: 'thinking'/'speaking' start the stuck-timer;
      // any other state (listening/idle/initializing) clears it.
      const wasBusy = agentBusySince !== null;
      agentBusySince = ev.newState === 'thinking' || ev.newState === 'speaking' ? Date.now() : null;
      liveVoiceSwitch?.onAgentState(String(ev.newState));
      // Stray-generation guard: the moment the tutor stops talking is the
      // only reference point a phantom follow-up turn can be measured from.
      if (strayGuard && wasBusy && agentBusySince === null) strayGuard.noteAgentTurnEnded();

      // Flush adaptive context only after Gemini has stopped speaking. This
      // keeps a coach packet from racing the active response or being treated
      // as a fresh learner turn by the Live API.
      if (ev.newState === 'listening' || ev.newState === 'idle') {
        void flushPendingCoachNotes();
      }
    });

    // Capture agent replies (LLM responses) for live chat view.
    // Onboarding completion is now driven by the submit_onboarding_verdict
    // tool call (§10), not by scraping a JSON block out of spoken text —
    // see the tool definition above.
    session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (ev: any) => {
      const item = ev.item;
      if (item?.role === 'assistant' && item?.textContent) {
        // turnSeq: the turn this reply responds to, captured once at this
        // exchange's token-stream start (currentExchangeTurnSeq) rather than
        // read live from totalUserTurns — see the declaration comment above
        // for why a live read is unsafe across an in-flight interruption.
        // Lets the frontend replace/finalize the matching streamed bubble
        // instead of appending a duplicate (see Task 4a).
        // 2026-08-08: that reasoning only holds where a token stream exists.
        // A realtime (Gemini) session never emits llm.token — the audio and
        // text come off the realtime API instead — so the isStart branch
        // that advances currentExchangeTurnSeq never runs and every reply
        // went out stamped turnSeq 0. Confirmed live: user.transcript
        // carried 1/2/3 while all four agent.reply events carried 0, which
        // collapses every agent bubble onto the frontend's `agent-0` lookup
        // key and makes replies overwrite each other or duplicate. There is
        // no in-flight stream to race here (ConversationItemAdded fires once
        // per completed reply), so reading the counter live is both safe and
        // correct on this path.
        const replyTurnSeq = isNativeRealtime ? totalUserTurns : currentExchangeTurnSeq;
        // item.id is the SDK's stable per-message id (responseId on the
        // realtime path). The frontend keys the bubble on it so a generation
        // that emits several assistant items no longer collapses them onto
        // one `agent-<turnSeq>` key.
        emitEvent('agent.reply', {
          text: item.textContent,
          source: item.source || 'unknown',
          turnSeq: replyTurnSeq,
          itemId: item.id ?? null,
        });
        void archiveTurn({
          role: 'tutor',
          turnId: String(item.id ?? crypto.randomUUID()),
          text: item.textContent,
          status: 'final',
          interrupted: typeof item.interrupted === 'boolean' ? item.interrupted : null,
          source: item.source || 'conversation-item',
        });
        history.addAssistantTurn(item.textContent);

        // Reply-length watchdog: measure the tutor's own verbosity so the
        // length directive can escalate if the model keeps monologuing.
        noteTutorReplyLength(item.textContent);

        // Comprehensible-input controller: measure how much of the reply
        // was actually in the target language. On a bad overshoot, refresh
        // instructions immediately so the corrective line is in place
        // before the next reply, even if no processor run lands in between.
        const measured = measureTargetShare(item.textContent, targetLang);
        lastTutorMixShare = measured;
        if (measured !== null) {
          const levelTarget = targetShareForLevel(userLevel);
          trace(
            'mix.measured',
            `share=${measured.toFixed(2)} levelTarget=${levelTarget.toFixed(2)} throttle=${mixThrottleNotches}`,
          );
          if (measured > levelTarget + 0.25) {
            refreshInstructions().catch(() => {});
          }
        }

        // Known-word coverage of the tutor's target-language speech
        // (frontier driver, 2026-11-21; replaces the OOV lint). Measure-only
        // and fire-and-forget: never blocks the reply/TTS pipeline.
        const coverageLang = targetLang;
        measureReplyCoverage(userId, coverageLang, item.textContent)
          .then((cov) => {
            if (!cov) return;
            let tally = coverageTallies.get(coverageLang);
            if (!tally) coverageTallies.set(coverageLang, (tally = new CoverageTally()));
            tally.add(cov);
            trace(
              'lexicalLint.coverage',
              `lang=${coverageLang} coverage=${cov.coverage === null ? 'na' : cov.coverage.toFixed(2)} (${cov.knownTokens}/${cov.targetTokens}) targetShare=${cov.targetShare === null ? 'na' : cov.targetShare.toFixed(2)} unknown=${cov.unknownTarget.slice(0, 8).join(',')}`,
            );
          })
          .catch(() => {});
      }
    });

    session.on(voice.AgentSessionEventTypes.MetricsCollected, (ev: any) => {
      trace('session.metrics_collected', JSON.stringify(ev.metrics || ev).substring(0, 200));
    });

    session.on(voice.AgentSessionEventTypes.FunctionToolsExecuted, (ev: any) => {
      timeline.executed((agent as any)._agentActivity?.currentSpeech, ev);
      trace('session.function_tools_executed');
      // The generation that reports a tool result is never preceded by learner
      // speech (the tool-call turn already consumed it), so without this the
      // guard would eat every tool-driven reply.
      strayGuard?.noteToolExecuted();
      liveVoiceSwitch?.onToolsExecuted();
    });

    trackLearnerCapture(session, captureStats);

    // Additional debug events for RealtimeModel
    if (isNativeRealtime) {
      session.on('UserStateChanged' as any, (ev: any) => {
        trace('session.user_state_changed', String(ev.newState));
      });
    }

    trace('session.start.begin', `roomConnected=${ctx.room.isConnected}`);

    // === START SESSION ===
    await session.start({
      room: ctx.room,
      agent,
      inputOptions: {
        participantIdentity: participant.identity,
        // 2026-07-12: room names are deterministic per user (linglang-${userId}),
        // so a page reload rejoins the SAME room/job instead of spawning a new
        // one. Default closeOnDisconnect=true tears down the AgentSession the
        // instant the old tab drops — but this job's dataReceived listener
        // (PTT) lives outside the session and keeps running, so the agent
        // silently "hears" holds/releases with no session left to reply
        // through. Nothing recreates the session on reconnect, so it stays
        // dead until the whole job is killed. Keep the session alive across
        // reconnects instead.
        closeOnDisconnect: false,
      },
    });

    // Server AudioOutput segment boundary, not a browser playback receipt.
    session.output.audio?.on('playbackStarted', () => {
      timeline.started((agent as any)._agentActivity?.currentSpeech);
    });
    session.output.audio?.on('playbackFinished', (ev: { interrupted: boolean }) => {
      timeline.playback(ev.interrupted);
    });
    trace('session.start.done');
    srsSessionStarted = true;
    observeSrsSelection(startupSrsSelection, true);
    const activity = (session as any).activity;
    if (activity) {
      trace(
        'session.activity.ready',
        `stt=${activity.stt?.constructor?.name || 'none'} tts=${activity.tts?.constructor?.name || 'none'} llm=${activity.llm?.constructor?.name || 'none'}`,
      );

      if (typeof activity.scheduleSpeech === 'function') {
        const origScheduleSpeech = activity.scheduleSpeech.bind(activity);
        activity.scheduleSpeech = ((speechHandle: any, priority: any) => {
          trace(
            'activity.scheduleSpeech',
            `speechId=${speechHandle?.id || 'unknown'} priority=${String(priority)} interrupted=${!!speechHandle?.interrupted}`,
          );
          return origScheduleSpeech(speechHandle, priority);
        }) as typeof activity.scheduleSpeech;
      }

      if (typeof activity.pipelineReplyTask === 'function') {
        const origPipelineReplyTask = activity.pipelineReplyTask.bind(activity);
        activity.pipelineReplyTask = (async (...args: any[]) => {
          const speechHandle = args[0];
          trace(
            'activity.pipelineReplyTask.start',
            `speechId=${speechHandle?.id || 'unknown'} interrupted=${!!speechHandle?.interrupted} scheduled=${!!speechHandle?.scheduled}`,
          );
          try {
            const result = await origPipelineReplyTask(...args);
            trace(
              'activity.pipelineReplyTask.done',
              `speechId=${speechHandle?.id || 'unknown'} scheduled=${!!speechHandle?.scheduled} interrupted=${!!speechHandle?.interrupted}`,
            );
            return result;
          } catch (error) {
            trace('activity.pipelineReplyTask.error', String(error));
            throw error;
          }
        }) as typeof activity.pipelineReplyTask;
      }

      if (typeof activity._pipelineReplyTaskImpl === 'function') {
        const origPipelineReplyTaskImpl = activity._pipelineReplyTaskImpl.bind(activity);
        activity._pipelineReplyTaskImpl = (async (opts: any) => {
          // Strip channel markers from LLM output before TTS + history
          const rawText = opts?.newMessage?.textContent || '';
          const cleanText = rawText.replace(/<\|channel>thought\n<channel\|>/g, '').trim();
          if (cleanText !== rawText && opts?.newMessage) {
            opts.newMessage.textContent = cleanText;
          }
          trace(
            'activity._pipelineReplyTaskImpl.start',
            `speechId=${opts?.speechHandle?.id || 'unknown'} newMessage=${JSON.stringify(cleanText || '')}`,
          );
          try {
            const result = await origPipelineReplyTaskImpl(opts);
            trace(
              'activity._pipelineReplyTaskImpl.done',
              `speechId=${opts?.speechHandle?.id || 'unknown'} scheduled=${!!opts?.speechHandle?.scheduled} interrupted=${!!opts?.speechHandle?.interrupted}`,
            );
            return result;
          } catch (error) {
            trace('activity._pipelineReplyTaskImpl.error', String(error));
            throw error;
          }
        }) as typeof activity._pipelineReplyTaskImpl;
      }

      const speechHandleProto = activity._currentSpeech
        ? Object.getPrototypeOf(activity._currentSpeech)
        : null;
      if (speechHandleProto) {
        if (
          typeof speechHandleProto._waitForScheduled === 'function' &&
          !speechHandleProto.__traceWaitForScheduledPatched
        ) {
          const origWaitForScheduled = speechHandleProto._waitForScheduled;
          speechHandleProto._waitForScheduled = function (this: any, ...args: any[]) {
            trace(
              'speechHandle._waitForScheduled',
              `speechId=${this?.id || 'unknown'} scheduled=${!!this?.scheduled}`,
            );
            return origWaitForScheduled.apply(this, args);
          };
          speechHandleProto.__traceWaitForScheduledPatched = true;
        }
        if (
          typeof speechHandleProto._waitForAuthorization === 'function' &&
          !speechHandleProto.__traceWaitForAuthorizationPatched
        ) {
          const origWaitForAuthorization = speechHandleProto._waitForAuthorization;
          speechHandleProto._waitForAuthorization = function (this: any, ...args: any[]) {
            trace(
              'speechHandle._waitForAuthorization',
              `speechId=${this?.id || 'unknown'} interrupted=${!!this?.interrupted} authorized=${!!this?._authorized}`,
            );
            return origWaitForAuthorization.apply(this, args);
          };
          speechHandleProto.__traceWaitForAuthorizationPatched = true;
        }
        if (
          typeof speechHandleProto._authorizeGeneration === 'function' &&
          !speechHandleProto.__traceAuthorizeGenerationPatched
        ) {
          const origAuthorizeGeneration = speechHandleProto._authorizeGeneration;
          speechHandleProto._authorizeGeneration = function (this: any, ...args: any[]) {
            trace(
              'speechHandle._authorizeGeneration',
              `speechId=${this?.id || 'unknown'} interrupted=${!!this?.interrupted} scheduled=${!!this?.scheduled}`,
            );
            return origAuthorizeGeneration.apply(this, args);
          };
          speechHandleProto.__traceAuthorizeGenerationPatched = true;
        }
      }
    } else {
      trace('session.activity.missing');
    }

    // === OPENING MESSAGE ===
    // 2026-07-02: greet immediately with a simple, low-latency opener — the
    // planner is still working in the background (fired above, not
    // awaited) and its "Current angle" lands in time for the *next* turn's
    // refreshInstructions(), not this one. Deciding *how* to pick up from
    // last session is the planner's job; the conversation agent's job here
    // is just a fluent, fast greeting, not synthesizing continuity from
    // raw session data (see computeOpeningLine).
    //
    // We trigger the LLM by sending a system-style user message that
    // the LLM reads as "the user has just connected." Plain "..." was
    // too vague and the LLM defaulted to a generic "Olá, tudo bem?"
    // First conversation in this language: onboarding has not finished and no
    // earlier session exists to resume. Gets the first-session opening and the
    // welcome card (config/prompts/first-session.ts). A demo visitor and a
    // first session use buildOpeningInput; a returning learner keeps the
    // frontier driver's buildOpeningCue (prior session as background).
    const firstSession = inOnboarding && !languageUndecided && !greetingContext && lastSessionEndedAt === null
      && startupMemory.source === 'none';
    const openingInput = isDemoSession || firstSession
      ? buildOpeningInput({
        isDemoSession,
        firstSession,
        nativeLanguage: usersNativeLanguage,
        targetLanguage: langConfig.name,
        greetingContext,
      })
      : buildOpeningCue(usersNativeLanguage, greetingContext);
    if (firstSession && !isDemoSession) {
      chatCards.show(buildWelcomeCard(user.nativeLanguage || 'en', langConfig.name, langConfig.nativeName));
      trace('onboarding.welcome_card', langConfig.code);
    }

    console.log('[Tutor-ED] Sending initial greeting (LLM-generated)...');
    trace('session.generateReply.opening');

    // 2026-08-08: gemini-3.1-* models refuse generateReply outright — the
    // plugin computes `mutableSession = !model.includes('3.1')` and throws
    // from generateReply when it's false (true in BOTH plugin 1.2.3 and
    // 1.5.0, so this is a property of the model, not a version drift).
    //
    // That throw canNOT be caught here: it happens inside the SDK's
    // `AgentActivity.realtimeReply` Task, which swallows it, so
    // `await session.generateReply(...)` resolves normally and a try/catch
    // around it never runs. An earlier attempt to handle this in a catch
    // block was therefore dead code. Worse, the refused call still creates
    // an orphan speech handle that produces no audio, which is visible
    // downstream as a stray/duplicated transcript bubble.
    //
    // So branch on the capability up front instead of trying to recover
    // after the fact. `midSessionChatCtxUpdate` is the same flag the plugin
    // derives from the model id, and it is already surfaced on the LLM
    // service (see the services.llm.capabilities trace above).
    const canGenerateReply = (llmService as any)?.capabilities?.midSessionChatCtxUpdate !== false;

    // The plugin configures Gemini 3.1 clientContent as initial history.
    // Sending the opening there incurs a ~50s history-phase delay. Use the
    // realtime input lane for a NEW spoken turn, like the plugin's own
    // post-history question path. A production-config probe measured
    // 50.7s for clientContent versus 0.73s for realtimeInput (same text/model).
    const seedOpeningTurn = (): boolean => {
      const realtimeSession = (agent as any)._agentActivity?.realtimeSession;
      const sendClientEvent = realtimeSession?.sendClientEvent?.bind(realtimeSession);
      if (!sendClientEvent) {
        trace('session.opening.failed', 'no realtimeSession available to seed the opening');
        return false;
      }
      sendClientEvent({
        type: 'realtime_input',
        value: { text: openingInput },
      });
      trace(
        'session.opening.seeded',
        'model refuses generateReply — queued opening as realtime text input',
      );
      return true;
    };

    if (isQwenRealtime) {
      trace('session.opening.skipped', 'qwen realtime requires user audio before response.create');
    } else if (isGemini && !canGenerateReply) {
      seedOpeningTurn();
    } else {
      try {
        await session.generateReply({ userInput: openingInput });
      } catch (err: any) {
        console.warn('[Tutor-ED] generateReply failed:', err?.message);
        // STT/TTS pipeline modes can just speak the canned greeting; a
        // realtime session falls back to seeding.
        if (isGemini) seedOpeningTurn();
        else session.say(langConfig.prompts.greeting);
      }
    }

    // === DEMO MODE: graceful session wrap-up before the hard token expiry ===
    // Only active when DEMO_SESSION_TIME_LIMIT_MS is set (the anonymous demo
    // worker only, see ROADMAP.md in the marketing-site repo — production
    // never sets this, so this block is a no-op there). Nudges the model to
    // wrap up warmly ~30s before the LiveKit token's hard TTL, then force-
    // disconnects a few seconds before the token actually expires so the
    // session ends cleanly instead of getting cut off mid-sentence.
    const demoLimitMs = process.env.DEMO_SESSION_TIME_LIMIT_MS
      ? parseInt(process.env.DEMO_SESSION_TIME_LIMIT_MS, 10)
      : null;
    if (demoLimitMs && demoLimitMs > 0) {
      const wrapUpAt = Math.max(0, demoLimitMs - 30_000);
      const hardStopAt = Math.max(0, demoLimitMs - 5_000);
      setTimeout(() => {
        trace('demo.wrapup.nudge');
        // Tell the page we're wrapping up, so it can put the create-account
        // button on screen NOW. The tutor is about to say "you can make a
        // free account" out loud, and until this existed the button didn't
        // appear until the session actually ended half a minute later,
        // leaving people asking where they were supposed to click.
        try {
          ctx.room.localParticipant?.publishData(
            new TextEncoder().encode(JSON.stringify({ type: 'linglang.demo.wrapup' })),
            { reliable: true, topic: 'linglang-demo-events' },
          );
        } catch (err: any) {
          console.warn('[Tutor-ED] demo wrap-up publish failed:', err?.message);
        }
        (async () => {
          try {
            await session.generateReply({
              userInput:
                '[system: this demo session is almost out of time — wrap up the conversation warmly in this reply, thank them, and mention they can create a free account to keep going and save their progress]',
            });
          } catch (err: any) {
            console.warn('[Tutor-ED] demo wrap-up generateReply failed:', err?.message);
          }
        })();
      }, wrapUpAt);
      setTimeout(() => {
        trace('demo.session.hardstop');
        console.log('[Tutor-ED] Demo session time limit reached, disconnecting');
        ctx.room.disconnect();
      }, hardStopAt);
    }

    // === LLM TOKEN STREAM → DASHBOARD ===
    // Subscribe to the LLM event bus and forward each text delta to the
    // dashboard as `llm.token` events. The dashboard's SSE endpoint relays
    // these to the UI so the user can read along with the audio playback.
    // The bus is process-wide, so we tag each event with the user/room for
    // the dashboard to filter.
    const roomName = ctx.room.name;
    const onLlmToken = (ev: { text: string; index: number; isStart: boolean; isEnd: boolean }) => {
      // Capture turnSeq ONCE per exchange, at the first delta of a new
      // response (isStart) — then hold it steady for every later delta of
      // the SAME stream, all the way to isEnd. Do not re-read
      // totalUserTurns on every delta: if a new/interrupting user turn
      // lands mid-stream (a real, supported feature — see the
      // speechHandle.interrupted tracing elsewhere in this file),
      // totalUserTurns bumps before this stream's isEnd, and a live read
      // would stamp the stream's tail with the wrong (newer) turnSeq,
      // breaking the frontend's `agent-${turnSeq}` bubble lookup (Task 4a
      // review finding). currentExchangeTurnSeq is also what `agent.reply`
      // above reads, so both events for one exchange always agree.
      if (ev.isStart) {
        currentExchangeTurnSeq = totalUserTurns;
      }
      emitEvent('llm.token', {
        userId,
        roomName,
        text: ev.text,
        index: ev.index,
        isStart: ev.isStart,
        isEnd: ev.isEnd,
        turnSeq: currentExchangeTurnSeq,
      });
    };
    llmEvents.on('token', onLlmToken);

    // Persist session summary on disconnect — uses planner's running summary, no extra LLM call
    ctx.room.on('disconnected', () => {
      console.log('[Tutor-ED] Session ended');
      clearInterval(planTimer);
      clearInterval(stuckWatchdog);
      llmEvents.off('token', onLlmToken);
    });
    // 2026-07-11: the summary write used to live in the 'disconnected'
    // handler as fire-and-forget — but the job process tears down ~10ms
    // after that event, killing the DB write mid-flight EVERY time (zero
    // summaries in the table despite weeks of sessions; neither the
    // success nor the failure log line ever appeared). addShutdownCallback
    // is awaited by the worker before the process exits — the write
    // actually completes here.
    ctx.addShutdownCallback(async () => {
      console.log(
        `[Tutor-ED] Capture: speechStarts=${captureStats.learnerSpeechStarts} transcripts=${captureStats.learnerTranscripts} archive=${captureStats.transcriptRetention ? 'on' : 'off (demo)'}`,
      );
      try {
        await persistSessionSummaryAsync(
          userId,
          targetLang,
          sessionStartedAt,
          runningSummary,
          history.getCanonicalTurns().slice(summaryStart),
          sessionStats,
          captureStats,
          user.nativeLanguage || 'en',
        );
      } catch {
        console.warn('[Tutor-ED] Session summary failed in shutdown');
      }
    });

    // Estimated Google API cost accrual — see lib/google-budget.ts's doc
    // comment on why this is an estimate (duration * a configurable
    // per-second rate), not real billing reconciliation. Only for sessions
    // riding the shared key (billGoogleUsage); BYO-key users are unlimited.
    // Demo sessions bill against the global demo bucket (lib/demo-budget.ts)
    // instead of their own one-off user row — see the pre-session gate
    // above for why a per-user budget doesn't cap anything for them.
    if (billGoogleUsage && geminiSessionStartedAt) {
      ctx.addShutdownCallback(async () => {
        try {
          const seconds = (Date.now() - geminiSessionStartedAt) / 1000;
          const ratePerSecond = parseInt(
            process.env.GOOGLE_REALTIME_MICROS_PER_SECOND || '350',
            10,
          );
          const micros = Math.round(seconds * ratePerSecond);
          if (isDemoSession) {
            const { recordDemoUsage } = await import('./lib/demo-budget.js');
            await recordDemoUsage(micros);
          } else {
            const { recordGoogleUsage } = await import('./lib/google-budget.js');
            await recordGoogleUsage(userId, micros);
          }
        } catch (err) {
          console.warn(
            '[Tutor-ED] Google usage accrual failed in shutdown:',
            String(err).slice(0, 120),
          );
        }
      });
    }
  },
});

// CLI entry point
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  cli.runApp(
    new WorkerOptions({
      agent: fileURLToPath(import.meta.url),
      agentName: process.env.LINGLANG_AGENT_NAME ?? 'linglang-tutor',
      initializeProcessTimeout: Number(process.env.LIVEKIT_INITIALIZE_PROCESS_TIMEOUT_MS || 10_000),
    }),
  );
}

// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
//
// Test-only harness: executes the stable worker's real transcription-routing code
// stretches (see the REAL/CONTROLLED list in realtime-independent-canonical-flow.test.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before } from 'node:test';
import ts from 'typescript';
import { AudioFrame } from '@livekit/rtc-node';
import { independentSpeechSupported } from '../../config/language-catalog.js';
import { audioPayloadRegistry, registerUserAudioSpan } from '../../stt/gemma-audio-stt.js';
import { getQwen3ASRTimeoutMs, transcribeAudioWithQwen3ASR } from '../../stt/qwen3-asr-client.js';
import { BackgroundTasks } from '../background-tasks.js';
import { priorLearnerTextsFrom } from '../grading-eligibility.js';
import { ProvisionalCaptions } from '../provisional-captions.js';
import { RealtimeIndependentStt } from '../realtime-independent-stt.js';
import { RealtimePttEnd } from '../realtime-ptt-end.js';
import { assessRealtimeTranscript } from '../realtime-transcript-guard.js';
import { RealtimeUtteranceTracker } from '../realtime-utterances.js';
import { TranscriptSummary } from '../transcript-summary.js';
import { CallTimeline } from '../call-timeline.js';
import { TranscriptDeduplicator } from '../transcript-deduplicator.js';
import { UserAudioTap } from '../user-audio-tap.js';

const source = readFileSync(new URL('../../tutor-event-driven.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('worker.ts', source, ts.ScriptTarget.Latest, true);

function statement(predicate: (node: ts.Node) => boolean): ts.Node {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (predicate(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.equal(found.length, 1, 'unique worker statement');
  return found[0]!;
}
const declares = (name: string) => (n: ts.Node) =>
  ts.isVariableStatement(n) && n.declarationList.declarations.some((d) => d.name.getText(ast) === name);
const between = (start: string, end: string) => {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `${start} .. ${end}`);
  return source.slice(a, b);
};
const through = (start: string, last: ts.Node) => {
  const a = source.indexOf(start);
  assert.ok(a >= 0 && a < last.end, start);
  return source.slice(a, last.end);
};

// Contiguous worker stretches, in source order.
const WORKER = [
  statement(declares('timeline')).getText(ast),
  ...['SpeechCreated', 'FunctionToolsExecuted'].map(name => statement(n => ts.isExpressionStatement(n) &&
    n.getText(ast).startsWith(`session.on(voice.AgentSessionEventTypes.${name},`)).getText(ast)),
  ...astStatementsForTimeline(),
  statement((n) => ts.isClassDeclaration(n) && n.name?.getText(ast) === 'ConversationHistory').getText(ast),
  'const history = new ConversationHistory(true);',
  statement(declares('useGeminiInputTranscription')).getText(ast),
  between('const rtAudioTap =', 'let rtAudioEvidenceStart = Date.now();'),
  'let rtAudioEvidenceStart = Date.now();',
  between('const rtCaptions = new ProvisionalCaptions();', '// === STRAY-GENERATION GUARD'),
  through('const commitPttAfterFinalTranscript =', statement(declares('userInputTranscribedHandler'))),
  through(
    'session.on(voice.AgentSessionEventTypes.UserInputTranscribed',
    statement((n) => ts.isExpressionStatement(n) && n.getText(ast).startsWith("ctx.room.once('disconnected', () => {\n      clearInterval(planTimer)")),
  ),
  through('const realtimePttEnd = new RealtimePttEnd(', statement(declares('pttSegmentAudioIds'))),
  statement((n) => ts.isExpressionStatement(n) && n.getText(ast).startsWith('ctx.room.on(') && n.getText(ast).includes("topic !== 'linglang.ptt'")).getText(ast),
].join('\n');

function astStatementsForTimeline() {
  const result: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isExpressionStatement(node) && /^(ctx.room.on|session.output.audio\?\.on)\(/.test(node.getText(ast)) && node.getText(ast).includes('timeline.')) {
      result.push(node.getText(ast));
    } else ts.forEachChild(node, visit);
  }
  visit(ast);
  return result;
}

const frame = (sample: number) => new AudioFrame(new Int16Array(320).fill(sample), 16000, 1, 320);

// ── loopback Qwen3-ASR endpoint (fixture, NOT the real provider) ────────────
export type AsrReply = { status?: number; body?: unknown; delayMs?: number; raw?: string };
export const asr = { requests: [] as any[], replies: [] as AsrReply[], url: '' };
const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  asr.requests.push(body);
  const reply = asr.replies.shift() ?? { body: { text: '' } };
  if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
  if (res.destroyed) return;
  res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
  res.end(reply.raw ?? JSON.stringify(reply.body));
});
const savedEnv: Record<string, string | undefined> = {};
// Controlled wall clock: advanced only by pushed audio frames, so queue ages,
// segment spans and caption pairing share one timeline. Timers stay real.
const realDateNow = Date.now.bind(Date);
export const controlled = { clock: realDateNow() };
/** Register the loopback ASR fixture and controlled clock for the calling test file. */
export function installLoopbackAsr(): void {
before(async () => {
  Date.now = () => controlled.clock;
  server.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  asr.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/audio/transcriptions`;
  for (const [k, v] of Object.entries({
    QWEN3_ASR_URL: asr.url,
    CONVERSATION_LLM_KEY: 'loopback-fixture-not-a-key',
    QWEN3_ASR_MODEL: 'qwen/qwen3-asr-0.6b',
    QWEN3_ASR_TIMEOUT_MS: '30000',
    LINGLANG_DUMP_AUDIO: undefined,
  })) {
    savedEnv[k] = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
after(() => {
  Date.now = realDateNow;
  server.closeAllConnections();
  server.close();
  for (const [k, v] of Object.entries(savedEnv)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
}

// ── worker harness ──────────────────────────────────────────────────────────
export type Options = { language?: string; native?: string; selector?: string; userId?: string; sessionId?: string; output?: object };
/** `overrides` replaces recorded boundaries with real ones (e.g. archiveTurn, runProcessor). */
export function worker(options: Options = {}, overrides: (rec: { archived: any[]; processed: any[] }) => Record<string, unknown> = () => ({})) {
  const listeners = new Map<string, Array<(...a: any[]) => any>>();
  const on = (map: Map<string, Array<(...a: any[]) => any>>) => (event: string, cb: (...a: any[]) => any) => {
    map.set(event, [...(map.get(event) ?? []), cb]);
  };
  const roomListeners = new Map<string, Array<(...a: any[]) => any>>();
  const room = {
    remoteParticipants: new Map(),
    on: on(roomListeners),
    off: () => {},
    once: on(roomListeners),
    emit: (event: string, ...args: any[]) => { for (const cb of roomListeners.get(event) ?? []) cb(...args); },
    disconnect: async () => {},
  };
  const session: any = { userData: { owner: 'fixture' }, on: on(listeners), updateOptions() {}, commitUserTurn() {}, clearUserTurn() {} };
  session.output = { audio: options.output };
  const activity = { realtimeSession: {}, currentSpeech: undefined as unknown };
  const events = { SpeechCreated: 'speech', FunctionToolsExecuted: 'tools', UserInputTranscribed: 'user_input_transcribed', UserStateChanged: 'user_state_changed', AgentStateChanged: 'agent_state_changed' };
  const rt = { commits: 0, silence: 0, async commitAudio() { this.commits++; }, sendClientEvent() { this.silence++; }, setManualTurnDetection() {}, beginManualInput() {} };
  const traces: string[] = [];
  const emitted: Array<[string, any]> = [];
  const archived: any[] = [];
  const processed: any[] = [];
  const langConfig = { code: options.language ?? 'fr', name: options.language === 'en' ? 'English' : 'French' };
  const env: Record<string, string | undefined> = { ...process.env, LINGLANG_GEMINI_TRANSCRIPTION_SOURCE: options.selector };
  const deps: Record<string, unknown> = {
    // Runtime configuration matching the stable worker (gemini-3.8-live via .env.local).
    process: { env }, isGemini: true, isNativeRealtime: true, isQwenRealtime: false, isDemoSession: false,
    llmService: { model: 'gemini-3.8-live' }, mode: 'gemini', inOnboarding: false, languageUndecided: false,
    langConfig, targetLang: langConfig.code, user: { nativeLanguage: options.native ?? 'en' }, userId: options.userId ?? 'fixture-user',
    usersNativeLanguage: options.native === 'fr' ? 'French' : 'English', evidenceSessionId: options.sessionId ?? 'fixture-session',
    ctx: { room }, session, agent: { _agentActivity: Object.assign(activity, { realtimeSession: rt }) }, voice: { AgentSessionEventTypes: events }, liveVoiceSwitch: null,
    // Real modules.
    CallTimeline, callLanguages: null,
    UserAudioTap, RealtimeIndependentStt, ProvisionalCaptions, RealtimeUtteranceTracker, RealtimePttEnd, TranscriptSummary,
    BackgroundTasks, TranscriptDeduplicator, assessRealtimeTranscript, independentSpeechSupported, priorLearnerTextsFrom, gradingDecisionLogEnabled: () => false,
    getQwen3ASRTimeoutMs, transcribeAudioWithQwen3ASR, registerUserAudioSpan, audioPayloadRegistry,
    transcriptDeduplicator: new TranscriptDeduplicator(),
    // Recorded boundaries.
    saveAudioSpan: async () => {}, // Real beta keepLearnerAudio closure runs; disk retention is a separate boundary.
    trace: (name: string, detail = '') => traces.push(`${name} ${detail}`),
    emitEvent: (name: string, payload: any) => emitted.push([name, payload]),
    archiveTurn: async (row: any) => { archived.push(row); return `evt-${archived.length}`; },
    runProcessor: async (...args: any[]) => {
      processed.push(args);
      return { analysis: { lexemes: [{ lemma: 'boire', form: 'bois' }] }, srsUpdates: [{ lemma: 'boire' }], errors: [], structuredErrors: [], grammarHints: [] };
    },
    resolveAnalysisEndpoint: () => ({ source: 'fixture', url: 'http://127.0.0.1:9/never', model: 'fixture', key: '' }),
    // Inert side effects unrelated to transcription routing.
    sessionRecap: { noteProcessorResult() {} }, getSessionId: () => options.sessionId ?? 'fixture-session',
    activeSrsSelection: null, voiceSessionClosed: false, totalUserTurns: 0, PROCESSOR_TURN_INTERVAL: 1, pendingUserTurns: [],
    sessionTargetOnly: false, mixThrottleNotches: 0, cleanRunsSinceThrottle: 0, THROTTLE_DECAY_RUNS: 3, MAX_RECENT: 10,
    recentUserTurnWords: [], recentErrorCounts: [], lastProcessorRun: null, plannerContextRevision: 0, byoProviders: null,
    sessionStats: { totalSrsUpdates: 0, allErrors: [], allHints: [] }, strayGuard: null, planTimer: undefined, stuckWatchdog: undefined,
    learnerSpeech: { note() {} }, queuePlannerSignal() {}, detectLanguageUsePreference: () => null, parsePersonaRequest: () => null,
    writePersona: async () => {}, invalidateLearnerView() {}, refreshInstructions: async () => {}, setNudge() {},
    srsInsightsEnabled: () => false, evidenceMode: () => 'off', buildEvidencePacket: () => null, runShadow: async () => null,
    lexicalCeiling: () => 12, addSubagentChat() {}, writeRuntimeStateSoon() {}, recordUtterance: async () => {},
    handleSupervisorTriggers: async () => {}, refreshDbContext: async () => {}, recomputeActiveChunkCoverage: async () => {},
    setAudioTranscript() {}, ContextManager: { writeNote: async () => {} }, saveOnboardingData: async () => {},
    console: { log() {}, warn() {}, error() {} },
  };
  Object.assign(deps, overrides({ archived, processed }));
  const body = `${WORKER}
    return {
      tap: rtAudioTap, stt: rtIndependentStt, captions: rtCaptions, native: useGeminiInputTranscription,
      cleanup: cleanupRealtimeAudio,
      state: () => ({ pttMode, pttHeld, held: pttSegmentTexts.length, closed: rtRealtimeCleanupStarted, totalUserTurns }),
      close: () => { voiceSessionClosed = true; },
      switchLanguage: (code) => { langConfig.code = code; targetLang = code; },
    };`;
  const js = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const api = new Function(...Object.keys(deps), js)(...Object.values(deps));
  const fire = (event: string, ev: any) => Promise.all((listeners.get(event) ?? []).map((cb) => cb(ev)));
  const push = (sample: number) => {
    controlled.clock += 20; // one 20ms frame of wall clock per pushed frame
    (api.tap as any).push(frame(sample));
  };
  const speak = (ms = 600, sample = 1500) => { for (let t = 0; t < ms; t += 20) push(sample); };
  const quiet = (ms = 700) => { for (let t = 0; t < ms; t += 20) push(0); };
  const ptt = (msg: object) => room.emit('dataReceived', new TextEncoder().encode(JSON.stringify(msg)), null, null, 'linglang.ptt');
  const gemini = (itemId: string, transcript: string, isFinal = true) =>
    fire(events.UserInputTranscribed, { itemId, transcript, isFinal });
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    await api.stt?.drain();
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  const finals = () => emitted.filter(([n]) => n === 'user.transcript').map(([, p]) => p);
  const finalRows = () => archived.filter((r) => r.status === 'final');
  return { api, rt, room, fire, activity, traces, emitted, archived, processed, speak, quiet, ptt, gemini, settle, finals, finalRows, langConfig, now: () => controlled.clock };
}

// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import { Future, llm, log, shortuuid, stream } from '@livekit/agents';
import { AudioFrame, AudioResampler } from '@livekit/rtc-node';
import WebSocket from 'ws';
import { estimateQwenRealtimeCostUsd } from '../lib/qwen-realtime-usage.js';
import type { QwenRealtimeUsage } from '../lib/qwen-realtime-usage.js';

const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;
const CHANNELS = 1;

type SendableEvent = Record<string, unknown> & { type: string };

interface QwenRealtimeOptions {
  apiKey: string;
  model?: string;
  endpoint?: string;
  workspaceId?: string;
  region?: string;
  voice?: string;
  instructions?: string;
  turnDetection?: 'server_vad' | 'manual';
  maxTokens?: number;
  temperature?: number;
  /**
   * Names of function tools forwarded to the provider and honoured when it
   * calls them. Everything else on the agent stays local: this adapter had
   * never exercised tools, so exposure is an explicit allowlist, not "all".
   */
  exposedToolNames?: readonly string[];
}

/**
 * Opt-in switch (integration hold 2026-11-15): Qwen tool forwarding is OFF
 * unless LINGLANG_QWEN_REALTIME_TOOLS=on|1|true|yes. The real-provider probe
 * applied a confirmed switch in only 6/8 runs and in the other 2 the model
 * said it had switched without calling the tool. Until that is fixed and
 * re-validated, Qwen keeps the pre-tool wire behaviour and the truthful
 * "change it in the app" advisory.
 */
export function qwenRealtimeToolsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = (env.LINGLANG_QWEN_REALTIME_TOOLS ?? '').trim().toLowerCase();
  return ['on', '1', 'true', 'yes'].includes(value);
}

interface QwenGeneration {
  messageChannel: stream.StreamChannel<llm.MessageGeneration>;
  functionChannel: stream.StreamChannel<llm.FunctionCall>;
  textChannel: stream.StreamChannel<string>;
  audioChannel: stream.StreamChannel<AudioFrame>;
  outputAudioRemainder: Buffer;
  responseId: string;
  /** Provider response id once `response.created` names it. */
  providerResponseId?: string;
  /** Provider-side cancel/interrupt: later function calls from it are dropped. */
  cancelled?: boolean;
  outputText: string;
  pendingText: string;
  createdAt: number;
  firstAudioAt?: number;
  completedAt?: number;
  done: boolean;
}

export class QwenRealtimeModel extends llm.RealtimeModel {
  readonly options: Required<
    Omit<QwenRealtimeOptions, 'endpoint' | 'workspaceId' | 'exposedToolNames'>
  > & {
    exposedToolNames: readonly string[];
    endpoint?: string;
    workspaceId?: string;
  };

  constructor(options: QwenRealtimeOptions) {
    super({
      messageTruncation: false,
      turnDetection: true,
      userTranscription: true,
      // Qwen never answers a function result by itself: the client must send
      // function_call_output and then response.create. With this false the
      // SDK delivers the output through updateChatCtx() and then calls
      // generateReply(), which is exactly that sequence.
      autoToolReplyGeneration: false,
      audioOutput: true,
      manualFunctionCalls: false,
      midSessionChatCtxUpdate: false,
      midSessionInstructionsUpdate: true,
      midSessionToolsUpdate: true,
      perResponseToolChoice: false,
    });

    this.options = {
      apiKey: options.apiKey,
      model: options.model || 'qwen3.8-omni-flash-realtime',
      region: options.region || 'ap-southeast-1',
      endpoint: options.endpoint,
      workspaceId: options.workspaceId,
      voice: options.voice || 'Tina',
      instructions: options.instructions || '',
      turnDetection: options.turnDetection || 'server_vad',
      maxTokens: options.maxTokens || 512,
      temperature: options.temperature ?? 0.6,
      exposedToolNames: qwenRealtimeToolsEnabled() ? [...(options.exposedToolNames ?? [])] : [],
    };
  }

  get model(): string {
    return this.options.model;
  }

  get provider(): string {
    return 'qwen-model-studio';
  }

  label(): string {
    return 'qwen.RealtimeModel';
  }

  session(): llm.RealtimeSession {
    return new QwenRealtimeSession(this);
  }

  async close(): Promise<void> {}
}

export class QwenRealtimeSession extends llm.RealtimeSession {
  #logger = log();
  #model: QwenRealtimeModel;
  #chatCtx = llm.ChatContext.empty();
  #tools = llm.ToolContext.empty();
  #ws?: WebSocket;
  #closed = false;
  #sessionReady?: Future<void>;
  #pendingEvents: SendableEvent[] = [];
  #currentGeneration?: QwenGeneration;
  #pendingGeneration?: Future<llm.GenerationCreatedEvent>;
  #inputResampler?: AudioResampler;
  #inputResamplerRate?: number;
  #manualTurnDetection: boolean;
  #manualInputOpen = false;
  #instructions: string;
  #responseActive = false;
  #responseCreatePending = false;
  #cancelPending = false;
  /** A reply was requested while a response was still running; start it when that one ends. */
  #replyAfterResponse = false;
  /** Provider-format tool declarations currently sent (allowlisted only). */
  #providerTools: Record<string, unknown>[] = [];
  /** Calls handed to the SDK; `answered` once any output reached the provider. */
  #calls = new Map<string, { name: string; answered: boolean }>();
  #inputTurns = 0;

  constructor(realtimeModel: QwenRealtimeModel) {
    super(realtimeModel);
    this.#model = realtimeModel;
    this.#manualTurnDetection = realtimeModel.options.turnDetection === 'manual';
    this.#instructions = realtimeModel.options.instructions;
    this.#connect();
  }

  get chatCtx(): llm.ChatContext {
    return this.#chatCtx.copy();
  }

  get tools(): llm.ToolContext {
    return this.#tools.copy();
  }

  async updateInstructions(instructions: string): Promise<void> {
    this.#instructions = instructions;
    this.#sendSessionUpdate();
  }

  async updateChatCtx(chatCtx: llm.ChatContext): Promise<void> {
    this.#chatCtx = chatCtx.copy();
    // Mid-session history is not mirrored to the provider (the provider holds
    // its own conversation); the one item it must receive is the result of a
    // call it made, keyed by the provider's own call id.
    for (const item of this.#chatCtx.items) {
      if (item.type !== 'function_call_output') continue;
      const call = this.#calls.get(item.callId);
      if (!call || call.answered) continue;
      call.answered = true;
      this.#sendFunctionOutput(item.callId, item.output);
    }
  }

  #sendFunctionOutput(callId: string, output: string): void {
    this.#queueOrSend({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: callId, output },
    });
  }

  /**
   * Count of learner audio buffers the provider has committed. It moves when
   * the learner speaks, independent of any transcript, so a caller can tell
   * "a new learner turn happened" without matching words.
   */
  get learnerInputTurns(): number {
    return this.#inputTurns;
  }

  async updateTools(tools: llm.ToolContext): Promise<void> {
    this.#tools = tools.copy();
    const next = this.#buildProviderTools();
    if (JSON.stringify(next) === JSON.stringify(this.#providerTools)) return;
    this.#providerTools = next;
    this.#sendSessionUpdate();
  }

  /** Only allowlisted function tools reach the provider, in its nested shape. */
  #buildProviderTools(): Record<string, unknown>[] {
    const allowed = new Set(this.#model.options.exposedToolNames);
    if (allowed.size === 0) return [];
    const declared: Record<string, unknown>[] = [];
    for (const tool of this.#tools.flatten()) {
      if (!llm.isFunctionTool(tool) || !allowed.has(tool.name)) continue;
      try {
        declared.push({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: llm.toJsonSchema(tool.parameters),
          },
        });
      } catch (error) {
        this.#logger.error({ err: error, name: tool.name }, 'Qwen realtime cannot declare tool');
      }
    }
    return declared;
  }

  updateOptions(_options: { toolChoice?: llm.ToolChoice | null }): void {}

  setManualTurnDetection(manual: boolean): void {
    if (this.#manualTurnDetection === manual) return;
    this.#manualTurnDetection = manual;
    this.#manualInputOpen = false;
    this.#queueOrSend({ type: 'input_audio_buffer.clear' });
    this.#sendSessionUpdate();
  }

  beginManualInput(): void {
    if (this.#manualTurnDetection) this.#manualInputOpen = true;
  }

  pushAudio(frame: AudioFrame): void {
    if (this.#responseActive && this.#currentGeneration && !this.#currentGeneration.done) {
      if (this.#manualTurnDetection && !this.#manualInputOpen) return;
      if (!this.#manualTurnDetection && !this.#frameHasInterruptingAudio(frame)) return;
      this.#queueOrSend({ type: 'response.cancel' });
      this.#responseActive = false;
      this.#responseCreatePending = false;
      this.#cancelPending = true;
      this.#finishCurrentGeneration(true);
      return;
    }
    if (this.#cancelPending) return;
    for (const resampled of this.#resampleAudio(frame)) {
      this.#queueOrSend({
        type: 'input_audio_buffer.append',
        audio: Buffer.from(
          resampled.data.buffer,
          resampled.data.byteOffset,
          resampled.data.byteLength,
        ).toString('base64'),
      });
    }
  }

  async generateReply(
    instructions?: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<llm.GenerationCreatedEvent> {
    if (instructions) await this.updateInstructions(instructions);
    if (this.#pendingGeneration && !this.#pendingGeneration.done) {
      this.#pendingGeneration.reject(new Error('Superseded by new generateReply call'));
    }
    const fut = new Future<llm.GenerationCreatedEvent>();
    this.#pendingGeneration = fut;
    const onAbort = () => {
      void this.interrupt();
      if (!fut.done) fut.reject(new Error('generateReply aborted'));
    };
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, { once: true });

    this.#createResponse(true);
    // Cleanup only: the caller owns the rejection. A bare `.finally()` chain
    // would re-throw it as an unhandled rejection when a reply is superseded,
    // aborted or the session closes mid-reply (routine once tool results
    // trigger replies).
    const cleanup = () => options.signal?.removeEventListener('abort', onAbort);
    fut.await.then(cleanup, cleanup);
    return fut.await;
  }

  async commitAudio(): Promise<void> {
    this.#manualInputOpen = false;
    this.#queueOrSend({ type: 'input_audio_buffer.commit' });
  }

  async clearAudio(): Promise<void> {
    this.#manualInputOpen = false;
    this.#queueOrSend({ type: 'input_audio_buffer.clear' });
  }

  async interrupt(): Promise<void> {
    this.#replyAfterResponse = false;
    if (this.#responseActive) {
      this.#queueOrSend({ type: 'response.cancel' });
      this.#responseActive = false;
      this.#responseCreatePending = false;
      this.#cancelPending = true;
    }
    this.#finishCurrentGeneration(true);
  }

  async truncate(_options: {
    messageId: string;
    audioEndMs: number;
    modalities?: ('text' | 'audio')[];
    audioTranscript?: string;
  }): Promise<void> {}

  override async close(): Promise<void> {
    await super.close();
    this.#closed = true;
    this.#inputResampler?.close();
    if (this.#pendingGeneration && !this.#pendingGeneration.done) {
      this.#pendingGeneration.reject(new Error('Qwen realtime session closed'));
    }
    this.#finishCurrentGeneration(true);
    await new Promise<void>((resolve) => {
      const ws = this.#ws;
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      ws.once('close', () => resolve());
      ws.close(1000, 'session closed');
      setTimeout(resolve, 1000).unref();
    });
  }

  #endpoint(): string {
    const { endpoint, workspaceId, region, model } = this.#model.options;
    const base =
      endpoint ||
      (workspaceId
        ? `wss://${workspaceId}.${region}.maas.aliyuncs.com/api-ws/v1/realtime`
        : 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime');
    return `${base}${base.includes('?') ? '&' : '?'}model=${encodeURIComponent(model)}`;
  }

  #connect(): void {
    this.#sessionReady = new Future<void>();
    const ws = new WebSocket(this.#endpoint(), {
      headers: { Authorization: `Bearer ${this.#model.options.apiKey}` },
      handshakeTimeout: 15_000,
    });
    this.#ws = ws;

    ws.on('message', (raw) => this.#handleRawMessage(raw));
    ws.on('error', (error) => this.#emitError(error, true));
    ws.on('close', (code, reason) => {
      if (!this.#closed && code !== 1000) {
        this.#emitError(
          new Error(`Qwen realtime socket closed: ${code} ${reason.toString()}`),
          true,
        );
      }
    });
  }

  #sendSessionUpdate(): void {
    this.#queueOrSend({
      type: 'session.update',
      session: {
        modalities: ['text', 'audio'],
        instructions: this.#instructions,
        turn_detection: this.#manualTurnDetection
          ? null
          : { type: 'server_vad', threshold: 0.5, silence_duration_ms: 800 },
        input_audio_transcription: { model: 'qwen3-asr-flash-realtime' },
        max_tokens: this.#model.options.maxTokens,
        temperature: this.#model.options.temperature,
        ...(this.#providerTools.length > 0 ? { tools: this.#providerTools } : {}),
        audio: {
          input: {
            format: {
              type: 'pcm',
              sample_rate: INPUT_SAMPLE_RATE,
              sample_format: 's16le',
              channels: CHANNELS,
              packing: 'interleaved',
              channel_layout: 'mono',
            },
          },
          output: {
            voice: this.#model.options.voice,
            format: { type: 'pcm', sample_rate: OUTPUT_SAMPLE_RATE },
          },
        },
      },
    });
  }

  #queueOrSend(event: SendableEvent): void {
    const ws = this.#ws;
    if (
      !ws ||
      ws.readyState !== WebSocket.OPEN ||
      (!this.#sessionReady?.done && event.type !== 'session.update')
    ) {
      this.#pendingEvents.push(event);
      return;
    }
    ws.send(JSON.stringify(event));
  }

  #flushPending(): void {
    const events = this.#pendingEvents.splice(0);
    for (const event of events) this.#queueOrSend(event);
  }

  #createResponse(deferIfActive = false): void {
    if (this.#responseActive || this.#responseCreatePending) {
      // The provider runs one response at a time. A tool result can arrive
      // while the response that made the call has not reported done yet:
      // remember the request instead of losing it (and leaving the caller's
      // generateReply pending forever).
      if (deferIfActive && this.#responseActive) this.#replyAfterResponse = true;
      return;
    }
    // A call whose execution was interrupted never gets a real result. Close
    // it explicitly so the provider history stays well formed; a later real
    // result for the same call is then ignored (answered=true).
    for (const [callId, call] of this.#calls) {
      if (call.answered) continue;
      call.answered = true;
      this.#sendFunctionOutput(
        callId,
        JSON.stringify({ ok: false, note: 'The call was interrupted and was not carried out.' }),
      );
    }
    this.#responseCreatePending = true;
    this.#queueOrSend({
      type: 'response.create',
      response: {
        modalities: ['audio', 'text'],
        voice: this.#model.options.voice,
      },
    });
  }

  #handleRawMessage(raw: WebSocket.RawData): void {
    let event: any;
    try {
      event = JSON.parse(raw.toString());
    } catch (error) {
      this.#emitError(new Error('Qwen realtime returned a non-JSON event'), false);
      return;
    }

    if (process.env.LINGLANG_QWEN_REALTIME_TRACE_EVENTS === '1') {
      const usage = event.response?.usage || event.usage;
      console.log(
        '[QwenRealtimeEvent]',
        JSON.stringify({
          type: event.type,
          responseId: event.response?.id ?? event.response_id,
          itemId: event.item?.id ?? event.item_id,
          partType: event.part?.type,
          deltaChars:
            typeof event.delta === 'string' && !String(event.type).includes('audio')
              ? event.delta.length
              : undefined,
          audioBytes:
            event.type === 'response.audio.delta' && typeof event.delta === 'string'
              ? Buffer.from(event.delta, 'base64').length
              : undefined,
          modalities: event.response?.modalities,
          status: event.response?.status,
          usage: usage
            ? {
                input: usage.input_tokens,
                output: usage.output_tokens,
                outputAudio: usage.output_tokens_details?.audio_tokens,
              }
            : undefined,
        }),
      );
    }

    switch (event.type) {
      case 'session.created':
        this.#sendSessionUpdate();
        break;
      case 'session.updated':
        if (this.#sessionReady && !this.#sessionReady.done) this.#sessionReady.resolve();
        this.#flushPending();
        break;
      case 'input_audio_buffer.speech_started':
        this.emit('input_speech_started', {} as llm.InputSpeechStartedEvent);
        break;
      case 'input_audio_buffer.speech_stopped':
        this.emit('input_speech_stopped', {
          userTranscriptionEnabled: true,
        } as llm.InputSpeechStoppedEvent);
        break;
      case 'input_audio_buffer.committed':
        this.#inputTurns += 1;
        if (this.#manualTurnDetection) this.#createResponse();
        break;
      case 'response.created': {
        this.#responseActive = true;
        this.#responseCreatePending = false;
        const gen = this.#ensureGeneration();
        if (typeof event.response?.id === 'string') gen.providerResponseId = event.response.id;
        break;
      }
      case 'response.output_item.added':
        this.#ensureGeneration();
        break;
      case 'response.function_call_arguments.done':
        this.#handleFunctionCall({
          responseId: event.response_id,
          callId: event.call_id,
          name: event.name,
          args: event.arguments,
        });
        break;
      case 'response.output_item.done':
        if (event.item?.type === 'function_call') {
          this.#handleFunctionCall({
            responseId: event.response_id,
            callId: event.item.call_id,
            name: event.item.name,
            args: event.item.arguments,
          });
        }
        break;
      case 'conversation.item.input_audio_transcription.completed':
        // Qwen's realtime ASR is useful for latency and debugging, but in
        // LingLang it is not canonical learning evidence. Let the independent
        // Qwen3-ASR path publish verified learner turns; emitting this through
        // AgentSession would insert a raw user turn and can trigger a second
        // response for the same PTT release.
        break;
      case 'response.audio_transcript.delta':
      case 'response.text.delta':
        this.#writeText(event.delta);
        break;
      case 'response.audio.delta':
        this.#writeAudio(event.delta);
        break;
      case 'response.done':
        for (const item of Array.isArray(event.response?.output) ? event.response.output : []) {
          if (item?.type !== 'function_call') continue;
          this.#handleFunctionCall({
            responseId: event.response?.id,
            callId: item.call_id,
            name: item.name,
            args: item.arguments,
          });
        }
        this.#responseActive = false;
        this.#responseCreatePending = false;
        this.#cancelPending = false;
        this.#emitMetrics(event.response?.usage || event.usage || null);
        this.#finishCurrentGeneration(false);
        if (this.#replyAfterResponse) {
          this.#replyAfterResponse = false;
          this.#createResponse();
        }
        break;
      case 'error':
        if (this.#isBenignCancelError(event.error)) {
          this.#responseActive = false;
          this.#responseCreatePending = false;
          this.#cancelPending = false;
          break;
        }
        this.#emitError(new Error(JSON.stringify(event.error || {})), false);
        break;
      default:
        break;
    }
  }

  /**
   * Hand one provider function call to the SDK. A call is real only while the
   * response that made it is still live: after a barge-in, cancel, or close
   * the model's half-finished intent must not execute.
   */
  #handleFunctionCall(call: {
    responseId?: unknown;
    callId?: unknown;
    name?: unknown;
    args?: unknown;
  }): void {
    const { callId, name, args } = call;
    if (typeof callId !== 'string' || !callId || typeof name !== 'string' || !name) return;
    if (this.#calls.has(callId)) return;
    const gen = this.#currentGeneration;
    if (this.#closed || !gen || gen.done || gen.cancelled || this.#cancelPending) {
      this.#logger.warn({ name }, 'Qwen realtime dropped a function call from a dead response');
      return;
    }
    if (
      typeof call.responseId === 'string' &&
      gen.providerResponseId &&
      call.responseId !== gen.providerResponseId
    ) {
      this.#logger.warn({ name }, 'Qwen realtime dropped a function call from another response');
      return;
    }
    const declared = this.#providerTools.some(
      (tool) => (tool.function as { name?: string } | undefined)?.name === name,
    );
    if (!declared) {
      // Never run a tool the provider was not offered. Tell it, so its
      // history is closed rather than silently left open.
      this.#calls.set(callId, { name, answered: true });
      this.#logger.warn({ name }, 'Qwen realtime refused an undeclared function call');
      this.#sendFunctionOutput(
        callId,
        JSON.stringify({ ok: false, note: 'That tool is not available.' }),
      );
      return;
    }
    const argText = typeof args === 'string' ? args.trim() : '';
    if (!argText || argText.length > 4096) {
      this.#calls.set(callId, { name, answered: true });
      this.#logger.warn({ name }, 'Qwen realtime refused a function call with unusable arguments');
      this.#sendFunctionOutput(
        callId,
        JSON.stringify({ ok: false, note: 'The call had no usable arguments.' }),
      );
      return;
    }
    this.#calls.set(callId, { name, answered: false });
    void gen.functionChannel.write(llm.FunctionCall.create({ callId, name, args: argText }));
  }

  #ensureGeneration(): QwenGeneration {
    if (this.#currentGeneration && !this.#currentGeneration.done) return this.#currentGeneration;

    const responseId = shortuuid('QR_');
    const generation: QwenGeneration = {
      messageChannel: stream.createStreamChannel<llm.MessageGeneration>(),
      functionChannel: stream.createStreamChannel<llm.FunctionCall>(),
      textChannel: stream.createStreamChannel<string>(),
      audioChannel: stream.createStreamChannel<AudioFrame>(),
      outputAudioRemainder: Buffer.alloc(0),
      responseId,
      outputText: '',
      pendingText: '',
      createdAt: Date.now(),
      done: false,
    };
    this.#currentGeneration = generation;

    generation.messageChannel.write({
      messageId: responseId,
      textStream: generation.textChannel.stream(),
      audioStream: generation.audioChannel.stream(),
      modalities: Promise.resolve(['audio', 'text']),
    });

    const created: llm.GenerationCreatedEvent = {
      messageStream: generation.messageChannel.stream(),
      functionStream: generation.functionChannel.stream(),
      userInitiated: Boolean(this.#pendingGeneration),
      responseId,
    };
    if (this.#pendingGeneration && !this.#pendingGeneration.done) {
      this.#pendingGeneration.resolve(created);
      this.#pendingGeneration = undefined;
    }
    this.emit('generation_created', created);
    return generation;
  }

  #writeText(delta: unknown): void {
    if (typeof delta !== 'string' || !delta) return;
    const gen = this.#ensureGeneration();
    gen.outputText += delta;
    if (!gen.firstAudioAt) {
      gen.pendingText += delta;
      return;
    }
    void gen.textChannel.write(delta);
  }

  #writeAudio(delta: unknown): void {
    if (typeof delta !== 'string' || !delta) return;
    const gen = this.#ensureGeneration();
    if (!gen.firstAudioAt) {
      gen.firstAudioAt = Date.now();
      if (gen.pendingText) {
        void gen.textChannel.write(gen.pendingText);
        gen.pendingText = '';
      }
    }
    gen.outputAudioRemainder = Buffer.concat([
      gen.outputAudioRemainder,
      Buffer.from(delta, 'base64'),
    ]);
    const bytesPerFrame = (OUTPUT_SAMPLE_RATE / 20) * CHANNELS * 2;
    while (gen.outputAudioRemainder.length >= bytesPerFrame) {
      const frameBytes = gen.outputAudioRemainder.subarray(0, bytesPerFrame);
      gen.outputAudioRemainder = gen.outputAudioRemainder.subarray(bytesPerFrame);
      const frame = this.#audioFrameFromPcm(frameBytes);
      void gen.audioChannel.write(frame);
    }
  }

  #finishCurrentGeneration(cancelled: boolean): void {
    const gen = this.#currentGeneration;
    if (!gen || gen.done) return;
    gen.done = true;
    if (cancelled) gen.cancelled = true;
    gen.completedAt = Date.now();
    if (gen.outputAudioRemainder.length >= CHANNELS * 2) {
      const completeBytes = gen.outputAudioRemainder.subarray(
        0,
        gen.outputAudioRemainder.length - (gen.outputAudioRemainder.length % (CHANNELS * 2)),
      );
      if (completeBytes.length > 0) {
        void gen.audioChannel.write(this.#audioFrameFromPcm(completeBytes));
      }
    }
    gen.outputAudioRemainder = Buffer.alloc(0);
    void gen.textChannel.close();
    void gen.audioChannel.close();
    void gen.functionChannel.close();
    void gen.messageChannel.close();
    if (cancelled && this.#pendingGeneration && !this.#pendingGeneration.done) {
      this.#pendingGeneration.reject(new Error('Qwen realtime generation cancelled'));
      this.#pendingGeneration = undefined;
    }
  }

  #emitMetrics(usage: QwenRealtimeUsage | null): void {
    const gen = this.#currentGeneration;
    if (!gen || !usage) return;
    const completedAt = Date.now();
    const durationMs = completedAt - gen.createdAt;
    const cost = estimateQwenRealtimeCostUsd(usage);
    this.emit('metrics_collected', {
      type: 'realtime_model_metrics',
      timestamp: gen.createdAt,
      requestId: gen.responseId,
      ttftMs: gen.firstAudioAt ? gen.firstAudioAt - gen.createdAt : -1,
      durationMs,
      cancelled: false,
      label: 'qwen_realtime',
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      totalTokens: (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0),
      tokensPerSecond: durationMs > 0 ? (usage.output_tokens ?? 0) / (durationMs / 1000) : 0,
      inputTokenDetails: {
        textTokens: usage.input_tokens_details?.text_tokens ?? 0,
        audioTokens: usage.input_tokens_details?.audio_tokens ?? 0,
        cachedTokens: 0,
        imageTokens: 0,
        cachedTokensDetails: {
          textTokens: 0,
          audioTokens: 0,
          imageTokens: 0,
        },
      },
      outputTokenDetails: {
        textTokens: usage.output_tokens_details?.text_tokens ?? 0,
        audioTokens: usage.output_tokens_details?.audio_tokens ?? 0,
      },
      metadata: {
        modelProvider: this.#model.provider,
        modelName: this.#model.model,
      },
      qwenCostUsd: cost.totalUsd,
      qwenCostBreakdownUsd: cost,
    });
  }

  #emitError(error: Error, recoverable: boolean): void {
    this.#logger.error({ err: error }, 'Qwen realtime error');
    this.emit('error', {
      type: 'realtime_model_error',
      timestamp: Date.now(),
      label: this.#model.label(),
      error,
      recoverable,
    } as llm.RealtimeModelError);
  }

  #isBenignCancelError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const message =
      'message' in error ? String((error as { message?: unknown }).message ?? '') : '';
    return (
      message.includes('Cannot cancel response before response.created') ||
      message.includes('Conversation has none active response')
    );
  }

  #audioFrameFromPcm(bytes: Buffer): AudioFrame {
    const samples = bytes.byteLength / 2;
    const samplesPerChannel = samples / CHANNELS;
    if (
      !Number.isFinite(samplesPerChannel) ||
      samplesPerChannel <= 0 ||
      samplesPerChannel % 1 !== 0
    ) {
      throw new Error(`Invalid Qwen realtime PCM frame length: ${bytes.byteLength}`);
    }
    const data = new Int16Array(samples);
    data.set(new Int16Array(bytes.buffer, bytes.byteOffset, samples));
    return new AudioFrame(data, OUTPUT_SAMPLE_RATE, CHANNELS, samplesPerChannel);
  }

  #frameHasInterruptingAudio(frame: AudioFrame): boolean {
    let sumSquares = 0;
    let peak = 0;
    const samples = frame.data.length;
    for (let i = 0; i < samples; i += 1) {
      const sample = frame.data[i] ?? 0;
      const abs = Math.abs(sample);
      peak = Math.max(peak, abs);
      sumSquares += sample * sample;
    }
    const rms = samples > 0 ? Math.sqrt(sumSquares / samples) : 0;
    return peak >= 250 && rms >= 20;
  }

  *#resampleAudio(frame: AudioFrame): Generator<AudioFrame> {
    if (this.#inputResampler && frame.sampleRate !== this.#inputResamplerRate) {
      this.#inputResampler.close();
      this.#inputResampler = undefined;
      this.#inputResamplerRate = undefined;
    }
    if (
      !this.#inputResampler &&
      (frame.sampleRate !== INPUT_SAMPLE_RATE || frame.channels !== CHANNELS)
    ) {
      this.#inputResampler = new AudioResampler(frame.sampleRate, INPUT_SAMPLE_RATE, CHANNELS);
      this.#inputResamplerRate = frame.sampleRate;
    }
    if (this.#inputResampler) {
      for (const resampled of this.#inputResampler.push(frame)) yield resampled;
    } else {
      yield frame;
    }
  }
}

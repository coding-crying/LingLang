"""Pipeline assembly from a Node-authenticated private bootstrap.

Not an authentication boundary: only pass the result of ProductSession.claim.
No environment fallback, probe prompt, learner guessing, or persistence here.
"""
from dataclasses import dataclass
from typing import Any
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.pipeline.pipeline import Pipeline
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair, LLMUserAggregatorParams
from pipecat.services.google.gemini_live.llm import GeminiLiveLLMService, GeminiVADParams

@dataclass
class ProductPipeline:
    pipeline: Pipeline
    context: LLMContext
    llm: Any
    user_aggregator: Any
    assistant_aggregator: Any
    stt: Any = None
    tts: Any = None

def _compatible_speech_services():
    """OpenAI-*compatible* speech services for self-hosted servers.

    pipecat 1.7's OpenAI classes assume api.openai.com: the STT asserts a
    language is set (so automatic detection, which code-switching needs,
    raised an empty AssertionError on every turn) and the TTS rejects any
    voice outside OpenAI's 13 (so Kokoro/Piper voices never synthesised).
    These subclasses change only those two checks.
    """
    from openai import BadRequestError
    from pipecat.frames.frames import ErrorFrame, TTSAudioRawFrame
    from pipecat.services.openai.stt import OpenAISTTService
    from pipecat.services.openai.tts import OpenAITTSService
    from pipecat.services.settings import assert_given

    class CompatibleSTTService(OpenAISTTService):
        async def _transcribe(self, audio: bytes):
            if self._settings.language is not None:
                return await super()._transcribe(audio)
            kwargs = {'file': ('audio.wav', audio, 'audio/wav'), 'model': self._settings.model}
            if self._settings.prompt is not None:
                kwargs['prompt'] = self._settings.prompt
            if self._settings.temperature is not None:
                kwargs['temperature'] = self._settings.temperature
            # No `language`: the server auto-detects per utterance.
            return await self._client.audio.transcriptions.create(**kwargs)

    class CompatibleTTSService(OpenAITTSService):
        async def run_tts(self, text: str, context_id: str):
            voice = assert_given(self._settings.voice)
            if not voice:
                yield ErrorFrame(error='TTS voice must be specified')
                return
            params = {'input': text, 'model': self._settings.model, 'voice': voice, 'response_format': 'pcm'}
            if self._settings.speed:
                params['speed'] = self._settings.speed
            try:
                async with self._client.audio.speech.with_streaming_response.create(**params) as r:
                    if r.status_code != 200:
                        yield ErrorFrame(error=f'Error getting audio (status: {r.status_code}, error: {await r.text()})')
                        return
                    await self.start_tts_usage_metrics(text)
                    async for chunk in r.iter_bytes(self.chunk_size):
                        if chunk:
                            await self.stop_ttfb_metrics()
                            yield TTSAudioRawFrame(chunk, self.sample_rate, 1, context_id=context_id)
            except BadRequestError as e:
                yield ErrorFrame(error=f'TTS request rejected: {e}')

    return CompatibleSTTService, CompatibleTTSService


def build_product_pipeline(transport, bootstrap: dict) -> ProductPipeline:
    from urllib.parse import urlsplit
    from pipecat.services.openai.llm import OpenAILLMService
    OpenAISTTService, OpenAITTSService = _compatible_speech_services()

    for field in ('sessionId','userId','language','prompt'):
        if not isinstance(bootstrap.get(field),str) or not bootstrap[field].strip():
            raise ValueError(f'Missing authenticated bootstrap {field}')
    providers = bootstrap.get('providers',{})
    mode = providers.get('mode')
    if mode not in ('gemini','cascade'):
        raise ValueError('Explicit provider mode required')
    messages = bootstrap.get('messages',[])
    if not isinstance(messages,list) or any(not isinstance(m,dict) or m.get('role') not in ('user','assistant') or not isinstance(m.get('content'),str) for m in messages):
        raise ValueError('Invalid conversation history')
    context = LLMContext(messages=[{'role':'system','content':bootstrap['prompt']}, *messages])
    stt = tts = None
    if mode == 'gemini':
        config = providers.get('gemini',{})
        if not config.get('apiKey') or not config.get('model'):
            raise ValueError('Explicit Gemini key and model required')
        llm = GeminiLiveLLMService(api_key=config['apiKey'], system_instruction=bootstrap['prompt'], settings=GeminiLiveLLMService.Settings(model=config['model'],vad=GeminiVADParams(disabled=True)))
    else:
        for name in ('llm','stt','tts'):
            config = providers.get(name,{})
            url = urlsplit(config.get('baseUrl',''))
            if url.scheme not in ('http','https') or not url.hostname or url.username or url.password or not config.get('model'):
                raise ValueError(f'Explicit {name} endpoint and model required')
        if not providers['tts'].get('voice'):
            raise ValueError('Explicit TTS voice required')
        def credentials(name):
            p = providers[name]
            return dict(base_url=p['baseUrl'],api_key=p.get('apiKey') or 'unused')
        extra_body = providers['llm'].get('extraBody')
        if extra_body is not None and not isinstance(extra_body, dict):
            raise ValueError('LLM extraBody must be an object')
        # Deployment-only knob (LINGLANG_LLM_EXTRA_BODY), e.g. reasoning off on llama.cpp.
        llm_settings = OpenAILLMService.Settings(model=providers['llm']['model'], **({'extra': {'extra_body': extra_body}} if extra_body else {}))
        llm = OpenAILLMService(**credentials('llm'),settings=llm_settings)
        # Automatic language detection preserves native/target code-switching.
        stt = OpenAISTTService(**credentials('stt'),settings=OpenAISTTService.Settings(model=providers['stt']['model'],language=None))
        tts = OpenAITTSService(**credentials('tts'),settings=OpenAITTSService.Settings(model=providers['tts']['model'],voice=providers['tts']['voice']))
    user, assistant = LLMContextAggregatorPair(context,user_params=LLMUserAggregatorParams(vad_analyzer=SileroVADAnalyzer()))
    processors = [transport.input(), *([stt] if stt else []), user, llm, *([tts] if tts else []), transport.output(), assistant]
    return ProductPipeline(Pipeline(processors),context,llm,user,assistant,stt,tts)

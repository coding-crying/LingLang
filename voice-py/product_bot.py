"""Authenticated product runtime; isolated from the public probe and LiveKit.

Runner request body must contain a one-use ticket issued by Node. The body
cannot select identity, providers, prompt, or internal API destination.
Learning/tool parity remains a release gate: do not deploy as production yet.
"""
import asyncio
import os
import time
import aiohttp
from loguru import logger
from pipecat.frames.frames import LLMRunFrame
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.task import PipelineParams, PipelineTask
from pipecat.runner.utils import create_transport
from pipecat.transports.base_transport import TransportParams
from product_pipeline import build_product_pipeline
from product_session import ProductSession
from product_transcripts import TranscriptRecorder

async def wait_for_llm(providers, timeout=None, interval=1.0):
    """Block until a cascade LLM endpoint answers GET /models with 200.

    A just-started llama.cpp answers 503 "Loading model" for up to a minute
    (longer on CPU or for big GGUFs). Pipecat treats that error as non-fatal,
    so a greeting run sent too early is silently dropped and the learner
    hears nothing. 503, 429 and connection errors mean "not yet"; any other
    status means the server is up but has no /models route, so go ahead.
    Returns True when ready or unknown, False on timeout (then try anyway).
    """
    if providers.get('mode') != 'cascade':
        return True
    llm = providers.get('llm') or {}
    url = llm.get('baseUrl', '').rstrip('/') + '/models'
    headers = {'Authorization': f"Bearer {llm['apiKey']}"} if llm.get('apiKey') else {}
    if timeout is None:
        timeout = float(os.environ.get('LINGLANG_LLM_READY_TIMEOUT_S', '300'))
    deadline = time.monotonic() + timeout
    logged = False
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as http:
        while True:
            try:
                async with http.get(url, headers=headers) as response:
                    if response.status not in (429, 503):
                        return True
            except (aiohttp.ClientError, asyncio.TimeoutError):
                pass
            if time.monotonic() >= deadline:
                logger.warning(f'LLM endpoint still not ready after {timeout:.0f}s; greeting anyway')
                return False
            if not logged:
                logger.info('LLM endpoint is still loading its model; greeting when it is ready')
                logged = True
            await asyncio.sleep(interval)

async def bot(runner_args):
    body = runner_args.body
    ticket = body.get('ticket') if isinstance(body,dict) else None
    if not isinstance(ticket,str) or not ticket or len(ticket)>8192:
        raise ValueError('Authenticated voice session ticket required')
    session = await ProductSession.claim(
        os.environ.get('LINGLANG_INTERNAL_URL','http://127.0.0.1:3000'),
        os.environ.get('LINGLANG_VOICE_SERVICE_TOKEN',''),ticket,
    )
    recorder = None
    try:
        transport = await create_transport(runner_args,{
            'webrtc':lambda: TransportParams(audio_in_enabled=True,audio_out_enabled=True),
        })
        assembly = build_product_pipeline(transport,session.bootstrap)
        recorder = TranscriptRecorder(session)
        recorder.bind(assembly.user_aggregator,assembly.assistant_aggregator,session.bootstrap['providers']['mode'])
        task = PipelineTask(assembly.pipeline,params=PipelineParams(enable_metrics=True))
        @transport.event_handler('on_client_connected')
        async def connected(_transport,_client):
            await wait_for_llm(session.bootstrap['providers'])
            await task.queue_frames([LLMRunFrame()])
        @transport.event_handler('on_client_disconnected')
        async def disconnected(_transport,_client):
            await task.cancel()
        await PipelineRunner(handle_sigint=getattr(runner_args,'handle_sigint',False)).run(task)
    finally:
        try:
            if recorder: await recorder.close()
        finally:
            await session.close()

if __name__=='__main__':
    from pipecat.runner.run import main
    main()

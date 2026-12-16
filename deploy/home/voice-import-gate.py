# SPDX-FileCopyrightText: 2026 LingLang
#
# SPDX-License-Identifier: Apache-2.0
"""Build-time gate for the trimmed /opt/venv (Dockerfile.home).

Imports every module the Home voice bot loads and runs real Silero VAD
inference (onnxruntime without sympy). Pipecat's voice_confidence() swallows
inference errors and returns 0, so any ERROR log fails the gate as well.
Run from /app/voice-py.
"""
import os
import sys

sys.path.insert(0, os.getcwd())  # voice-py modules live in the cwd, not next to this file
from loguru import logger

errors = []
logger.add(lambda m: errors.append(str(m)), level="ERROR")

import product_bot, product_pipeline, product_session, product_transcripts, tools, internal_api  # noqa: E401,F401
import pipecat.transports.smallwebrtc.transport  # noqa: F401
import pipecat.audio.utils  # noqa: F401
from pipecat.audio.vad.silero import SileroVADAnalyzer

vad = SileroVADAnalyzer(sample_rate=16000)
vad.set_sample_rate(16000)
conf = [round(float(vad.voice_confidence(bytes(1024)).reshape(-1)[0]), 4) for _ in range(3)]
if errors:
    raise SystemExit(f"voice import gate FAILED: {errors[0]}")
print("voice import gate ok", conf)

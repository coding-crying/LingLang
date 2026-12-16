#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 LingLang
#
# SPDX-License-Identifier: Apache-2.0
"""Write the `.env` for LingLang Home from a tier name (stdlib only).

    python3 deploy/home/configure.py gpu16                      # this PC, NVIDIA 12-16 GB
    python3 deploy/home/configure.py cpu --lan linglang.home.arpa   # + HTTPS for phones
    python3 deploy/home/configure.py remote --llm-url http://192.168.1.20:8080/v1 \\
        --llm-model gemma4 --speech-url http://192.168.1.20:8000/v1

Every value comes from deploy/home/models.lock.json and the tier table in
docs/linglang-home/README.md, so a tier's model file, GPU layers, STT model
and per-language voices always agree. Refuses to overwrite an existing .env
unless --force (a timestamped copy of the old file is kept).
"""
import argparse
import json
from pathlib import Path
import shutil
import socket
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
VERSION = '1.0.0-rc.3'
TIERS = ('remote', 'cpu', 'gpu8', 'gpu16', 'gpu24')
STT = {'cpu': 'Systran/faster-whisper-small'}
STT_GPU = 'deepdml/faster-whisper-large-v3-turbo-ct2'
KOKORO = 'speaches-ai/Kokoro-82M-v1.0-ONNX'
# Per-language voices on the bundled speaches server (models.lock.json).
VOICES = {
    'EN': (KOKORO, 'af_heart'),
    'ES': (KOKORO, 'ef_dora'),
    'FR': (KOKORO, 'ff_siwis'),
    'PT': ('linglang-local/piper-pt_PT-tugao-medium', 'tugao'),  # European Portuguese
    'RU': ('speaches-ai/piper-ru_RU-irina-medium', 'irina'),
    'AR': ('speaches-ai/piper-ar_JO-kareem-medium', 'kareem'),
}
PORTS = {'LINGLANG_PORT': 8780, 'LINGLANG_VOICE_PORT': 8781, 'LINGLANG_PG_PORT': 8782,
         'LINGLANG_LLM_PORT': 8783, 'LINGLANG_SPEECH_PORT': 8784, 'LINGLANG_HTTPS_PORT': 8443}


def port_free(port):
    with socket.socket() as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(('127.0.0.1', port))
            return True
        except OSError:
            return False


def build(args):
    manifest = json.loads((ROOT / 'deploy/home/models.lock.json').read_text())
    env = {'LINGLANG_VERSION': VERSION, 'LINGLANG_TIER': args.tier}
    profiles = [] if args.tier == 'remote' else [args.tier]
    if args.lan:
        profiles.append('https')
    env['COMPOSE_PROFILES'] = ','.join(profiles)
    for key, default in PORTS.items():
        env[key] = str(getattr(args, key.lower()) or default)
    env['LINGLANG_HOSTNAME'] = args.lan or 'linglang.home.arpa'
    # Caddy (https profile) proxies to 127.0.0.1, so the app itself never
    # needs to listen on the LAN.
    env['LINGLANG_BIND'] = '127.0.0.1'
    env['LINGLANG_LLM_EXTRA_BODY'] = '{"chat_template_kwargs":{"enable_thinking":false}}'
    if args.tier == 'remote':
        missing = [n for n in ('llm_url', 'llm_model', 'speech_url') if not getattr(args, n)]
        if missing:
            raise SystemExit('remote tier needs ' + ', '.join('--' + m.replace('_', '-') for m in missing))
        env.update(LINGLANG_LLM_URL=args.llm_url, LINGLANG_LLM_MODEL=args.llm_model,
                   LINGLANG_STT_URL=args.speech_url, LINGLANG_TTS_URL=args.tts_url or args.speech_url,
                   LINGLANG_STT_MODEL=args.stt_model or STT_GPU)
    else:
        llm = next(e for e in manifest['llm'].values() if args.tier in e['tier'])
        speech = f"http://127.0.0.1:{env['LINGLANG_SPEECH_PORT']}/v1"
        env.update(LINGLANG_LLM_URL=f"http://127.0.0.1:{env['LINGLANG_LLM_PORT']}/v1",
                   LINGLANG_LLM_MODEL='linglang-llm', LINGLANG_LLM_FILE=llm['file'],
                   LINGLANG_LLM_GPU_LAYERS='0' if args.tier == 'cpu' else '999',
                   LINGLANG_LLM_CTX='8192', LINGLANG_LLM_PARALLEL='2' if args.tier == 'cpu' else '3',
                   LINGLANG_STT_URL=speech, LINGLANG_TTS_URL=speech,
                   LINGLANG_STT_MODEL=STT.get(args.tier, STT_GPU))
    env['LINGLANG_TTS_MODEL'] = KOKORO
    env['LINGLANG_TTS_VOICE'] = 'af_heart'
    if args.tier != 'remote':
        for lang, (model, voice) in VOICES.items():
            env[f'LINGLANG_TTS_MODEL_{lang}'] = model
            env[f'LINGLANG_TTS_VOICE_{lang}'] = voice
    env['LINGLANG_SIGNUP'] = 'invite'
    env['LINGLANG_MIN_PASSWORD_LENGTH'] = '8'
    return env


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('tier', choices=TIERS)
    ap.add_argument('--lan', metavar='HOSTNAME',
                    help='serve https://HOSTNAME:8443 for phones/laptops on your network (adds the https profile)')
    ap.add_argument('--out', default=str(ROOT / '.env'))
    ap.add_argument('--force', action='store_true', help='replace an existing .env (the old one is kept as .env.bak-<time>)')
    ap.add_argument('--llm-url'); ap.add_argument('--llm-model')
    ap.add_argument('--speech-url', help='remote tier: OpenAI-compatible STT (and TTS) base URL ending in /v1')
    ap.add_argument('--tts-url'); ap.add_argument('--stt-model')
    for key in PORTS:
        ap.add_argument('--' + key.lower().replace('linglang_', '').replace('_', '-'), dest=key.lower(), type=int)
    args = ap.parse_args(argv)
    env = build(args)
    out = Path(args.out)
    if out.exists() and not args.force:
        raise SystemExit(f'{out} already exists; re-run with --force to replace it (a backup is kept)')
    busy = [f'{k}={env[k]}' for k in PORTS if (k != 'LINGLANG_HTTPS_PORT' or args.lan)
            and (args.tier != 'remote' or k not in ('LINGLANG_LLM_PORT', 'LINGLANG_SPEECH_PORT'))
            and not port_free(int(env[k]))]
    if out.exists():
        shutil.copy2(out, out.with_name(out.name + time.strftime('.bak-%Y%m%d-%H%M%S')))
    lines = ['# Written by deploy/home/configure.py ' + ' '.join(sys.argv[1:] if argv is None else argv),
             '# Edit freely; see .env.home.example for every option. No secrets live here.']
    lines += [f'{k}={v}' for k, v in env.items()]
    out.write_text('\n'.join(lines) + '\n')
    print(f'wrote {out} (tier {args.tier}{", https for " + args.lan if args.lan else ""})')
    if busy:
        print('WARNING ports already in use on this machine: ' + ', '.join(busy)
              + '\n  pick others with e.g. --port 9780 --voice-port 9781 (see --help)')
    print('next: docker compose -f compose.home.yml up -d    (first start downloads the models)')
    return 0


if __name__ == '__main__':
    sys.exit(main())

#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 LingLang
#
# SPDX-License-Identifier: Apache-2.0
"""pt voice round-trip: synthesize with each candidate TTS voice on the Home speaches server,
transcribe with the tier STT (language=pt), report word error rate and synthesis speed.

    python3 -I deploy/home/pt-voice-roundtrip.py [http://127.0.0.1:8784/v1] [STT model]
Evidence: docs/linglang-home/evidence/pt-voice/roundtrip-*.json"""
import io, json, re, sys, time, urllib.request, uuid, wave

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8784/v1'
STT = sys.argv[2] if len(sys.argv) > 2 else 'Systran/faster-whisper-small'
VOICES = [('linglang-local/piper-pt_PT-tugao-medium', 'tugao', 'pt-PT'),
          ('speaches-ai/piper-pt_BR-faber-medium', 'faber', 'pt-BR'),
          ('speaches-ai/Kokoro-82M-v1.0-ONNX', 'pf_dora', 'pt-BR')]
LINES = ['Bom dia! Hoje vamos falar sobre comida.',
         'Eu gosto muito de café com leite de manhã.',
         'Ontem fui ao mercado e comprei pão e fruta.',
         'Estás cansado? Então vamos fazer uma pausa.',
         'A minha família vive perto de Lisboa.']

def words(s):
    return re.sub(r"[^\wà-ü ]", ' ', s.lower()).split()

def wer(ref, hyp):
    r, h = words(ref), words(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev, d[j] = d[j], cur
    return d[len(h)] / max(1, len(r))

def tts(model, voice, text):
    req = urllib.request.Request(BASE + '/audio/speech', json.dumps(
        {'model': model, 'voice': voice, 'input': text, 'response_format': 'wav'}).encode(),
        {'Content-Type': 'application/json'})
    t = time.time(); raw = urllib.request.urlopen(req, timeout=120).read(); dt = time.time() - t
    with wave.open(io.BytesIO(raw)) as w:
        dur = w.getnframes() / w.getframerate()
    return raw, dt, dur

def stt(raw):
    b = uuid.uuid4().hex
    body = (f'--{b}\r\nContent-Disposition: form-data; name="model"\r\n\r\n{STT}\r\n'
            f'--{b}\r\nContent-Disposition: form-data; name="language"\r\n\r\npt\r\n'
            f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n').encode() + raw + f'\r\n--{b}--\r\n'.encode()
    req = urllib.request.Request(BASE + '/audio/transcriptions', body, {'Content-Type': f'multipart/form-data; boundary={b}'})
    return json.load(urllib.request.urlopen(req, timeout=300))['text']

out = {}
for model, voice, accent in VOICES:
    rows = []
    for line in LINES:
        raw, dt, dur = tts(model, voice, line)
        hyp = stt(raw)
        rows.append({'ref': line, 'hyp': hyp.strip(), 'wer': round(wer(line, hyp), 3), 'synth_s': round(dt, 2), 'audio_s': round(dur, 2)})
    out[f'{voice} ({accent})'] = {'mean_wer': round(sum(r['wer'] for r in rows) / len(rows), 3),
                                  'synth_rtf': round(sum(r['synth_s'] for r in rows) / sum(r['audio_s'] for r in rows), 3),
                                  'rows': rows}
print(json.dumps({'stt': STT, 'voices': out}, ensure_ascii=False, indent=1))

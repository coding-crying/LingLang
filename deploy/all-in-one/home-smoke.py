"""LingLang Home end-to-end smoke test (SPEC §9 step 10).

  python3 -I deploy/all-in-one/home-smoke.py --env-file .env [--compose 'docker compose'] \
      [--engine docker] [--project linglang-home-smoke] [--voice] [--keep]

From a FRESH project volume it:
  1. brings the stack up with the compose file (one command);
  2. checks first-run state, creates the owner via /api/setup, checks invite-only
     signup (no invite -> 403; invite -> member; reused invite -> 403);
  3. completes onboarding through the UI API so normal tutor mode is active;
  4. (--voice) opens a voice session, connects a headless aiortc WebRTC client
     through /api/voice/offer, publishes TTS-generated learner speech, and
     asserts a learner transcript, a tutor reply and tutor audio frames;
  5. text fallback: claims a second session as the worker, generates a tutor
     reply from the real bootstrap prompt with the configured local LLM, and
     submits final learner/tutor turns through /internal/voice/sessions/:id/events;
  6. waits for the Pipecat drain and asserts new user_vocabulary/review_logs rows
     (by SQL, not by logs);
  7. `compose restart`, then asserts login, the old session, the rows and the
     secrets hash all persist.
Exit status 0 only when every assertion passed. Prints a JSON summary.
"""
import argparse
import http.cookiejar
import json
from pathlib import Path
import secrets
import shlex
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
summary = {'steps': {}}


def step(name, value=True):
    summary['steps'][name] = value
    print(f'[smoke] {name}: {json.dumps(value, ensure_ascii=False)[:400]}', flush=True)


def parse_env(path):
    env = {}
    for line in Path(path).read_text().splitlines():
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            k, v = line.split('=', 1)
            env[k.strip()] = v.strip()
    return env


class Stack:
    def __init__(self, args):
        self.args = args
        self.compose = shlex.split(args.compose) + ['-p', args.project, '-f', str(ROOT / 'compose.home.yml'),
                                                    '--env-file', args.env_file]
        self.env = parse_env(args.env_file)
        self.port = int(self.env.get('LINGLANG_PORT') or 8780)
        self.pg_port = int(self.env.get('LINGLANG_PG_PORT') or 8782)
        self.base = f'http://127.0.0.1:{self.port}'

    def run(self, *cmd, check=True, timeout=900, **kw):
        r = subprocess.run([*self.compose, *cmd], text=True, capture_output=True, timeout=timeout, cwd=ROOT, **kw)
        if check and r.returncode != 0:
            raise RuntimeError(f'compose {cmd}: exit {r.returncode}\n{r.stdout[-2000:]}\n{r.stderr[-2000:]}')
        return r

    def container(self):
        r = subprocess.run([self.args.engine, 'ps', '-q', '--filter', f'label=com.docker.compose.project={self.args.project}',
                            '--filter', 'label=com.docker.compose.service=linglang'], text=True, capture_output=True, check=True)
        ids = r.stdout.split()
        if len(ids) != 1:
            raise RuntimeError(f'expected one linglang container, got {ids}')
        return ids[0]

    def exec(self, *cmd, input=None, timeout=600):
        r = subprocess.run([self.args.engine, 'exec', '-i', self.container(), *cmd], input=input, text=True,
                           capture_output=True, timeout=timeout)
        if r.returncode != 0:
            raise RuntimeError(f'exec {cmd[:3]}: exit {r.returncode}\n{r.stdout[-3000:]}\n{r.stderr[-3000:]}')
        return r.stdout

    def sql(self, query):
        out = self.exec('gosu', 'postgres', 'psql', '-h', '/tmp', '-p', str(self.pg_port), '-d', 'postgres',
                        '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', query)
        return [line.split('|') for line in out.splitlines() if line]

    def ready(self, timeout=300):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                if urllib.request.urlopen(self.base + '/login', timeout=3).status == 200:
                    return
            except Exception:
                pass
            time.sleep(2)
        raise RuntimeError('dashboard readiness timeout')


class Client:
    def __init__(self, base):
        self.base = base
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def call(self, path, body=None, expect=200, headers=None):
        req = urllib.request.Request(self.base + path, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'Content-Type': 'application/json', **(headers or {})})
        try:
            with self.opener.open(req, timeout=60) as r:
                status, raw = r.status, r.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        try:
            data = json.loads(raw) if raw else None
        except ValueError:
            data = raw.decode(errors='replace')[:300]
        if expect is not None and status != expect:
            raise AssertionError(f'{path}: expected HTTP {expect}, got {status}: {str(data)[:500]}')
        return data

    def cookie(self, name='ll_session'):
        return next((c.value for c in self.jar if c.name == name), None)


# Runs inside the app container: worker-side claim + local-LLM tutor reply + final turns.
TEXT_TURNS = r'''
import json, sys, time, uuid, urllib.request
port, ticket, extra = sys.argv[1], sys.argv[2], sys.argv[3]
base = 'http://127.0.0.1:' + port
token = json.load(open('/data/secrets.json'))['LINGLANG_VOICE_SERVICE_TOKEN']
def post(path, body, headers):
    req = urllib.request.Request(base + path, data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json', **headers})
    return json.load(urllib.request.urlopen(req, timeout=60))
claim = post('/internal/voice/claim', {'ticket': ticket}, {'Authorization': 'Bearer ' + token})
boot = claim['bootstrap']; llm = boot['providers']['llm']
learner = 'Olá! Eu gosto muito de café e de pão. Hoje eu quero falar sobre comida.'
greeting = 'Olá! Então, o que comeste hoje?'
body = {'model': llm['model'], 'max_tokens': 160, 'temperature': 0.7,
        'messages': [{'role': 'system', 'content': boot['prompt']}, {'role': 'assistant', 'content': greeting},
                     {'role': 'user', 'content': learner}], **(llm.get('extraBody') or json.loads(extra or '{}'))}
t0 = time.time()
r = json.load(urllib.request.urlopen(urllib.request.Request(llm['baseUrl'].rstrip('/') + '/chat/completions',
    data=json.dumps(body).encode(), headers={'Content-Type': 'application/json',
    **({'Authorization': 'Bearer ' + llm['apiKey']} if llm.get('apiKey') else {})}), timeout=180))
reply = (r['choices'][0]['message'].get('content') or '').strip()
llm_s = round(time.time() - t0, 2)
acks = []
now = time.time()
for i, (role, text) in enumerate([('tutor', greeting), ('learner', learner), ('tutor', reply or '...')]):
    eid = uuid.uuid4().hex
    ev = {'eventId': eid, 'turnId': eid, 'role': role, 'text': text, 'interrupted': False if role == 'tutor' else None,
          'occurredAt': time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(now + i)) + '.000Z'}
    acks.append(post('/internal/voice/sessions/' + claim['sessionId'] + '/events', {'event': ev},
                     {'Authorization': 'Bearer ' + token, 'X-Voice-Worker-Token': claim['workerToken']}))
print(json.dumps({'sessionId': claim['sessionId'], 'mode': boot['providers']['mode'],
                  'endpoints': {k: boot['providers'][k]['baseUrl'] for k in ('llm', 'stt', 'tts')},
                  'tts': {k: boot['providers']['tts'].get(k) for k in ('model', 'voice')},
                  'keys_empty': all(not boot['providers'][k].get('apiKey') for k in ('llm', 'stt', 'tts')),
                  'onboarding_prompt': bool(boot.get('onboarding')), 'prompt_chars': len(boot['prompt']),
                  'tutor_reply': reply, 'llm_seconds': llm_s, 'acks': acks}, ensure_ascii=False))
'''

# Runs inside the app container: headless WebRTC learner (aiortc) through /api/voice/offer.
VOICE_CLIENT = r'''
import asyncio, fractions, io, json, os, sys, time, urllib.request, wave
import numpy as np
from aiortc import RTCPeerConnection, RTCSessionDescription, MediaStreamTrack
from av import AudioFrame
port, cookie, language, texts, voice = sys.argv[1:6]
texts = json.loads(texts)
base = 'http://127.0.0.1:' + port
tts_url = os.environ['LINGLANG_TTS_URL'].rstrip('/'); tts_model = os.environ['LINGLANG_TTS_MODEL']
def synth(text):
    raw = urllib.request.urlopen(urllib.request.Request(tts_url + '/audio/speech', data=json.dumps(
        {'model': tts_model, 'voice': voice, 'input': text, 'response_format': 'wav'}).encode(),
        headers={'Content-Type': 'application/json'}), timeout=120).read()
    with wave.open(io.BytesIO(raw)) as w:
        sr, ch, pcm = w.getframerate(), w.getnchannels(), np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
    if ch > 1: pcm = pcm.reshape(-1, ch)[:, 0]
    if sr != 48000:
        idx = np.arange(0, len(pcm), sr / 48000.0); pcm = np.interp(idx, np.arange(len(pcm)), pcm).astype(np.int16)
    return pcm
clips = [synth(t) for t in texts]
speech_s = round(sum(len(p) for p in clips) / 48000, 2)
# Mint the voice ticket only now: it lives 60 s, and CPU TTS can need longer than that
# to synthesize every learner clip (a ticket minted before synthesis expired -> 403).
session = json.load(urllib.request.urlopen(urllib.request.Request(base + '/api/voice/sessions',
    data=json.dumps({'language': language}).encode(),
    headers={'Content-Type': 'application/json', 'Cookie': 'll_session=' + cookie}), timeout=30))
ticket = session['ticket']

class Learner(MediaStreamTrack):
    kind = 'audio'
    def __init__(self):
        super().__init__(); self.pts = 0; self.queue = np.zeros(0, dtype=np.int16); self.t0 = None
    def speak(self, samples): self.queue = np.concatenate([self.queue, samples])
    async def recv(self):
        n = 960
        if self.t0 is None: self.t0 = time.time()
        wait = self.t0 + self.pts / 48000 - time.time()
        if wait > 0: await asyncio.sleep(wait)
        chunk, self.queue = self.queue[:n], self.queue[n:]
        if len(chunk) < n: chunk = np.concatenate([chunk, np.zeros(n - len(chunk), dtype=np.int16)])
        f = AudioFrame.from_ndarray(chunk.reshape(1, -1), format='s16', layout='mono'); f.sample_rate = 48000
        f.pts = self.pts; f.time_base = fractions.Fraction(1, 48000); self.pts += n
        return f

async def main():
    pc = RTCPeerConnection(); learner = Learner(); pc.addTrack(learner)
    heard = {'frames': 0, 'loud': 0, 'last_loud': 0.0, 'first_loud': None, 'end': float('inf'), 'reply_first': None}
    def on_track(track):
        async def drain():
            while True:
                try: fr = await track.recv()
                except Exception: return
                a = fr.to_ndarray().astype(np.float32); heard['frames'] += 1
                if np.sqrt(np.mean(a * a)) > 300:
                    now = time.time()
                    heard['loud'] += 1; heard['last_loud'] = now; heard['first_loud'] = heard['first_loud'] or now
                    if now > heard['end'] and heard['reply_first'] is None: heard['reply_first'] = now
        asyncio.ensure_future(drain())
    pc.on('track', on_track)
    await pc.setLocalDescription(await pc.createOffer())
    while pc.iceGatheringState != 'complete': await asyncio.sleep(0.05)
    req = urllib.request.Request(base + '/api/voice/offer', data=json.dumps({'ticket': ticket, 'type': 'offer',
        'sdp': pc.localDescription.sdp}).encode(), headers={'Content-Type': 'application/json', 'Cookie': 'll_session=' + cookie})
    ans = json.load(urllib.request.urlopen(req, timeout=30))
    await pc.setRemoteDescription(RTCSessionDescription(ans['sdp'], ans['type']))
    t_conn = time.time(); out = {'speech_seconds': speech_s, 'sessionId': session['sessionId']}
    # Tutor speaks first (greeting); wait for it to finish (2.5 s of quiet after audio).
    while time.time() - t_conn < 120 and not (heard['loud'] and time.time() - heard['last_loud'] > 2.5): await asyncio.sleep(0.2)
    out['greeting_loud_frames'] = heard['loud']; out['greeting_seconds'] = round(time.time() - t_conn, 1)
    # One learner utterance per turn. Latency = end of learner speech (as sent)
    # -> first audible tutor frame received: VAD stop + STT + LLM + TTS + RTP.
    turns = []
    for pcm in clips:
        before = heard['loud']; heard['reply_first'] = None
        heard['end'] = time.time() + len(pcm) / 48000; learner.speak(pcm); end = heard['end']
        while time.time() < end + 120:
            await asyncio.sleep(0.2)
            if heard['loud'] - before > 25 and time.time() - heard['last_loud'] > 2.5 and heard['last_loud'] > end: break
        first = heard['reply_first']
        turns.append({'speech_s': round(len(pcm) / 48000, 2), 'reply_loud_frames': heard['loud'] - before,
                      'end_to_reply_audio_s': round(first - end, 2) if first else None})
        heard['end'] = float('inf'); await asyncio.sleep(1.0)
    out['turns'] = turns
    out['reply_loud_frames'] = turns[0]['reply_loud_frames']; out['frames_received'] = heard['frames']
    out['learner_end_to_reply_audio_s'] = turns[0]['end_to_reply_audio_s']
    await asyncio.sleep(3); await pc.close(); print(json.dumps(out))
asyncio.run(main())
'''

# Learner utterances for --voice-turns (cycled): English and code-switched Portuguese.
BENCH_UTTERANCES = [
    "Hello! I'm learning Portuguese. I like coffee and bread. What should we talk about?",
    "Eu gosto muito de café. E tu, o que bebes de manhã?",
    "Yesterday I went to the market and bought some fruit.",
    "Como se diz 'I am tired' em português?",
    "Hoje está muito calor. I want to go to the beach.",
    "Can you ask me a simple question about my family?",
]


def pct(values, q):
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    k = (len(vals) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(vals) - 1)
    return round(vals[lo] + (vals[hi] - vals[lo]) * (k - lo), 2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--env-file', required=True)
    ap.add_argument('--compose', default='docker compose')
    ap.add_argument('--engine', default='docker')
    ap.add_argument('--project', default='linglang-home-smoke')
    ap.add_argument('--voice', action='store_true')
    ap.add_argument('--voice-text', default="Hello! I'm learning Portuguese. I like coffee and bread. What should we talk about?")
    ap.add_argument('--voice-voice', default='af_heart')
    ap.add_argument('--voice-turns', type=int, default=1,
                    help='learner turns in the voice session; >1 also reports end-of-speech -> tutor audio p50/p95')
    ap.add_argument('--cold-greeting', action='store_true',
                    help='start the voice session without waiting for the bundled LLM to load')
    ap.add_argument('--keep', action='store_true')
    ap.add_argument('--keep-models', action='store_true',
                    help='tier bench: reset only the app data volume, keep downloaded model volumes')
    args = ap.parse_args()
    stack = Stack(args)
    ok = False

    def reset():
        if args.keep_models:
            stack.run('down', check=False)
            subprocess.run([args.engine, 'volume', 'rm', '-f', f'{args.project}_linglang-data'],
                           capture_output=True, text=True)
        else:
            stack.run('down', '-v', check=False)
    try:
        reset()
        t0 = time.time()
        stack.run('up', '-d', timeout=7200)
        stack.ready(timeout=7200 if args.keep_models else 300)
        step('compose_up_seconds', round(time.time() - t0, 1))
        if stack.env.get('COMPOSE_PROFILES', '').strip() and not args.cold_greeting:
            # Bundled llama.cpp answers 503 until its GGUF is loaded (about 1 min on CPU,
            # about 3 min for the 26B from a slow disk). Report that separately so the voice
            # latency numbers are conversation latency, not cold start. --cold-greeting
            # skips this and checks that the bot itself waits before greeting.
            llm = stack.env.get('LINGLANG_LLM_URL', '').rstrip('/') + '/models'
            while True:
                try:
                    with urllib.request.urlopen(llm, timeout=10) as r:
                        if r.status == 200:
                            break
                except Exception:
                    pass
                assert time.time() - t0 < 1800, f'LLM not ready after 30 min: {llm}'
                time.sleep(2)
            step('models_ready_seconds', round(time.time() - t0, 1))
        schema = stack.exec('cat', '/data/schema-version').strip()
        step('schema_version', schema)

        owner = Client(stack.base)
        state = owner.call('/api/auth/state')
        assert state['needsSetup'] is True and state['signup'] == 'invite', state
        step('first_run_state', state)
        stranger = Client(stack.base)
        denied = stranger.call('/api/signup', {'username': 'stranger', 'password': 'x' * 12, 'targetLanguage': 'pt',
                                               'nativeLanguage': 'en'}, expect=403)
        assert denied.get('code') == 'invite_required', denied
        owner_pw = secrets.token_urlsafe(18)
        owner.call('/api/setup', {'username': 'homeowner', 'password': 'short', 'targetLanguage': 'pt'}, expect=400)
        made = owner.call('/api/setup', {'username': 'homeowner', 'password': owner_pw, 'targetLanguage': 'pt',
                                         'nativeLanguage': 'en'})
        assert made['user']['role'] == 'owner', made
        owner.call('/api/setup', {'username': 'second', 'password': owner_pw, 'targetLanguage': 'pt'}, expect=409)
        me = owner.call('/api/me')
        assert me['user']['isAdmin'] is True, me
        uid = me['user']['id']
        step('owner_setup', {'id': uid, 'isAdmin': True})

        invite = owner.call('/api/household/invites', {})
        member = Client(stack.base)
        member_pw = secrets.token_urlsafe(12)
        member.call('/api/signup', {'username': 'homemember', 'password': member_pw, 'invite': invite['token'],
                                    'targetLanguage': 'es', 'nativeLanguage': 'en'})
        assert member.call('/api/me')['user']['isAdmin'] is False
        reuse = Client(stack.base).call('/api/signup', {'username': 'third', 'password': 'y' * 12, 'invite': invite['token'],
                                                         'targetLanguage': 'pt'}, expect=403)
        member.call('/api/household', expect=403)
        step('invite_signup', {'member': 'homemember', 'reuse_rejected': reuse.get('code')})

        owner.call(f'/api/users/{uid}/onboarding/pt', {'selfRatedLevel': 'A2'})
        onboarded = stack.sql(f"SELECT ui_complete, anchored_level FROM user_onboarding WHERE user_id='{uid}' AND language_code='pt'")
        assert onboarded and onboarded[0][0] == 't', onboarded
        step('onboarding_complete', onboarded[0])

        before = stack.sql(f"SELECT (SELECT count(*) FROM user_vocabulary WHERE user_id='{uid}'), (SELECT count(*) FROM review_logs WHERE user_id='{uid}')")[0]

        if args.voice:
            texts = [args.voice_text] + [BENCH_UTTERANCES[i % len(BENCH_UTTERANCES)] for i in range(1, args.voice_turns)]
            out = stack.exec('python', '-I', '-', str(stack.port), owner.cookie(), 'pt',
                             json.dumps(texts, ensure_ascii=False), args.voice_voice, input=VOICE_CLIENT,
                             timeout=400 + 150 * args.voice_turns)
            voice = json.loads(out.strip().splitlines()[-1])
            lat = [t['end_to_reply_audio_s'] for t in voice['turns']]
            voice['latency'] = {'n': len(lat), 'answered': sum(v is not None for v in lat),
                                'p50_s': pct(lat, 0.5), 'p95_s': pct(lat, 0.95), 'max_s': pct(lat, 1.0)}
            time.sleep(3)
            turns = stack.sql(f"SELECT payload->>'role', payload->>'text' FROM pipecat_events WHERE session_id='{voice['sessionId']}' ORDER BY accepted_at")
            voice['transcript'] = [{'role': r, 'text': t[:200]} for r, t in turns]
            learner_turns = [t for r, t in turns if r == 'learner']
            tutor_after = any(r == 'tutor' for r, _ in turns[[r for r, _ in turns].index('learner') + 1:]) if learner_turns else False
            step('voice', voice)
            assert voice['greeting_loud_frames'] > 0, 'no tutor greeting audio'
            assert learner_turns, 'no learner transcript recorded'
            assert tutor_after and voice['reply_loud_frames'] > 0, 'no tutor reply (text+audio) after the learner turn'

        ts = owner.call('/api/voice/sessions', {'language': 'pt'}, expect=201)
        out = stack.exec('python', '-I', '-', str(stack.port), ts['ticket'], stack.env.get('LINGLANG_LLM_EXTRA_BODY', ''),
                         input=TEXT_TURNS, timeout=400)
        text = json.loads(out.strip().splitlines()[-1])
        assert text['mode'] == 'cascade' and text['keys_empty'], text
        assert text['tutor_reply'], 'empty tutor reply'
        # Per-language TTS routing (LINGLANG_TTS_{MODEL,VOICE}_PT) reaches the voice worker.
        for field in ('model', 'voice'):
            want = stack.env.get(f'LINGLANG_TTS_{field.upper()}_PT') or stack.env.get(f'LINGLANG_TTS_{field.upper()}')
            if want:
                assert text['tts'][field] == want, f"tts {field}: expected {want}, got {text['tts'][field]}"
        step('text_turns', text)

        deadline = time.time() + 300
        while time.time() < deadline:
            pend = stack.sql("SELECT count(*) FROM pipecat_events WHERE payload->>'role'='learner' AND processing_status IN ('pending','claimed','processing')")[0][0]
            if pend == '0':
                break
            time.sleep(3)
        drained = stack.sql("SELECT processing_status, count(*), max(coalesce(srs_updates,0)), max(coalesce(last_error,'')) FROM pipecat_events GROUP BY 1 ORDER BY 1")
        after = stack.sql(f"SELECT (SELECT count(*) FROM user_vocabulary WHERE user_id='{uid}'), (SELECT count(*) FROM review_logs WHERE user_id='{uid}')")[0]
        words = stack.sql(f"SELECT l.lemma, uv.state, uv.reps FROM user_vocabulary uv JOIN lexemes l ON l.id=uv.lexeme_id WHERE uv.user_id='{uid}' ORDER BY uv.last_review DESC NULLS LAST LIMIT 12")
        step('drain', {'events': drained, 'vocab_before': before[0], 'vocab_after': after[0],
                       'reviews_before': before[1], 'reviews_after': after[1], 'words': words})
        assert int(after[0]) > int(before[0]), 'no new user_vocabulary rows after the drain'

        # Household admin CLI (SPEC §5/§6): password reset without email, and backup.
        listed = stack.exec('linglang-admin', 'list-users')
        assert 'homeowner' in listed and 'homemember' in listed, listed
        new_pw = secrets.token_urlsafe(12)
        stack.exec('linglang-admin', 'reset-password', 'homemember', input=new_pw + '\n')
        Client(stack.base).call('/api/login', {'username': 'homemember', 'password': member_pw}, expect=401)
        relog = Client(stack.base)
        relog.call('/api/login', {'username': 'homemember', 'password': new_pw})
        assert relog.call('/api/me')['user']['id'], 'member cannot log in after reset-password'
        files = stack.exec('linglang-admin', 'backup').split()
        dump = next(f for f in files if f.endswith('.dump'))
        toc = stack.exec('pg_restore', '-l', dump)
        assert 'user_vocabulary' in toc and 'review_logs' in toc, 'backup dump lacks SRS tables'
        mode = stack.exec('stat', '-c', '%a', dump).strip()
        assert mode == '600', f'backup dump mode {mode}'
        step('admin_cli', {'list_users': True, 'reset_password': True, 'backup': dump, 'dump_mode': mode})

        # Restore round-trip: a change made after the backup must disappear, SRS rows must
        # match, and --secrets must keep this cluster's Postgres password (app reconnects).
        secrets_copy = next(f for f in files if f.endswith('.secrets.json'))
        stack.exec('linglang-admin', 'create-user', 'afterbackup', input=secrets.token_urlsafe(12) + '\n')
        assert 'afterbackup' in stack.exec('linglang-admin', 'list-users'), 'create-user failed'
        stack.exec('linglang-admin', 'restore', dump, '--secrets', secrets_copy, '--yes')
        listed = stack.exec('linglang-admin', 'list-users')
        assert 'afterbackup' not in listed and 'homeowner' in listed, listed
        restored = stack.sql(f"SELECT (SELECT count(*) FROM user_vocabulary WHERE user_id='{uid}'), (SELECT count(*) FROM review_logs WHERE user_id='{uid}')")[0]
        assert restored == after, f'SRS rows changed by restore: {after} -> {restored}'
        step('restore', {'post_backup_user_removed': True, 'vocab': restored[0], 'reviews': restored[1],
                         'secrets_adopted': True})

        hash_cmd = ('python', '-c', "import hashlib,pathlib;p=pathlib.Path('/data/secrets.json');assert p.stat().st_mode&0o777==0o600;print(hashlib.sha256(p.read_bytes()).hexdigest())")
        secrets_before = stack.exec(*hash_cmd).strip()
        old_cookie = owner.cookie()
        stack.run('restart')
        stack.ready()
        assert stack.exec(*hash_cmd).strip() == secrets_before, 'secrets changed across restart'
        assert owner.call('/api/me')['user']['id'] == uid, 'old session lost'
        fresh = Client(stack.base)
        fresh.call('/api/login', {'username': 'homeowner', 'password': owner_pw})
        assert fresh.call('/api/me')['user']['isAdmin'] is True
        persisted = stack.sql(f"SELECT (SELECT count(*) FROM user_vocabulary WHERE user_id='{uid}'), (SELECT count(*) FROM review_logs WHERE user_id='{uid}')")[0]
        assert persisted == after, f'SRS rows changed across restart: {after} -> {persisted}'
        assert fresh.call('/api/auth/state')['needsSetup'] is False
        step('restart_persistence', {'secrets_sha256': secrets_before[:16] + '…', 'vocab': persisted[0], 'reviews': persisted[1],
                                     'old_cookie_valid': bool(old_cookie), 'relogin': True})
        ok = True
    except Exception as error:
        summary['error'] = f'{type(error).__name__}: {error}'
        try:
            summary['logs_tail'] = subprocess.run([args.engine, 'logs', '--tail', '80', stack.container()], text=True,
                                                  capture_output=True).stdout[-6000:]
        except Exception:
            pass
    finally:
        summary['result'] = 'PASS' if ok else 'FAIL'
        if not args.keep:
            reset()
        print(json.dumps(summary, ensure_ascii=False, indent=1))
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())

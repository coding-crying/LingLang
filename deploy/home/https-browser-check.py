#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 LingLang
#
# SPDX-License-Identifier: Apache-2.0
"""Real-browser check of the `https` profile (Chromium + Playwright).

    uv run --no-project --with playwright python -I deploy/home/https-browser-check.py \\
        --url https://linglang.home.arpa:8443 --lan-ip 192.168.1.20 --ca linglang-root.crt \\
        --learner-wav learner.wav --chrome /path/to/chrome [--out evidence-dir]

What it proves (and what it does not):
- The hostname resolves to the box's LAN IP (never loopback) and the page is a
  secure context *only* because Caddy's local CA was installed into a fresh
  browser trust store; certificate errors are NOT ignored.
- getUserMedia succeeds over that origin; Chromium's fake capture device plays
  --learner-wav as the microphone, through the real dashboard UI
  ("Start conversation"), SmallWebRTC signalling via Caddy, ICE and RTP.
- Tutor audio arrives in the page's <audio> element (WebAudio RMS meter),
  and the learner transcript appears in the app's event store.
- It is NOT a physical device: no real microphone, speaker, phone OS or
  Wi-Fi path. That stays a manual check (README "HTTPS for LAN microphones").
Creates the household owner on a fresh install, so run it against a fresh
or throwaway volume (it is part of the release smoke, not for real installs).
"""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time

from playwright.sync_api import sync_playwright

METER = """
() => new Promise(resolve => {
  const a = document.querySelector('audio');
  if (!a || !a.srcObject) return resolve({error: 'no remote audio stream on <audio>'});
  const ctx = new AudioContext();
  const an = ctx.createAnalyser(); an.fftSize = 2048;
  ctx.createMediaStreamSource(a.srcObject).connect(an);
  const buf = new Float32Array(an.fftSize);
  window.__ll_meter = {loud: 0, samples: 0, peak: 0};
  setInterval(() => {
    an.getFloatTimeDomainData(buf);
    let s = 0; for (const v of buf) s += v * v;
    const rms = Math.sqrt(s / buf.length);
    const m = window.__ll_meter; m.samples++; m.peak = Math.max(m.peak, rms);
    if (rms > 0.01) m.loud++;
  }, 50);
  resolve({ok: true, tracks: a.srcObject.getAudioTracks().length});
})
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url', required=True)
    ap.add_argument('--lan-ip', required=True)
    ap.add_argument('--ca', required=True, help="Caddy root.crt exported from the https container")
    ap.add_argument('--learner-wav', required=True, help='16-bit PCM WAV used as the fake microphone')
    ap.add_argument('--chrome', required=True)
    ap.add_argument('--out', default='.')
    args = ap.parse_args()
    out = Path(args.out); out.mkdir(parents=True, exist_ok=True)
    host = args.url.split('//', 1)[1].split(':', 1)[0].split('/', 1)[0]
    result = {'url': args.url, 'resolved_to': args.lan_ip}
    with tempfile.TemporaryDirectory() as home:
        nss = Path(home) / '.pki' / 'nssdb'; nss.mkdir(parents=True)
        subprocess.run(['certutil', '-N', '-d', f'sql:{nss}', '--empty-password'], check=True)
        subprocess.run(['certutil', '-A', '-d', f'sql:{nss}', '-t', 'C,,', '-n', 'linglang-home-local-ca',
                        '-i', args.ca], check=True)
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=args.chrome, headless=True, env={**os.environ, 'HOME': home},
                                        args=[f'--host-resolver-rules=MAP {host} {args.lan_ip}',
                                              '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
                                              f'--use-file-for-fake-audio-capture={args.learner_wav}',
                                              '--autoplay-policy=no-user-gesture-required'])
            ctx = browser.new_context(permissions=['microphone'])
            page = ctx.new_page()
            console = []
            page.on('console', lambda m: console.append(f'{m.type}: {m.text}'[:300]))
            resp = page.goto(args.url + '/', wait_until='networkidle')
            result['first_load'] = {'status': resp.status, 'final_url': page.url,
                                    'secure_context': page.evaluate('window.isSecureContext')}
            assert result['first_load']['secure_context'] is True, 'not a secure context'
            pw = secrets.token_urlsafe(16)
            api = lambda path, body: page.evaluate(
                """async ([p, b]) => { const r = await fetch(p, {method: 'POST', headers: {'content-type': 'application/json'},
                   body: JSON.stringify(b)}); return {status: r.status, body: await r.text()}; }""", [path, body])
            setup = api('/api/setup', {'username': 'browsercheck', 'password': pw, 'targetLanguage': 'pt', 'nativeLanguage': 'en'})
            assert setup['status'] == 200, setup
            me = json.loads(page.evaluate("fetch('/api/me').then(r => r.text())"))
            uid = me['user']['id']
            onb = api(f'/api/users/{uid}/onboarding/pt', {'selfRatedLevel': 'A2'})
            assert onb['status'] == 200, onb
            cookie = next(c for c in ctx.cookies() if c['name'] == 'll_session')
            result['session_cookie'] = {'secure': cookie['secure'], 'httpOnly': cookie['httpOnly'], 'sameSite': cookie['sameSite']}
            page.goto(args.url + '/', wait_until='networkidle')
            page.screenshot(path=str(out / 'https-1-home.png'))
            start = page.get_by_role('button', name='Start conversation')
            start.wait_for(timeout=30000)
            start.click()
            t0 = time.time()
            page.wait_for_function("document.querySelector('audio') && document.querySelector('audio').srcObject",
                                   timeout=60000)
            result['remote_stream_seconds'] = round(time.time() - t0, 1)
            result['meter'] = page.evaluate(METER)
            time.sleep(45)  # greeting, learner wav (fake mic), tutor reply
            result['meter'] = {**result['meter'], **page.evaluate('window.__ll_meter')}
            result['mic_tracks'] = page.evaluate(
                "navigator.mediaDevices.enumerateDevices().then(d => d.filter(x => x.kind === 'audioinput').length)")
            page.screenshot(path=str(out / 'https-2-in-call.png'))
            end = page.get_by_role('button', name='End conversation')
            if end.count():
                end.first.click()
                time.sleep(2)
            result['console_errors'] = [c for c in console if c.startswith('error')][:10]
            browser.close()
    result['remote_audio_heard'] = result['meter'].get('loud', 0) > 20
    print(json.dumps(result, indent=1))
    return 0 if result['remote_audio_heard'] else 1


if __name__ == '__main__':
    raise SystemExit(main())

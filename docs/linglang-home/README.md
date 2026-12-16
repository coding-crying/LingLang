# LingLang Home

LingLang for one household on one machine. You get the full product: the
dashboard, voice tutor, implicit SRS, Library and Word Bank. Postgres is
embedded. **No cloud API key is needed.** Hosted Gemini mode stays optional:
set `SERVICE_MODE=gemini` and `GEMINI_API_KEY`.

- Image: `localhost/linglang-home:1.0.0-rc.3`, built locally from this repo
  (1.8 GB unpacked, 586 MB compressed). No registry image is published.
- **New here? Follow [`INSTALL.md`](INSTALL.md)**, the step-by-step guide.
  This README is the reference. Release status: [`RELEASE-1.0.0-rc.3.md`](RELEASE-1.0.0-rc.3.md).
- Voice: Pipecat over SmallWebRTC in your browser, with a cascade of three
  OpenAI-compatible servers: STT, then LLM, then TTS. One LLM serves every
  role: tutor, processor (SRS grading), planner and review.

## Verification status (be precise about what has been proven)

| Item | Status |
|---|---|
| `remote` tier: app container plus your existing model servers | **Verified** (podman 5 + `podman-compose`, and Docker Engine 29.7 + Compose v5.5). |
| Signup/setup, invites, onboarding, voice turns (headless WebRTC client), text turn, drain to SRS, admin CLI, backup → restore round-trip, restart persistence | **Verified** by `deploy/all-in-one/home-smoke.py`, rc.3: [validation notes](RELEASE-1.0.0-rc.3.md) |
| Docker Engine (`docker compose`) | **Verified** rc.3: image built with `docker compose build`, full smoke PASS ([validation notes](RELEASE-1.0.0-rc.3.md)) |
| `cpu` tier | **Verified + measured** rc.3, Ryzen 7 3700X: voice p50 11.2 s / p95 14.8 s end of speech → tutor audio, 6 turns; greeting waits for the LLM to load ([validation notes](RELEASE-1.0.0-rc.3.md)) |
| `gpu24` tier | **Measured on rc.2**, RTX 3090: warm-turn p50 3.8 s (turns 2–8), peak 22.3 GB VRAM. That run failed its greeting check (LLM still loading), which rc.3 fixes and verifies on `cpu`; the gpu24 re-run on rc.3 is pending a GPU window. |
| `gpu8`, `gpu16` tiers | **Not measured.** Compose services, pinned images and sha256-locked models exist; no GPU window was free during the RC. |
| `https` profile (Caddy `tls internal`) | **Verified** rc.3 in real Chromium over the LAN address: Caddy CA trusted (no ignored cert errors), secure context, `getUserMedia`, learner speech transcribed and tutor audio heard back, plain HTTP not reachable from the LAN ([validation notes](RELEASE-1.0.0-rc.3.md)) |
| Browser microphone on a real phone/laptop | **Not verified.** It needs a person and a device; see the release checklist. |
| Image size | **1.8 GB** unpacked (podman), 586 MB compressed (Docker). SPEC target < 2 GB met. |

## Install

Requirements:

- Linux x86_64.
- Docker Engine with the compose plugin, or podman 5 with `podman-compose`
  1.5 or later.
- About 3 GB of disk for the image, plus models (see the tier table) and your data.

```sh
git clone <this repo> linglang && cd linglang
git checkout linglang-home-v1.0.0-rc.3
cp .env.home.example .env            # then edit: tier, ports, endpoints
docker compose -f compose.home.yml up -d --build
# podman:  podman-compose -f compose.home.yml up -d --build
```

Open `http://127.0.0.1:${LINGLANG_PORT:-8780}/`. The first visit shows
**setup**, which creates the household *owner*. The CLI fallback is:

```sh
docker compose -f compose.home.yml exec linglang linglang-admin create-owner <name>
```

The container uses **host networking**, because WebRTC needs host candidates
that LAN devices can reach. Every port binds explicitly, and the app binds
`127.0.0.1` unless you change `LINGLANG_BIND`.

| Port (env) | Default | What |
|---|---|---|
| `LINGLANG_PORT` | 8780 | dashboard / API |
| `LINGLANG_VOICE_PORT` | 8781 | Pipecat voice runner (always 127.0.0.1) |
| `LINGLANG_PG_PORT` | 8782 | embedded Postgres (always 127.0.0.1) |
| `LINGLANG_LLM_PORT` | 8783 | bundled llama.cpp (tier profiles) |
| `LINGLANG_SPEECH_PORT` | 8784 | bundled speaches (tier profiles) |
| `LINGLANG_HTTPS_PORT` | 8443 | Caddy (`https` profile) |

### Tiers

Choose a tier with `COMPOSE_PROFILES` and `LINGLANG_TIER` in `.env`.

| Tier | Hardware | LLM (all roles) | STT | TTS | Status |
|---|---|---|---|---|---|
| `remote` (no profile) | anything; models run elsewhere | your server | your server | your server | verified |
| `cpu` | 8+ cores, 16 GB RAM (stack uses about 7 GB) | Gemma 4 E2B QAT Q4 (llama.cpp CPU) | faster-whisper small | Kokoro + Piper (speaches CPU) | verified; p50 11 s per voice turn |
| `gpu8` | NVIDIA 8 GB | Gemma 4 E4B QAT Q4 | faster-whisper large-v3-turbo | Kokoro + Piper | not measured |
| `gpu16` | NVIDIA 12–16 GB | Gemma 4 12B QAT Q4 | large-v3-turbo | Kokoro + Piper | not measured |
| `gpu24` | NVIDIA 24 GB, nothing else on it | Gemma 4 26B-A4B Q4_K_M | large-v3-turbo | Kokoro + Piper | rc.2: p50 3.8 s, 22.3 GB VRAM |

`python3 deploy/home/configure.py <tier>` writes a complete `.env` for a tier
(models, per-language voices, ports); prefer it to editing by hand.

The GPU tiers need the NVIDIA Container Toolkit. With podman, also generate
CDI first: `nvidia-ctk cdi generate`.

**Portuguese voice.** The default Portuguese voice is the European Portuguese
Piper voice `tugao` (pt-PT), matching the tutor's European Portuguese. It is
seeded by `models-fetch` from a sha256-pinned file. Round-trip check (TTS →
Whisper, 5 sentences, [validation notes](RELEASE-1.0.0-rc.3.md)): WER 0.14
with large-v3-turbo, 0.42 with whisper-small (small is biased to Brazilian
Portuguese); the pt-BR voices score about 0. For Brazilian Portuguese set
`LINGLANG_TTS_MODEL_PT=speaches-ai/Kokoro-82M-v1.0-ONNX` and
`LINGLANG_TTS_VOICE_PT=pf_dora`.

`models-fetch` runs once per tier. It downloads the GGUF named in
`deploy/home/models.lock.json`, verifies its sha256 and size, then installs
the speech models through the speaches API. If a download fails, the app
does not come up half-configured. Re-run it with
`docker compose -f compose.home.yml up models-fetch`.

### Remote tier: use model servers you already run

Leave `COMPOSE_PROFILES` empty and point the three endpoints at your servers.
Any OpenAI-compatible server works: llama.cpp, Ollama, vLLM, speaches, or
Kokoro-FastAPI.

```sh
LINGLANG_LLM_URL=http://192.168.1.20:8080/v1
LINGLANG_LLM_MODEL=<model id from /v1/models>
LINGLANG_LLM_EXTRA_BODY={"chat_template_kwargs":{"enable_thinking":false}}   # optional
LINGLANG_STT_URL=http://192.168.1.20:8000/v1
LINGLANG_STT_MODEL=Systran/faster-whisper-small
LINGLANG_TTS_URL=http://192.168.1.20:8000/v1
LINGLANG_TTS_MODEL=speaches-ai/Kokoro-82M-v1.0-ONNX
LINGLANG_TTS_VOICE=pf_dora
```

Use `--env-file` for your own endpoint settings.

**The STT model must be multilingual and must never translate.**
Moonshine and `*.en` Whisper models turn Portuguese into English text, and
the tutor and SRS then grade the wrong words. Whisper runs with automatic
language detection, so native and target code-switching survives.

**TTS per language.** Set `LINGLANG_TTS_MODEL_<LANG>` and
`LINGLANG_TTS_VOICE_<LANG>` (`EN ES FR PT RU AR`) to give each target
language its own model and voice on the same speech server. Kokoro has no
Russian or Arabic, so use Piper for those. Learner-chosen voices are never
overridden.

## Household accounts

- `LINGLANG_SIGNUP=invite` (default): the owner creates one-time invite links
  under **Profile → Household**. `open` lets anyone sign up; `closed`
  allows only `linglang-admin create-user`. Passwords need at least 8
  characters (`LINGLANG_MIN_PASSWORD_LENGTH`).
- There is no email or SMTP. The owner resets passwords from the CLI.

```sh
docker compose -f compose.home.yml exec linglang linglang-admin list-users
docker compose -f compose.home.yml exec linglang linglang-admin create-user <name> [--owner]
docker compose -f compose.home.yml exec linglang linglang-admin reset-password <name>
```

These commands prompt for passwords, or read them from stdin. Passwords are
never passed as arguments.

## HTTPS for LAN microphones

Browsers grant the microphone only to `localhost` or HTTPS. To use the tutor
from a phone or another laptop:

1. Easiest: `python3 deploy/home/configure.py <tier> --lan <hostname> --force`.
   By hand: keep `LINGLANG_BIND=127.0.0.1` (Caddy is the only LAN-facing
   listener; plain HTTP stays off the LAN).
2. Add `https` to `COMPOSE_PROFILES`.
3. Set `LINGLANG_HOSTNAME` to a name your LAN resolves to this box, such as
   a router DNS entry or `/etc/hosts`.
4. Run `docker compose -f compose.home.yml up -d`. Caddy serves
   `https://$LINGLANG_HOSTNAME:$LINGLANG_HTTPS_PORT` with its own local CA.
5. Install Caddy's root certificate on each device. Export it with
   `docker compose -f compose.home.yml cp https:/data/caddy/pki/authorities/local/root.crt ./linglang-root.crt`,
   then:
   - iOS: AirDrop or mail the file, install the profile, then enable it under
     Settings → General → About → Certificate Trust Settings.
   - Android: Settings → Security → Install certificate → CA.
   - Desktop: import into the OS or browser trust store.

You can also put your own reverse proxy or Tailscale (`tailscale serve`) in
front of `127.0.0.1:$LINGLANG_PORT`. **Exposing LingLang Home to the public
internet is unsupported in v1.**

## Backup and restore

```sh
docker compose -f compose.home.yml exec linglang linglang-admin backup
# -> /data/backups/manual-<stamp>.dump and manual-<stamp>.secrets.json (both 0600)
docker compose -f compose.home.yml cp linglang:/data/backups ./linglang-backups
```

Keep both files. The secrets file decrypts any stored provider keys and keeps
voice tickets valid.

To restore into a fresh install:

1. Copy the dump and its `.secrets.json` in with `docker compose cp`.
2. Run `linglang-admin restore /data/backups/<file>.dump --secrets /data/backups/<file>.secrets.json --yes`.
   `--secrets` adopts the backup's app keys (stored provider keys stay
   decryptable) and keeps this install's own Postgres password.
3. Restart the app: `docker compose -f compose.home.yml restart linglang`.

Model files are not backed up; they download again. The smoke test checks
the round trip: a user created after the backup disappears and SRS row
counts match.

## Upgrade

1. `linglang-admin backup` (and copy it off the box).
2. `git fetch --tags && git checkout linglang-home-v<new version>`, then
   `python3 deploy/home/configure.py <tier> --force`
   (sets the new `LINGLANG_VERSION`; your previous `.env` is kept as a copy).
3. `docker compose -f compose.home.yml up -d --build`.

On start, the runtime takes a Postgres advisory lock. If the schema is
behind, it writes `pg_dump -Fc` to
`/data/backups/pre-<from>-<to>.dump` (it keeps the last 5), then applies the
forward-only migrations in `deploy/all-in-one/migrations/`, each in its own
transaction. If the volume's schema is newer than the image, **it refuses to
start** rather than downgrade. To roll back, run the previous image tag and
`linglang-admin restore` the pre-upgrade dump. `0.1.0-preview.1` volumes
cannot be upgraded; start with a fresh volume.

## Smoke test (what "works" means)

```sh
python3 -I deploy/all-in-one/home-smoke.py --env-file .env --voice \
    [--compose 'podman-compose' --engine podman] [--keep]
```

**The smoke test destroys the project volume.** It runs under its own
project name, `linglang-home-smoke`, and runs `down -v` first. Do not point
`--project` at a real install.

Steps:

1. Fresh volume: setup the owner.
2. Invite-only signup: no invite gives 403, an invite works, a reused invite
   gives 403.
3. Onboarding.
4. `--voice`: a headless aiortc client publishes TTS-generated learner speech
   and asserts:
   - the tutor greeting audio;
   - the learner transcript;
   - a tutor reply, as text and audio.
5. A text turn from the real bootstrap prompt through the local LLM.
6. The drain into `user_vocabulary`/`review_logs`, checked by SQL.
7. The admin CLI: list-users, reset-password and re-login, backup with a
   dump TOC check.
8. Restore round trip with `--secrets`.
9. `compose restart`, then check that the following survived:
   - the secrets hash;
   - the old session cookie;
   - login;
   - the SRS row counts.

Exit status 0 means every assertion passed.

Tier benches: add `--keep-models --voice-turns 6` to keep downloaded models
and report end-of-speech → tutor-audio p50/p95. `--cold-greeting` starts the
call before the LLM has loaded, to check the tutor waits and then greets.

## Troubleshooting

- **Voice connects but there is no audio, or ICE fails.** The container must
  run with `network_mode: host`, which is the default. The browser has to
  reach the box's LAN IP on UDP. Remote access over VPNs or NAT without TURN
  is unsupported in v1. Check `docker compose logs linglang | grep -i ice`.
- **The browser never asks for the microphone.** You are on plain HTTP from
  another device; use the `https` profile.
- **The tutor speaks English back at Portuguese speech.** Your STT
  translates. Switch to multilingual Whisper.
- **TTS fails with "voice not supported".** The voice id does not exist on
  your TTS server. List the server's voices and set `LINGLANG_TTS_VOICE` or
  `LINGLANG_TTS_VOICE_<LANG>`.
- **The GPU is not visible to the tier containers.** Run `nvidia-smi` inside
  `llm-gpu`. With Docker, install `nvidia-container-toolkit` and restart
  dockerd. With podman, run `nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`.
- **The `https` container restarts with `open /etc/caddy/Caddyfile: permission denied`.**
  SELinux (Fedora/RHEL) blocked the bind mount. rc.3's compose file mounts it
  with `:ro,z`; if you copied an older compose file, add `z`.
- **`models-fetch` failed.** Read its logs. A sha256 mismatch keeps the
  `.partial` file and never uses it. Re-run the service. The Hugging Face
  download needs outbound HTTPS once.
- **The Word Bank stays empty after talking.** Check the drain by SQL:
  `docker compose exec linglang gosu postgres psql -h /tmp -p $LINGLANG_PG_PORT -d postgres -c "SELECT processing_status, count(*), max(last_error) FROM pipecat_events GROUP BY 1"`.
  Rows stuck in `pending` mean the LLM endpoint is unreachable. `failed`
  rows carry the error. If the log shows
  `LLM request timed out after …ms — skipping this turn's grading`, raise
  `PROCESSOR_LLM_TIMEOUT_MS` (Home default 90000; the hosted default is
  15000, which dropped turns on a shared local model).

## Known gaps (v1.0.0-rc.3)

- **`gpu8`/`gpu16` not measured; `gpu24` measured on rc.2 only.** The
  reference box's 3090 was held by another workload for the whole RC window.
  Re-run: `configure.py gpu24` then `home-smoke.py --keep-models --voice --voice-turns 8`.
- **Real-device microphone** (phone/laptop over the `https` profile) needs a
  person; Chromium with a fake capture device passes the same path.
- **CPU tier is practice, not conversation:** about 11 s per voice turn.
- The call screen still says "Experimental Pipecat voice path. Learning
  updates and conversation history are not yet verified." In Home, learning
  updates *are* verified (drain → SRS); the copy is stale.
- Pipecat voice has no planner, tool or evidence-lifecycle parity with the
  LiveKit tutor. Turns are graded by the drain only.
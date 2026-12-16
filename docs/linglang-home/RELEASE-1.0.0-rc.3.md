# LingLang Home 1.0.0-rc.3 — release candidate

Status: **Public preview.** Build locally. Results below are from the original RC validation; raw machine logs and recordings are omitted.
Image `localhost/linglang-home:1.0.0-rc.3` (built locally; no registry image).
Install guide: [`INSTALL.md`](INSTALL.md). Reference: [`README.md`](README.md).

## Gap ledger (from the rc.1 review)

| # | Gap | Result | Evidence |
|---|---|---|---|
| 1 | Image 2.41 GB, target < 2 GB | **Closed.** 1.8 GB unpacked (podman), 586 MB compressed (Docker). Runtime-closure prune of `node_modules`, venv trim, strict voice-import gate at build time. | `evidence/rc3/build-docker-engine.log`; `podman images` |
| 2 | No hardware tier benched | **Partly closed.** `cpu` verified and measured on rc.3 (p50 11.2 s, p95 14.8 s, 6 voice turns; cold-start greeting waits for the LLM). `gpu24` measured on rc.2 (warm p50 3.8 s, peak 22.3 GB VRAM). **Deferred:** `gpu8`, `gpu16`, and a `gpu24` re-run on rc.3. The reference 3090 was held by another workload (gpu-state `exclusive`) for the whole RC window; nothing was stopped to make room. | `evidence/rc3/smoke-tier-cpu.log` |
| 3 | https profile and real-device mic unverified | **https closed; real device deferred to the owner.** Real Chromium over the LAN address with Caddy's CA installed (no certificate errors ignored): secure context, session cookie `Secure; HttpOnly; SameSite=Strict`, microphone via a fake capture device, learner speech transcribed, tutor audio heard back, plain HTTP refused on the LAN address. The run found and fixed a real bug: on SELinux hosts the Caddyfile bind mount was unreadable and Caddy crash-looped (`:ro,z`). | `evidence/rc3/https-browser-check.log`, `https-*.png` |
| 4 | Not run under Docker Engine | **Closed.** Docker Engine 29.7.2 + Compose v5.5.0: `docker compose build` then the full smoke PASS (voice, text, SRS drain, admin CLI, backup → restore round-trip, restart persistence). The first attempt failed on a smoke-harness bug (voice ticket minted before slow CPU TTS synthesis, 60 s TTL); fixed in the harness, not the product. | `evidence/rc3/smoke-docker-engine.log` |
| 5 | Portuguese TTS is pt-BR | **Closed: pt-PT by default.** Piper `pt_PT-tugao-medium`, sha256-pinned, seeded by `models-fetch`. Round-trip WER 0.14 (Whisper large-v3-turbo) / 0.42 (whisper-small, pt-BR-biased); pt-BR voices ≈ 0. pt-BR is a two-line override. Owner should listen: `evidence/pt-voice/*.wav`. | `evidence/pt-voice/` |
| 6 | Release packaging | **Closed.** Non-expert install guide with per-tier minimum hardware, `configure.py` tier presets, backup/restore (with `--secrets`, verified by the smoke), upgrade path (automatic pre-upgrade dump, forward-only migrations, refuses downgrade). | `INSTALL.md`, `README.md` |

## Smoke evidence (rc.3)

| Run | Engine | Tier | Result |
|---|---|---|---|
| `smoke-tier-cpu.log` | podman 5 + podman-compose | `cpu`, `--cold-greeting`, 6 voice turns | PASS (run before the restore step was added to the smoke) |
| `smoke-docker-engine.log` | Docker Engine 29.7.2 | `remote` (bundled CPU model servers), 3 voice turns | PASS |
| `https-browser-check.log` | podman 5 | `cpu` + `https`, Chromium | PASS |

Every smoke step: owner setup, invite-only signup (no invite → 403, reuse →
403), onboarding, voice turns through headless WebRTC, a text turn through the
local LLM, drain into `user_vocabulary`/`review_logs` (checked by SQL), admin
CLI (list-users, reset-password, backup with a 0600 dump and TOC check),
restore round-trip, restart persistence (secrets hash, old cookie, re-login,
SRS row counts).

## Known issues shipped in rc.3

- CPU tier is slow for conversation (~11 s per voice turn). Documented as "practice".
- Call screen copy says learning updates are "not yet verified"; in Home they are. Cosmetic.
- Pipecat voice has no planner/tool parity with the hosted LiveKit tutor; grading runs in the drain.
- No TURN server: voice from outside the LAN (VPN/NAT) is unsupported.


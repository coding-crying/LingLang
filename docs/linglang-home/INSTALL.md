# Installing LingLang Home

This guide installs LingLang Home on one Linux computer for your household.
You need about 30 minutes, plus model download time. No cloud account or API
key is required. For local processing, use a local tier and keep external providers disabled.

If a step fails, see **Troubleshooting** in [`README.md`](README.md).

## 1. Check your computer

Pick the row that matches your machine. That row is your **tier**.

| Tier | You need | Free disk | Voice experience (measured, see [validation notes](RELEASE-1.0.0-rc.3.md)) |
|---|---|---|---|
| `cpu` | Linux x86_64, 8 CPU cores, 16 GB RAM, no GPU | 10 GB | **Practice, not conversation.** About 11 s from the end of your sentence to the tutor's voice (p50; p95 15 s) on an 8-core Ryzen 7 3700X. The whole stack uses about 7 GB of RAM. Text chat is quick. |
| `gpu8` | an NVIDIA GPU with 8 GB | 20 GB | Not measured yet |
| `gpu16` | an NVIDIA GPU with 12–16 GB | 23 GB | Not measured yet |
| `gpu24` | an NVIDIA GPU with 24 GB (nothing else using it) | 33 GB | About 3.8 s p50 on an RTX 3090 (rc.2 run, warm turns; the first answer after loading took about 74 s). Peak 22.3 GB of GPU memory. |
| `remote` | any Linux box; you already run model servers elsewhere | 3 GB | Depends on your servers |

All tiers need a recent browser (Chrome, Edge, Firefox or Safari) and
outbound internet **once**, to download the models.

## 2. Install a container engine

Use **one** of these:

- **Docker Engine** with the compose plugin (tested: Docker 29.7, Compose v5.5):
  follow <https://docs.docker.com/engine/install/>, then check with
  `docker compose version`.
- **Podman 5** with `podman-compose` 1.5 or later (tested on Fedora, rootless)
  (`sudo dnf install podman podman-compose` on Fedora).

GPU tiers only: install the NVIDIA driver and the
[NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html).
With Docker, restart Docker afterwards. With podman, also run
`sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`.
Check that it works: `docker run --rm --gpus all ubuntu nvidia-smi` should
print your GPU.

The commands below say `docker compose`. With podman, type
`podman-compose` instead.

## 3. Get LingLang Home

```sh
git clone https://github.com/coding-crying/LingLang.git linglang
cd linglang
git checkout linglang-home-v1.0.0-rc.3
```

## 4. Configure

Run the configurator with your tier (it needs only Python 3, which Linux
already has):

```sh
python3 deploy/home/configure.py cpu        # or gpu8 / gpu16 / gpu24
```

This writes a `.env` file with the right models, voices and ports for that
tier. It holds no passwords; LingLang creates its own secrets on first start.

To use LingLang from **phones or other computers** in your home, add your
chosen hostname now (see step 7):

```sh
python3 deploy/home/configure.py cpu --lan linglang.home.arpa --force
```

Learning **Portuguese**? The tutor speaks European Portuguese with a pt-PT
voice. For Brazilian Portuguese, change these two lines in `.env`:

```sh
LINGLANG_TTS_MODEL_PT=speaches-ai/Kokoro-82M-v1.0-ONNX
LINGLANG_TTS_VOICE_PT=pf_dora
```

## 5. Start it

```sh
docker compose -f compose.home.yml up -d --build
```

The first start builds the app (about 10 minutes) and downloads the models:
about 4 GB for `cpu` and up to 20 GB for `gpu24`. Watch the download with:

```sh
docker compose -f compose.home.yml logs -f models-fetch
```

It is done when it prints `[models-fetch] done`. After that, the language model
needs 1–3 minutes to load. If you start talking before then, the tutor waits
until it is ready, then greets you.

## 6. Create your account

Open <http://127.0.0.1:8780/> in a browser **on the same computer**. The
first visit asks you to create the **owner** account (you). Choose the
language you want to learn and click **Start conversation**. Allow the
microphone when the browser asks.

To add family members, go to **Profile → Household → Create invite link**
and send them the link. Each link works once and expires after 3 days.

## 7. Phones and other computers (optional)

Browsers only allow the microphone on `localhost` or on HTTPS. LingLang Home
ships a small HTTPS proxy (Caddy) with its own private certificate
authority.

1. Make the hostname you chose in step 4 point to this computer's LAN
   address. Add it to your router's DNS. Or, on each device that has a hosts
   file, add a line such as `192.168.1.20 linglang.home.arpa`. Phones
   usually need the router option.
2. Start or restart: `docker compose -f compose.home.yml up -d`.
3. Export the certificate:
   `docker compose -f compose.home.yml cp https:/data/caddy/pki/authorities/local/root.crt ./linglang-root.crt`
4. Install `linglang-root.crt` on each device:
   - iPhone/iPad: AirDrop or mail it to yourself, open it, install the
     profile, then turn it on in **Settings → General → About → Certificate
     Trust Settings**.
   - Android: **Settings → Security → More → Install a certificate → CA
     certificate**.
   - Windows/macOS/Linux: import it into the system trust store (or Firefox's
     own store).
5. Open `https://linglang.home.arpa:8443/` on the device.

Your firewall must allow TCP 8443 and the UDP ports WebRTC uses (any high
port) from your home network. LingLang Home is **not** meant to be exposed to
the public internet.

## 8. Everyday care

**Back up** (do this before every upgrade):

```sh
docker compose -f compose.home.yml exec linglang linglang-admin backup
docker compose -f compose.home.yml cp linglang:/data/backups ./linglang-backups
```

Keep both files it prints (`.dump` and `.secrets.json`) somewhere safe; they
contain everyone's accounts and learning history.

**Restore** (on this machine or a new one, after steps 2–5):

```sh
docker compose -f compose.home.yml cp ./linglang-backups/manual-<stamp>.dump linglang:/data/backups/
docker compose -f compose.home.yml cp ./linglang-backups/manual-<stamp>.secrets.json linglang:/data/backups/
docker compose -f compose.home.yml exec linglang linglang-admin restore \
    /data/backups/manual-<stamp>.dump --secrets /data/backups/manual-<stamp>.secrets.json --yes
docker compose -f compose.home.yml restart linglang
```

**Upgrade:**

```sh
docker compose -f compose.home.yml exec linglang linglang-admin backup   # first
git fetch --tags
git checkout linglang-home-v<new version>
python3 deploy/home/configure.py <your tier> --force   # picks up the new version; your old .env is kept as a copy
docker compose -f compose.home.yml up -d --build
```

The app upgrades its database by itself, and saves an automatic pre-upgrade
copy in `/data/backups/pre-*.dump`. It never downgrades: to go back, check
out the previous version and restore that pre-upgrade dump.

**Forgot a password?** The owner runs:
`docker compose -f compose.home.yml exec linglang linglang-admin reset-password <name>`

**Stop / start:** `docker compose -f compose.home.yml stop` and `... start`.
`docker compose -f compose.home.yml down -v` **deletes all data**. Don't use
`-v` unless you mean it.
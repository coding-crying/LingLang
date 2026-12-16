"""LingLang Home one-shot model fetcher (compose service `models-fetch`).

  python models_fetch.py --tier gpu24 [--models /models] [--speech-url http://speech:8000]

- GGUF files for the tier are downloaded next to any existing file as
  `<file>.partial`, verified against the manifest sha256 and size, then
  renamed into place. Existing files are re-verified (size always, sha256
  once, recorded in manifest.lock.json) and never deleted.
- Speech models are installed through the speaches API
  (POST /v1/models/<id>), which downloads into its own HF cache volume.
- Exits non-zero on any mismatch; nothing half-written is ever used.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = Path(__file__).resolve().parent


def log(msg):
    print(f'[models-fetch] {msg}', flush=True)


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(8 << 20), b''):
            h.update(block)
    return h.hexdigest()


def fetch_gguf(entry, dest_dir, verified):
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / entry['file']
    if dest.exists():
        if dest.stat().st_size != entry['size']:
            raise SystemExit(f'{dest} has the wrong size; move it aside and re-run')
        if verified.get(entry['file']) == entry['sha256']:
            log(f'{entry["file"]} present (verified earlier)')
            return
        log(f'verifying existing {entry["file"]} ...')
        if sha256_of(dest) != entry['sha256']:
            raise SystemExit(f'{dest} sha256 mismatch; move it aside and re-run')
        verified[entry['file']] = entry['sha256']
        return
    url = f"https://huggingface.co/{entry['repo']}/resolve/{entry['revision']}/{entry['file']}"
    part = dest.with_name(dest.name + '.partial')
    have = part.stat().st_size if part.exists() else 0
    req = urllib.request.Request(url, headers={'User-Agent': 'linglang-home-models-fetch',
                                               **({'Range': f'bytes={have}-'} if have else {})})
    log(f'downloading {entry["file"]} ({entry["size"] / 1e9:.1f} GB) from {entry["repo"]}@{entry["revision"][:10]}')
    with urllib.request.urlopen(req, timeout=60) as r, open(part, 'ab' if have and r.status == 206 else 'wb') as out:
        done, last = (have if r.status == 206 else 0), time.time()
        for block in iter(lambda: r.read(8 << 20), b''):
            out.write(block)
            done += len(block)
            if time.time() - last > 15:
                log(f'  {done / entry["size"]:.0%}')
                last = time.time()
    if part.stat().st_size != entry['size'] or sha256_of(part) != entry['sha256']:
        raise SystemExit(f'{entry["file"]}: size/sha256 mismatch after download; kept {part} for inspection')
    os.replace(part, dest)
    verified[entry['file']] = entry['sha256']
    log(f'{entry["file"]} verified')


def _download_verified(url, dest, sha256, size):
    """Download url to dest via dest.partial; keep the partial on mismatch."""
    part = dest.with_name(dest.name + '.partial')
    req = urllib.request.Request(url, headers={'User-Agent': 'linglang-home-models-fetch'})
    with urllib.request.urlopen(req, timeout=60) as r, open(part, 'wb') as out:
        for block in iter(lambda: r.read(8 << 20), b''):
            out.write(block)
    if part.stat().st_size != size or sha256_of(part) != sha256:
        raise SystemExit(f'{dest.name}: size/sha256 mismatch after download; kept {part} for inspection')
    os.replace(part, dest)


def seed_piper(model_id, entry, cache_root):
    """Install a Piper voice that speaches does not publish (e.g. pt_PT) as a
    local Hugging Face cache repo. speaches lists any cached repo whose model
    card has library onnx + text-to-speech + tags {speaches, piper} and a
    4-part name piper-<lang>_<REGION>-<voice>-<quality>. Files come from the
    pinned upstream revision and are sha256-verified. Ownership follows the
    cache volume root so speaches (non-root) can still manage its cache."""
    cache_root = Path(cache_root)
    if not cache_root.is_dir():
        raise SystemExit(f'speech cache {cache_root} is not mounted')
    st = cache_root.stat()
    repo_dir = cache_root / ('models--' + model_id.replace('/', '--'))
    snap = repo_dir / 'snapshots' / entry['revision']
    if (snap / 'README.md').exists() and all(
            (snap / name).exists() and (snap / name).stat().st_size == f['size'] for name, f in entry['files'].items()):
        log(f'speech model {model_id}: present (seeded)')
        return
    snap.mkdir(parents=True, exist_ok=True)
    (repo_dir / 'refs').mkdir(exist_ok=True)
    for name, f in entry['files'].items():
        url = f"https://huggingface.co/{entry['source_repo']}/resolve/{entry['revision']}/{urllib.parse.quote(f['path'])}"
        log(f'downloading {model_id}/{name} from {entry["source_repo"]}@{entry["revision"][:10]}')
        _download_verified(url, snap / name, f['sha256'], f['size'])
    card = ('---\nlibrary_name: onnx\npipeline_tag: text-to-speech\ntags:\n- speaches\n- piper\n'
            f"language:\n- {entry['languages'][0]}\nlicense: {entry['license']}\n---\n\n"
            f"Seeded by LingLang Home models-fetch from {entry['source_repo']}@{entry['revision']} "
            f"({entry['files']['model.onnx']['path']}).\n")
    (snap / 'README.md').write_text(card)
    (repo_dir / 'refs' / 'main').write_text(entry['revision'])
    for path in [repo_dir, *repo_dir.rglob('*')]:
        os.chown(path, st.st_uid, st.st_gid)
    log(f'speech model {model_id}: seeded')


def wait_healthy(speech_url):
    for attempt in range(60):
        try:
            urllib.request.urlopen(f'{speech_url}/health', timeout=5)
            return
        except Exception:
            time.sleep(5)
    raise SystemExit(f'speech server {speech_url} never became healthy')


def install_speech(model_id, speech_url):
    req = urllib.request.Request(f'{speech_url}/v1/models/{model_id}', method='POST', data=b'')
    try:
        with urllib.request.urlopen(req, timeout=1800) as r:
            log(f'speech model {model_id}: HTTP {r.status}')
    except urllib.error.HTTPError as e:
        if e.code == 409:  # already installed
            log(f'speech model {model_id}: present')
        else:
            raise SystemExit(f'speech model {model_id}: HTTP {e.code} {e.read()[:300]!r}')


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--tier', default=os.environ.get('LINGLANG_TIER', 'remote'))
    ap.add_argument('--models', default=os.environ.get('LINGLANG_MODELS_DIR', '/models'))
    ap.add_argument('--speech-url', default=os.environ.get('LINGLANG_SPEECH_INTERNAL_URL', 'http://speech:8000'))
    ap.add_argument('--speech-cache', default=os.environ.get('LINGLANG_SPEECH_CACHE_DIR', '/speech-cache'),
                    help='the speaches Hugging Face hub cache volume (for seeded Piper voices)')
    ap.add_argument('--manifest', default=str(HERE / 'models.lock.json'))
    args = ap.parse_args(argv)
    manifest = json.loads(Path(args.manifest).read_text())
    if args.tier == 'remote':
        log('tier remote: nothing to fetch')
        return 0
    llms = [e for e in manifest['llm'].values() if args.tier in e['tier']]
    if not llms:
        raise SystemExit(f'unknown tier {args.tier!r}')
    root = Path(args.models)
    lock_path = root / 'manifest.lock.json'
    verified = json.loads(lock_path.read_text()).get('verified', {}) if lock_path.exists() else {}
    for entry in llms:
        fetch_gguf(entry, root / 'llm', verified)
    lock_path.write_text(json.dumps({'tier': args.tier, 'verified': verified}, indent=2))
    # speaches creates (and owns) its cache volume on start; wait for it before
    # installing or seeding anything.
    wait_healthy(args.speech_url)
    for model_id, entry in manifest['speech'].items():
        if args.tier in entry['tier']:
            if entry.get('seed') == 'piper':
                seed_piper(model_id, entry, args.speech_cache)
            else:
                install_speech(model_id, args.speech_url)
    log('done')
    return 0


if __name__ == '__main__':
    sys.exit(main())

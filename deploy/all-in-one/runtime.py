"""LingLang Home single-container supervisor.

Owns: persistent secrets, the embedded PostgreSQL 17 cluster, the forward-only
migration chain, environment mapping (ports, /data state paths, one local LLM
for every role), and the two long-running services (Node dashboard + Pipecat
voice runner). External databases (DATABASE_URL) are never migrated here.
"""
import json
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import time

DATA = Path(os.environ.get('LINGLANG_DATA_DIR', '/data'))
MIGRATIONS = Path(os.environ.get('LINGLANG_MIGRATIONS_DIR', '/app/deploy/all-in-one/migrations'))
KEYS = ('LINGLANG_VOICE_SERVICE_TOKEN', 'LINGLANG_VOICE_TICKET_SECRET', 'API_KEY_ENCRYPTION_SECRET', 'LINGLANG_PG_PASSWORD')
# Keys that existed before LINGLANG_PG_PASSWORD; an older secrets file is extended, never rewritten.
LEGACY_KEYS = KEYS[:3]
LOCK_ID = 7_244_119_031  # pg_advisory_lock key for migrations
KEEP_BACKUPS = 5


def log(msg):
    print(f'[runtime] {msg}', flush=True)


# ---------------------------------------------------------------- secrets
def persistent_secrets(root, env):
    root.mkdir(parents=True, exist_ok=True)
    path = root / 'secrets.json'
    if not path.exists():
        values = {key: env.get(key) or secrets.token_hex(32) for key in KEYS}
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as out:
            json.dump(values, out)
    values = json.loads(path.read_text())
    if any(not isinstance(values.get(k), str) or len(values[k]) < 32 for k in LEGACY_KEYS):
        raise ValueError('Invalid persistent secrets; refusing to overwrite')
    missing = [k for k in KEYS if k not in values]
    if missing:
        # Additive only: new keys are generated, existing ones are kept byte-for-byte.
        values.update({k: env.get(k) or secrets.token_hex(32) for k in missing})
        tmp = path.with_suffix('.tmp')
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as out:
            json.dump(values, out)
        os.replace(tmp, path)
    if any(not isinstance(values.get(k), str) or len(values[k]) < 32 for k in KEYS):
        raise ValueError('Invalid persistent secrets; refusing to overwrite')
    if any(env.get(k) and env[k] != values[k] for k in KEYS):
        raise ValueError('Configured secrets differ from volume; explicit rotation required')
    return values


# ---------------------------------------------------------------- environment
def _port(env, name, default):
    raw = env.get(name) or str(default)
    if not re.fullmatch(r'[0-9]{1,5}', raw) or not 1 <= int(raw) <= 65535:
        raise ValueError(f'{name} must be a TCP port number, got {raw!r}')
    return int(raw)


def ports(env):
    """Dashboard, voice runner and embedded Postgres ports (all configurable).

    With host networking every port is shared with the host, so none may be
    hardcoded. The voice runner and Postgres always bind loopback.
    """
    p = {
        'dashboard': _port(env, 'LINGLANG_PORT', 3000),
        'voice': _port(env, 'LINGLANG_VOICE_PORT', 7860),
        'postgres': _port(env, 'LINGLANG_PG_PORT', 5432),
    }
    if len(set(p.values())) != 3:
        raise ValueError(f'LINGLANG_PORT, LINGLANG_VOICE_PORT and LINGLANG_PG_PORT must differ: {p}')
    bind = env.get('LINGLANG_BIND') or '127.0.0.1'
    if not re.fullmatch(r'[0-9.]+|::1?|[0-9a-fA-F:]+', bind):
        raise ValueError(f'LINGLANG_BIND must be an IP address, got {bind!r}')
    p['bind'] = bind
    return p


def port_env(p):
    return {
        'DASHBOARD_PORT': str(p['dashboard']),
        'DASHBOARD_HOST': p['bind'],
        'LINGLANG_INTERNAL_URL': f"http://127.0.0.1:{p['dashboard']}",
        'INTERNAL_API_BASE': f"http://127.0.0.1:{p['dashboard']}",
        'LINGLANG_VOICE_RUNNER_URL': f"http://127.0.0.1:{p['voice']}",
    }


STATE_PATHS = {
    # env var -> (path under /data, is_file). SPEC §6.
    'INGEST_UPLOAD_DIR': ('uploads', False),
    'LINGLANG_CALL_AUDIO_DIR': ('call-audio', False),
    'CONVERSATION_OUTBOX_DIR': ('outbox', False),
    'TUTOR_LOG': ('logs/tutor-live.log', True),
    'TUTOR_EVENTS_FILE': ('logs/tutor-events.jsonl', True),
}


def state_env(root, env, owner=None):
    """Point every piece of mutable state at the /data volume (explicit env wins)."""
    out = {}
    for name, (rel, is_file) in STATE_PATHS.items():
        value = env.get(name) or str(root / rel)
        directory = Path(value).parent if is_file else Path(value)
        directory.mkdir(parents=True, exist_ok=True)
        if owner is not None:
            os.chown(directory, *owner)
        out[name] = value
    (root / 'backups').mkdir(parents=True, exist_ok=True)
    return out


LLM_ROLES = ('PROCESSOR_LLM', 'SUPERVISOR_LLM', 'SUPERVISOR_PLANNER_LLM', 'LINGLANG_REVIEW_LLM', 'LOCAL_LLM', 'CONVERSATION_LLM')
CLOUD_LLM_VARS = ('CLOUD_PROCESSOR_LLM_URL', 'CLOUD_PROCESSOR_LLM_KEY', 'CLOUD_PROCESSOR_LLM_MODEL',
                  'CLOUD_SUPERVISOR_LLM_URL', 'CLOUD_SUPERVISOR_LLM_KEY', 'CLOUD_SUPERVISOR_LLM_MODEL')
# A closed loopback port: embedding calls fail fast and fall back to no
# embedding instead of reaching whatever happens to listen on the host.
EMBED_DISABLED = 'http://127.0.0.1:9/v1/embeddings'


def role_env(env):
    """One local LLM for every role (SPEC §3, checklist step 6).

    Only for LINGLANG_PROVIDER_POLICY=deployment outside Gemini mode. Explicit
    per-role settings win. Cloud fallbacks are removed so analysis can never
    silently leave the box. Returns (updates, removals).
    """
    updates, removals = {}, []
    if env.get('LINGLANG_PROVIDER_POLICY') != 'deployment' or env.get('SERVICE_MODE') == 'gemini':
        return updates, removals
    url, model, key = env.get('LINGLANG_LLM_URL'), env.get('LINGLANG_LLM_MODEL'), env.get('LINGLANG_LLM_API_KEY', '')
    if url and model:
        for role in LLM_ROLES:
            if not env.get(f'{role}_URL'):
                updates[f'{role}_URL'] = url
                updates[f'{role}_MODEL'] = model
                updates[f'{role}_KEY'] = key
    for name in ('STT', 'TTS'):
        if env.get(f'LINGLANG_{name}_URL') and not env.get(f'LOCAL_{name}_URL'):
            updates[f'LOCAL_{name}_URL'] = env[f'LINGLANG_{name}_URL']
            updates[f'LOCAL_{name}_MODEL'] = env.get(f'LINGLANG_{name}_MODEL', '')
    # Local endpoints speak llama.cpp/vLLM chat_template_kwargs; reasoning off
    # by default so JSON grading fits the processor's token budget.
    updates['PROCESSOR_REASONING_EFFORT'] = env.get('PROCESSOR_REASONING_EFFORT') or 'none'
    # Local hardware grades slower than a hosted endpoint (and shares the model
    # with the live tutor); the 15 s hosted default dropped real turns.
    updates['PROCESSOR_LLM_TIMEOUT_MS'] = env.get('PROCESSOR_LLM_TIMEOUT_MS') or '90000'
    updates['EMBED_URL'] = env.get('LINGLANG_EMBED_URL') or EMBED_DISABLED
    if env.get('LINGLANG_EMBED_MODEL'):
        updates['EMBED_MODEL'] = env['LINGLANG_EMBED_MODEL']
    removals = [k for k in CLOUD_LLM_VARS if k in env]
    return updates, removals


def missing_endpoints(env):
    if env.get('LINGLANG_PROVIDER_POLICY') != 'deployment' or env.get('SERVICE_MODE') == 'gemini':
        return []
    return [f'LINGLANG_{c}_{f}' for c in ('LLM', 'STT', 'TTS') for f in ('URL', 'MODEL') if not env.get(f'LINGLANG_{c}_{f}')]


# ---------------------------------------------------------------- migrations
class MigrationError(RuntimeError):
    pass


def known_migrations(directory=MIGRATIONS):
    found = []
    for path in sorted(Path(directory).glob('*.sql')):
        if not re.fullmatch(r'[0-9]{4}_[a-z0-9_]+\.sql', path.name):
            raise MigrationError(f'Unexpected migration file name {path.name}')
        found.append((path.stem, path))
    numbers = [v.split('_', 1)[0] for v, _ in found]
    if len(set(numbers)) != len(numbers):
        raise MigrationError('Duplicate migration numbers')
    if not found or not found[0][0].startswith('0000_'):
        raise MigrationError('Migration chain must start at 0000')
    return found


def _psql(url, sql, env, *extra):
    result = subprocess.run(['psql', url, '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-At', *extra],
                            input=sql, text=True, env=env, capture_output=True)
    if result.returncode != 0:
        raise MigrationError(result.stderr.strip() or f'psql exited {result.returncode}')
    return result.stdout


def applied_migrations(url, env):
    out = _psql(url, "SELECT to_regclass('public.home_schema_migrations') IS NOT NULL;", env).strip()
    if out != 't':
        users = _psql(url, "SELECT to_regclass('public.users') IS NOT NULL;", env).strip()
        if users == 't':
            raise MigrationError('Database has LingLang tables but no migration history '
                                 '(a 0.1.0-preview volume?). Home needs a fresh volume; see docs/linglang-home/README.md')
        return []
    return [line for line in _psql(url, 'SELECT version FROM public.home_schema_migrations ORDER BY version;', env).splitlines() if line]


def prune_backups(directory, keep=KEEP_BACKUPS):
    dumps = sorted(Path(directory).glob('pre-*.dump'), key=lambda p: p.stat().st_mtime)
    for old in dumps[:-keep] if keep else dumps:
        old.unlink()


def migrate(url, env, data_root=DATA, directory=MIGRATIONS, backup=True):
    """Apply pending migrations in order, each in its own transaction.

    Refuses to run when the database knows a migration this image does not
    (no silent downgrade). Before upgrading a non-empty install it writes a
    pg_dump -Fc to <data>/backups. Returns the list of applied versions.
    """
    chain = known_migrations(directory)
    known = [v for v, _ in chain]
    # Session-level advisory lock held by a dedicated psql for the whole run.
    locker = subprocess.Popen(['psql', url, '-X', '-q', '-v', 'ON_ERROR_STOP=1'], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
    try:
        locker.stdin.write(f'SELECT pg_advisory_lock({LOCK_ID}) \\g /dev/null\n\\echo locked\n')
        locker.stdin.flush()
        line = locker.stdout.readline()
        if line.strip() != 'locked':
            raise MigrationError('Could not take the migration lock: ' + line + (locker.stderr.read() if locker.poll() is not None else ''))
        applied = applied_migrations(url, env)
        unknown = [v for v in applied if v not in known]
        if unknown:
            raise MigrationError(f'Database schema is newer than this image (unknown migrations {unknown}); '
                                 'refusing to start. Use the matching or a newer image.')
        if applied != known[:len(applied)]:
            raise MigrationError(f'Applied migrations {applied} are not a prefix of the image chain {known}')
        pending = chain[len(applied):]
        if not pending:
            _write_version(data_root, known[-1])
            return []
        if applied and backup:
            dest = Path(data_root) / 'backups' / f'pre-{applied[-1]}-to-{pending[-1][0]}.dump'
            dest.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(['pg_dump', '-Fc', '-f', str(dest), url], check=True, env=env)
            log(f'pre-upgrade backup written: {dest}')
            prune_backups(dest.parent)
        done = []
        for version, path in pending:
            sql = (path.read_text() +
                   '\nCREATE TABLE IF NOT EXISTS public.home_schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT NOW());'
                   f"\nINSERT INTO public.home_schema_migrations(version) VALUES ('{version}');\n")
            log(f'applying migration {version}')
            _psql(url, sql, env, '--single-transaction')
            done.append(version)
            _write_version(data_root, version)
        return done
    finally:
        try:
            locker.stdin.close()
        except Exception:
            pass
        try:
            locker.wait(timeout=10)
        except subprocess.TimeoutExpired:
            locker.kill()


def _write_version(data_root, version):
    path = Path(data_root) / 'schema-version'
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(version + '\n')


# ---------------------------------------------------------------- postgres
def start_embedded_postgres(root, env, port, start):
    import pwd
    pguser = pwd.getpwnam('postgres')
    pg = root / 'postgres'
    pg.mkdir(exist_ok=True)
    os.chown(pg, pguser.pw_uid, pguser.pw_gid)
    pg.chmod(0o700)
    password = env['LINGLANG_PG_PASSWORD']
    if not (pg / 'PG_VERSION').exists():
        pwfile = root / '.pg-initpw'
        fd = os.open(pwfile, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as out:
            out.write(password)
        os.chown(pwfile, pguser.pw_uid, pguser.pw_gid)
        try:
            # Password auth on TCP even on loopback: with host networking any
            # local user could otherwise reach a trust-auth cluster.
            subprocess.run(['gosu', 'postgres', 'initdb', '-D', str(pg), '-U', 'postgres', f'--pwfile={pwfile}',
                            '--auth-local=peer', '--auth-host=scram-sha-256'], check=True, env=env)
        finally:
            pwfile.unlink(missing_ok=True)
    process = start(['gosu', 'postgres', 'postgres', '-D', str(pg), '-h', '127.0.0.1', '-p', str(port), '-k', '/tmp'])
    for _ in range(240):
        if process.poll() is not None:
            raise RuntimeError('Embedded PostgreSQL exited')
        if subprocess.run(['pg_isready', '-h', '127.0.0.1', '-p', str(port), '-U', 'postgres'],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
            break
        time.sleep(0.25)
    else:
        raise RuntimeError('Embedded PostgreSQL startup timed out')
    return f'postgresql://postgres:{password}@127.0.0.1:{port}/postgres'


# ---------------------------------------------------------------- main
def main():
    env = dict(os.environ)
    root = DATA
    env.update(persistent_secrets(root, env))
    p = ports(env)
    env.update(port_env(p))
    import pwd
    app_user = pwd.getpwnam('linglang')
    owner = (app_user.pw_uid, app_user.pw_gid)
    appdata = root / 'app'
    appdata.mkdir(exist_ok=True)
    os.chown(appdata, *owner)
    env.update(state_env(root, env, owner))
    updates, removals = role_env(env)
    env.update(updates)
    for name in removals:
        log(f'ignoring {name}: deployment policy keeps analysis on the configured local LLM')
        env.pop(name, None)
    missing = missing_endpoints(env)
    if missing:
        log('WARNING voice and tutor replies need ' + ', '.join(missing) + ' (see .env.home.example)')
    children = []

    def start(command, cwd=None):
        process = subprocess.Popen(command, cwd=cwd, env=env, start_new_session=True)
        children.append(process)
        return process

    def stop(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        if not env.get('DATABASE_URL'):
            env['DATABASE_URL'] = start_embedded_postgres(root, env, p['postgres'], start)
            applied = migrate(env['DATABASE_URL'], env, root)
            log(f"schema at {(root / 'schema-version').read_text().strip()}" + (f' (applied {applied})' if applied else ''))
        else:
            log('external DATABASE_URL: migrations are not applied automatically')
        data = Path('/app/agents/data')
        if not data.exists():
            data.symlink_to(appdata, target_is_directory=True)
        log(f"dashboard on http://{p['bind']}:{p['dashboard']} (voice runner 127.0.0.1:{p['voice']}, postgres 127.0.0.1:{p['postgres']})")
        start(['gosu', 'linglang', 'pnpm', 'dashboard'], cwd='/app/agents')
        start(['gosu', 'linglang', 'python', '-m', 'product_bot', '--transport', 'webrtc',
               '--host', '127.0.0.1', '--port', str(p['voice'])], cwd='/app/voice-py')
        while True:
            if any(c.poll() is not None for c in children):
                raise RuntimeError('A required service exited')
            time.sleep(0.5)
    except KeyboardInterrupt:
        pass
    except MigrationError as error:
        log(f'migration failed: {error}')
        raise SystemExit(3)
    finally:
        for c in reversed(children):
            if c.poll() is None:
                os.killpg(c.pid, signal.SIGTERM)
        for c in reversed(children):
            try:
                c.wait(timeout=15)
            except subprocess.TimeoutExpired:
                os.killpg(c.pid, signal.SIGKILL)
                c.wait()


if __name__ == '__main__':
    main()

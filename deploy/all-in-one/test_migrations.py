"""Migration-chain tests for LingLang Home (SPEC §7, checklist step 8).

Runs INSIDE the Home image (it needs PostgreSQL 17 + pgvector, psql, pg_dump
and the agents node_modules for drizzle-kit), against throwaway clusters:

  podman run --rm -v "$PWD:/src:ro" --entrypoint python localhost/linglang-home:<tag> \
      /src/deploy/all-in-one/test_migrations.py

Proves:
  1. empty DB + full chain == schema.ts (drizzle-kit push against the chained
     DB, filtered to schema.ts tables, reports no changes);
  2. upgrade baseline -> baseline+1 with data: pre-upgrade pg_dump written,
     data intact, new column defaulted;
  3. a database newer than the image is refused (no silent downgrade);
  4. concurrent starts: the advisory lock lets exactly one apply the chain;
  5. a legacy (unversioned, non-empty) database is refused.
"""
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import runtime  # noqa: E402

AGENTS = Path(os.environ.get('LINGLANG_AGENTS_DIR', '/app/agents'))
SCHEMA_TS = Path(os.environ.get('LINGLANG_SCHEMA_TS', str(HERE.parents[1] / 'agents/src/db/schema.ts')))
CHAIN = HERE / 'migrations'

# Hosted drift that predates Home: objects created by hand-applied raw SQL
# (agents/drizzle/0020..0031) that schema.ts does not declare. drizzle-kit
# would drop them; the app needs them. Any statement NOT in this set fails the
# test, so new drift between schema.ts and the chain is caught.
PRE_EXISTING_DRIFT = {
    'DROP INDEX "user_language_levels_estimator_idx";',
    'ALTER TABLE "user_persona" DROP COLUMN "preferences_migrated";',
    'DROP SEQUENCE "public"."conversation_events_seq_seq";',
    'DROP SEQUENCE "public"."course_research_attempts_id_seq";',
    'DROP SEQUENCE "public"."telemetry_events_id_seq";',
}


class Cluster:
    """A throwaway PG17 cluster on a private port, owned by `postgres`."""

    def __init__(self, port):
        self.dir = Path(tempfile.mkdtemp(prefix='llh-pg-'))
        shutil.chown(self.dir, 'postgres', 'postgres')
        self.port = port
        subprocess.run(['gosu', 'postgres', 'initdb', '-D', str(self.dir / 'pg'), '-U', 'postgres', '--auth=trust'],
                       check=True, stdout=subprocess.DEVNULL)
        self.proc = subprocess.Popen(['gosu', 'postgres', 'postgres', '-D', str(self.dir / 'pg'), '-h', '127.0.0.1',
                                      '-p', str(port), '-k', str(self.dir)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(200):
            if subprocess.run(['pg_isready', '-h', '127.0.0.1', '-p', str(port)], stdout=subprocess.DEVNULL).returncode == 0:
                break
            subprocess.run(['sleep', '0.1'])
        else:
            raise RuntimeError('cluster did not start')

    def url(self, db='postgres'):
        return f'postgresql://postgres@127.0.0.1:{self.port}/{db}'

    def sql(self, q, db='postgres'):
        return runtime._psql(self.url(db), q, dict(os.environ)).strip()

    def fresh_db(self, name):
        self.sql(f'DROP DATABASE IF EXISTS {name} WITH (FORCE); CREATE DATABASE {name};')
        return self.url(name)

    def stop(self):
        self.proc.terminate()
        self.proc.wait(timeout=30)
        shutil.rmtree(self.dir, ignore_errors=True)


def chain_dir(upto):
    d = Path(tempfile.mkdtemp(prefix='llh-chain-'))
    for v, path in runtime.known_migrations(CHAIN):
        if int(v.split('_', 1)[0]) <= upto:
            shutil.copy(path, d / path.name)
    return d


class MigrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pg = Cluster(int(os.environ.get('LLH_TEST_PG_PORT', '55499')))
        cls.data = Path(tempfile.mkdtemp(prefix='llh-data-'))

    @classmethod
    def tearDownClass(cls):
        cls.pg.stop()
        shutil.rmtree(cls.data, ignore_errors=True)

    def test_1_chain_equals_schema_ts(self):
        url = self.pg.fresh_db('chain_eq')
        applied = runtime.migrate(url, dict(os.environ), self.data, CHAIN, backup=False)
        self.assertEqual(applied, [v for v, _ in runtime.known_migrations(CHAIN)])
        tables = sorted(set(re.findall(r"pgTable\(\s*'([a-z0-9_]+)'", SCHEMA_TS.read_text())))
        self.assertGreater(len(tables), 20)
        work = Path(tempfile.mkdtemp(prefix='llh-dk-', dir=str(AGENTS)))
        try:
            (work / 'drizzle.config.mjs').write_text(
                'export default ' + repr({'dialect': 'postgresql', 'schema': str(SCHEMA_TS), 'tablesFilter': tables,
                                          'dbCredentials': {'url': url}}).replace("'", '"') + ';\n')
            r = subprocess.run([str(AGENTS / 'node_modules/.bin/drizzle-kit'), 'push', '--config', str(work / 'drizzle.config.mjs'),
                                '--verbose', '--strict=false'], cwd=AGENTS, text=True, capture_output=True, timeout=300,
                               input='\n')
        finally:
            shutil.rmtree(work, ignore_errors=True)
        out = r.stdout + r.stderr
        statements = set()
        if 'No changes detected' not in out:
            body = out.split('You are about to execute current statements:', 1)
            self.assertEqual(len(body), 2, f'unexpected drizzle-kit output:\n{out[-4000:]}')
            for line in body[1].splitlines()[1:]:
                if not line.strip():
                    if statements:
                        break
                    continue
                statements.add(line.strip())
        unexpected = statements - PRE_EXISTING_DRIFT
        self.assertEqual(unexpected, set(), f'chain differs from schema.ts beyond the documented drift:\n{out[-4000:]}')

    def test_2_upgrade_with_data_writes_backup(self):
        url = self.pg.fresh_db('upgrade')
        data = Path(tempfile.mkdtemp(prefix='llh-up-'))
        self.assertEqual(runtime.migrate(url, dict(os.environ), data, chain_dir(0)), ['0000_home_baseline'])
        self.pg.sql("INSERT INTO users(id, username, native_language) VALUES ('alice', 'alice', 'en');"
                    "INSERT INTO lexemes(id, lemma, pos, language, translation) VALUES ('pt:cafe', 'café', 'noun', 'pt', 'coffee');"
                    "INSERT INTO user_vocabulary(user_id, lexeme_id) VALUES ('alice', 'pt:cafe');", 'upgrade')
        applied = runtime.migrate(url, dict(os.environ), data, CHAIN)
        self.assertEqual(applied, [v for v, _ in runtime.known_migrations(CHAIN)][1:])
        dumps = list((data / 'backups').glob('pre-0000_home_baseline-to-*.dump'))
        self.assertEqual(len(dumps), 1, 'pre-upgrade pg_dump missing')
        self.assertGreater(dumps[0].stat().st_size, 1000)
        self.assertEqual(self.pg.sql("SELECT role FROM users WHERE id='alice'", 'upgrade'), 'member')
        self.assertEqual(self.pg.sql("SELECT count(*) FROM user_vocabulary WHERE user_id='alice'", 'upgrade'), '1')
        self.assertEqual((data / 'schema-version').read_text().strip(), runtime.known_migrations(CHAIN)[-1][0])
        self.assertEqual(runtime.migrate(url, dict(os.environ), data, CHAIN), [], 'second start is a no-op')

    def test_3_newer_database_is_refused(self):
        url = self.pg.fresh_db('newer')
        runtime.migrate(url, dict(os.environ), self.data, CHAIN, backup=False)
        with self.assertRaisesRegex(runtime.MigrationError, 'newer than this image'):
            runtime.migrate(url, dict(os.environ), self.data, chain_dir(0))

    def test_4_concurrent_start_applies_once(self):
        url = self.pg.fresh_db('race')
        results, errors = [], []

        def go():
            try:
                results.append(runtime.migrate(url, dict(os.environ), self.data, CHAIN, backup=False))
            except Exception as e:  # pragma: no cover - reported below
                errors.append(e)
        threads = [threading.Thread(target=go) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        self.assertEqual(sorted(len(r) for r in results), [0, 0, len(runtime.known_migrations(CHAIN))])
        self.assertEqual(self.pg.sql('SELECT count(*) FROM home_schema_migrations', 'race'),
                         str(len(runtime.known_migrations(CHAIN))))

    def test_5_legacy_volume_is_refused(self):
        url = self.pg.fresh_db('legacy')
        self.pg.sql('CREATE TABLE users(id text primary key);', 'legacy')
        with self.assertRaisesRegex(runtime.MigrationError, 'no migration history'):
            runtime.migrate(url, dict(os.environ), self.data, CHAIN)


if __name__ == '__main__':
    unittest.main(verbosity=2)

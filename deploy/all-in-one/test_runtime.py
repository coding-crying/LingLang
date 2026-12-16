"""Unit tests for the LingLang Home supervisor (no database, no container)."""
import json
import os
import tempfile
import unittest
from pathlib import Path

import runtime
from runtime import (EMBED_DISABLED, LLM_ROLES, MigrationError, known_migrations, missing_endpoints,
                     persistent_secrets, port_env, ports, prune_backups, role_env, state_env)


class SecretsTests(unittest.TestCase):
    def test_secrets_persist_and_are_private(self):
        with tempfile.TemporaryDirectory() as root:
            first = persistent_secrets(Path(root), {})
            second = persistent_secrets(Path(root), {})
            self.assertEqual(first, second)
            self.assertEqual(len(set(first.values())), len(runtime.KEYS))
            self.assertTrue(all(len(v) >= 32 for v in first.values()))
            self.assertEqual(os.stat(Path(root) / 'secrets.json').st_mode & 0o777, 0o600)

    def test_existing_corrupt_secret_file_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'secrets.json'
            path.write_text('{}')
            with self.assertRaises(ValueError):
                persistent_secrets(Path(root), {})
            self.assertEqual(path.read_text(), '{}')

    def test_legacy_file_is_extended_not_rewritten(self):
        with tempfile.TemporaryDirectory() as root:
            legacy = {k: 'a' * 64 for k in runtime.LEGACY_KEYS}
            (Path(root) / 'secrets.json').write_text(json.dumps(legacy))
            values = persistent_secrets(Path(root), {})
            for k in runtime.LEGACY_KEYS:
                self.assertEqual(values[k], 'a' * 64)
            self.assertGreaterEqual(len(values['LINGLANG_PG_PASSWORD']), 32)
            self.assertEqual(os.stat(Path(root) / 'secrets.json').st_mode & 0o777, 0o600)

    def test_mismatched_env_secret_is_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            persistent_secrets(Path(root), {})
            with self.assertRaises(ValueError):
                persistent_secrets(Path(root), {'API_KEY_ENCRYPTION_SECRET': 'b' * 64})


class PortTests(unittest.TestCase):
    def test_defaults(self):
        p = ports({})
        self.assertEqual((p['dashboard'], p['voice'], p['postgres'], p['bind']), (3000, 7860, 5432, '127.0.0.1'))

    def test_configured_ports_flow_into_every_url(self):
        p = ports({'LINGLANG_PORT': '13180', 'LINGLANG_VOICE_PORT': '13181', 'LINGLANG_PG_PORT': '13182'})
        env = port_env(p)
        self.assertEqual(env['DASHBOARD_PORT'], '13180')
        self.assertEqual(env['LINGLANG_INTERNAL_URL'], 'http://127.0.0.1:13180')
        self.assertEqual(env['INTERNAL_API_BASE'], 'http://127.0.0.1:13180')
        self.assertEqual(env['LINGLANG_VOICE_RUNNER_URL'], 'http://127.0.0.1:13181')
        self.assertEqual(env['DASHBOARD_HOST'], '127.0.0.1')

    def test_invalid_or_colliding_ports_are_rejected(self):
        for bad in ({'LINGLANG_PORT': 'abc'}, {'LINGLANG_PORT': '0'}, {'LINGLANG_PORT': '70000'},
                    {'LINGLANG_PORT': '7860'}, {'LINGLANG_BIND': 'example.com'}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                ports(bad)


class StateTests(unittest.TestCase):
    def test_state_lives_under_data_and_survives_a_second_start(self):
        with tempfile.TemporaryDirectory() as root:
            env = state_env(Path(root), {})
            for name in ('INGEST_UPLOAD_DIR', 'LINGLANG_CALL_AUDIO_DIR', 'CONVERSATION_OUTBOX_DIR', 'TUTOR_LOG', 'TUTOR_EVENTS_FILE'):
                self.assertTrue(env[name].startswith(root), name)
            marker = Path(env['INGEST_UPLOAD_DIR']) / 'book.pdf'
            marker.write_text('x')
            Path(env['TUTOR_LOG']).write_text('log')
            again = state_env(Path(root), {})
            self.assertEqual(env, again)
            self.assertEqual(marker.read_text(), 'x')
            self.assertEqual(Path(again['TUTOR_LOG']).read_text(), 'log')
            self.assertTrue((Path(root) / 'backups').is_dir())

    def test_explicit_paths_win(self):
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as other:
            env = state_env(Path(root), {'INGEST_UPLOAD_DIR': other})
            self.assertEqual(env['INGEST_UPLOAD_DIR'], other)


class RoleTests(unittest.TestCase):
    base = {'LINGLANG_PROVIDER_POLICY': 'deployment', 'SERVICE_MODE': 'cloud',
            'LINGLANG_LLM_URL': 'http://127.0.0.1:18000/v1', 'LINGLANG_LLM_MODEL': 'm'}

    def test_one_llm_for_every_role_and_no_cloud(self):
        env = dict(self.base, CLOUD_PROCESSOR_LLM_URL='https://cloud.example/v1', CLOUD_SUPERVISOR_LLM_KEY='k')
        updates, removals = role_env(env)
        for role in LLM_ROLES:
            self.assertEqual(updates[f'{role}_URL'], 'http://127.0.0.1:18000/v1', role)
            self.assertEqual(updates[f'{role}_MODEL'], 'm', role)
        self.assertEqual(sorted(removals), ['CLOUD_PROCESSOR_LLM_URL', 'CLOUD_SUPERVISOR_LLM_KEY'])
        self.assertEqual(updates['EMBED_URL'], EMBED_DISABLED)
        self.assertEqual(updates['PROCESSOR_REASONING_EFFORT'], 'none')
        self.assertEqual(updates['PROCESSOR_LLM_TIMEOUT_MS'], '90000')
        explicit, _ = role_env(dict(self.base, PROCESSOR_LLM_TIMEOUT_MS='30000'))
        self.assertEqual(explicit['PROCESSOR_LLM_TIMEOUT_MS'], '30000')

    def test_explicit_role_wins(self):
        updates, _ = role_env(dict(self.base, PROCESSOR_LLM_URL='http://127.0.0.1:9999/v1'))
        self.assertNotIn('PROCESSOR_LLM_URL', updates)
        self.assertEqual(updates['SUPERVISOR_LLM_URL'], 'http://127.0.0.1:18000/v1')

    def test_gemini_and_user_policy_are_untouched(self):
        self.assertEqual(role_env(dict(self.base, SERVICE_MODE='gemini')), ({}, []))
        self.assertEqual(role_env(dict(self.base, LINGLANG_PROVIDER_POLICY='user')), ({}, []))

    def test_missing_endpoints_are_reported(self):
        self.assertEqual(missing_endpoints(dict(self.base, LINGLANG_STT_URL='u', LINGLANG_STT_MODEL='s',
                                                LINGLANG_TTS_URL='u')), ['LINGLANG_TTS_MODEL'])


class MigrationFileTests(unittest.TestCase):
    def test_shipped_chain_is_well_formed(self):
        chain = known_migrations(Path(__file__).parent / 'migrations')
        self.assertTrue(chain[0][0].startswith('0000_'))
        numbers = [int(v.split('_', 1)[0]) for v, _ in chain]
        self.assertEqual(numbers, list(range(len(numbers))))

    def test_bad_chains_are_rejected(self):
        for names in (['0001_a.sql'], ['0000_a.sql', '0000_b.sql'], ['0000_a.sql', 'x.sql']):
            with self.subTest(names=names), tempfile.TemporaryDirectory() as d:
                for n in names:
                    (Path(d) / n).write_text('SELECT 1;')
                with self.assertRaises(MigrationError):
                    known_migrations(Path(d))

    def test_prune_keeps_newest(self):
        with tempfile.TemporaryDirectory() as d:
            for i in range(8):
                p = Path(d) / f'pre-{i}.dump'
                p.write_text('x')
                os.utime(p, (i, i))
            prune_backups(d, keep=5)
            self.assertEqual(sorted(p.name for p in Path(d).glob('*.dump')), [f'pre-{i}.dump' for i in range(3, 8)])


if __name__ == '__main__':
    unittest.main()

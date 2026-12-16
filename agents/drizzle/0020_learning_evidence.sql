-- SPDX-FileCopyrightText: 2025 LiveKit, Inc.
-- SPDX-License-Identifier: Apache-2.0
-- Additive, shadow-only evidence ledger. Historical vocabulary/reviews are untouched.
CREATE TABLE IF NOT EXISTS learning_evidence_events (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id text NOT NULL, turn_id text NOT NULL, language text NOT NULL,
  occurred_at timestamptz NOT NULL, packet_hash text NOT NULL, packet jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, session_id, turn_id)
);
CREATE INDEX IF NOT EXISTS learning_evidence_user_time ON learning_evidence_events(user_id, language, occurred_at DESC);
CREATE TABLE IF NOT EXISTS learning_evidence_assessments (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  event_id text NOT NULL REFERENCES learning_evidence_events(id) ON DELETE CASCADE,
  revision_key text NOT NULL, model text NOT NULL, fingerprint text NOT NULL,
  prompt_version text NOT NULL, contract_version text NOT NULL, example_version text NOT NULL,
  status text NOT NULL CHECK(status IN ('pending','accepted','rejected','error')),
  history jsonb NOT NULL DEFAULT '[]', result jsonb, projections jsonb NOT NULL DEFAULT '[]',
  attempt_token text NOT NULL DEFAULT gen_random_uuid()::text, attempts integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(event_id, revision_key)
);
CREATE INDEX IF NOT EXISTS learning_evidence_assessment_status ON learning_evidence_assessments(status, updated_at);
CREATE TABLE IF NOT EXISTS learning_evidence_capabilities (
  fingerprint text NOT NULL, model text NOT NULL, language text NOT NULL, prompt_version text NOT NULL,
  approved boolean NOT NULL DEFAULT false, capabilities jsonb NOT NULL DEFAULT '[]',
  report text NOT NULL DEFAULT '', expires_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(fingerprint,model,language,prompt_version),
  CHECK(NOT approved OR length(trim(report)) > 0)
);
-- Bounded optional retrieval cache; deliberately separate from sentence embeddings.
CREATE TABLE IF NOT EXISTS learning_evidence_vectors (
  event_id text NOT NULL REFERENCES learning_evidence_events(id) ON DELETE CASCADE,
  model text NOT NULL, format_version text NOT NULL, embedding jsonb NOT NULL,
  PRIMARY KEY(event_id,model,format_version),
  CHECK(jsonb_typeof(embedding)='array')
);

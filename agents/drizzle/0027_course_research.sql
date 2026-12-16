-- SPDX-FileCopyrightText: 2025 LiveKit, Inc.
--
-- SPDX-License-Identifier: Apache-2.0

-- Course exposure is learner-confirmed history, never observed mastery.
CREATE TABLE IF NOT EXISTS course_research (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  language text NOT NULL,
  source_id text REFERENCES content_sources(id) ON DELETE CASCADE,
  input jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object'),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'researching', 'needs_input', 'ready', 'confirmed', 'failed')),
  stage text NOT NULL DEFAULT 'Queued',
  summary text NOT NULL DEFAULT '',
  citations jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(citations) = 'array'),
  coverage jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(coverage) = 'array'),
  uncertainties jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(uncertainties) = 'array'),
  questions jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(questions) = 'array'),
  selected_coverage_ids jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(selected_coverage_ids) = 'array'),
  learner_note text NOT NULL DEFAULT '',
  error text,
  generation integer NOT NULL DEFAULT 0,
  run_token text,
  lease_until timestamptz,
  lease_attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (input->>'language' = language),
  CHECK ((input->>'sourceId') IS NOT DISTINCT FROM source_id),
  CHECK ((run_token IS NULL) = (lease_until IS NULL))
);

-- This table has not deployed yet. ADD IF NOT EXISTS also supports reapplying
-- the earlier development migration without dropping records or resetting revisions.
ALTER TABLE course_research ADD COLUMN IF NOT EXISTS revision text NOT NULL DEFAULT gen_random_uuid()::text;
ALTER TABLE course_research ADD COLUMN IF NOT EXISTS last_confirmation_revision text;
ALTER TABLE course_research ADD COLUMN IF NOT EXISTS last_confirmation_hash text;
CREATE OR REPLACE FUNCTION course_research_json_string_bytes(value text) RETURNS integer
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT octet_length(to_json(value)::text) $$;
-- Conservative upper bound on the complete public JSON record (UTF-8), including
-- escaping/keys, timestamps and revision. JSONB text includes separator spaces;
-- 1024 bytes additionally cover the fixed public envelope. Never truncate detail.
ALTER TABLE course_research ADD COLUMN IF NOT EXISTS record_bytes integer GENERATED ALWAYS AS (
  1024 + course_research_json_string_bytes(id) + octet_length(input::text) +
  course_research_json_string_bytes(status) + course_research_json_string_bytes(stage) +
  course_research_json_string_bytes(summary) + octet_length(citations::text) +
  octet_length(coverage::text) + octet_length(uncertainties::text) +
  octet_length(questions::text) + octet_length(selected_coverage_ids::text) +
  course_research_json_string_bytes(learner_note) + coalesce(course_research_json_string_bytes(error), 4)
) STORED;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='course_research'::regclass AND conname='course_research_record_bytes_limit') THEN
    ALTER TABLE course_research ADD CONSTRAINT course_research_record_bytes_limit CHECK (record_bytes <= 262144);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='course_research'::regclass AND conname='course_research_mapping_reference_limit') THEN
    ALTER TABLE course_research ADD CONSTRAINT course_research_mapping_reference_limit CHECK (
      jsonb_array_length(jsonb_path_query_array(coverage, '$[*].chunkIds[*]')) <= 512
    );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS course_research_owner_language_idx
  ON course_research (user_id, language, created_at DESC);
CREATE INDEX IF NOT EXISTS course_research_queue_idx
  ON course_research (status, lease_until, created_at)
  WHERE status IN ('queued', 'researching');
CREATE INDEX IF NOT EXISTS course_research_source_idx ON course_research (source_id);

-- Admission is serialized per user and counts both creations and explicit retries.
CREATE TABLE IF NOT EXISTS course_research_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS course_research_attempts_owner_time_idx
  ON course_research_attempts (user_id, created_at);

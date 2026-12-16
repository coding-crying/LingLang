-- SPDX-FileCopyrightText: 2025 LiveKit, Inc.
-- SPDX-License-Identifier: Apache-2.0
-- Learner record, part 1: the planner's after-call review and what it derives.
-- Additive. No existing table, scoring column or schedule is changed.
CREATE TABLE IF NOT EXISTS call_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id text NOT NULL,
  language text NOT NULL,
  status text NOT NULL CHECK (status IN ('ok','partial','empty','error')),
  contract_version text NOT NULL,
  model text,
  digest jsonb NOT NULL,
  turn_count integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, session_id, contract_version)
);
CREATE INDEX IF NOT EXISTS call_reviews_user_time ON call_reviews(user_id, language, created_at DESC);
CREATE TABLE IF NOT EXISTS call_review_turns (
  review_id uuid NOT NULL REFERENCES call_reviews(id) ON DELETE CASCADE,
  turn_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('tutor','learner')),
  heard text CHECK (heard IN ('agreed','reheard','reconciled','single','unusable')),
  text text NOT NULL,
  sources jsonb,
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (review_id, turn_id)
);
CREATE TABLE IF NOT EXISTS call_review_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES call_reviews(id) ON DELETE CASCADE,
  turn_id text NOT NULL,
  lemma text NOT NULL,
  form text NOT NULL,
  language text NOT NULL,
  kind text NOT NULL,
  assistance text NOT NULL,
  outcome text NOT NULL,
  error_domain text NOT NULL,
  pattern text,
  ambiguity text,
  evidence jsonb NOT NULL,
  heard text NOT NULL,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS call_review_observations_review ON call_review_observations(review_id);
-- Derived, rebuilt from observations by lib/review/project.ts; never edited by hand.
CREATE TABLE IF NOT EXISTS word_knowledge (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  language text NOT NULL,
  lemma text NOT NULL,
  stage text NOT NULL CHECK (stage IN ('met','assisted','unaided','automatic')),
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, language, lemma)
);
CREATE TABLE IF NOT EXISTS pattern_knowledge (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  language text NOT NULL,
  pattern text NOT NULL,
  attempts integer NOT NULL,
  successes integer NOT NULL,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, language, pattern)
);

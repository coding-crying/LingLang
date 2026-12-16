-- Explainable level-estimator state. Additive only; no learner evidence is deleted.
ALTER TABLE user_language_levels
  ADD COLUMN IF NOT EXISTS estimator_version text NOT NULL DEFAULT 'legacy-srs-v1',
  ADD COLUMN IF NOT EXISTS estimator_basis text NOT NULL DEFAULT 'legacy_record',
  ADD COLUMN IF NOT EXISTS independent_evidence_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS independent_session_count integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS user_language_levels_estimator_idx
  ON user_language_levels (user_id, language_code, estimator_version);

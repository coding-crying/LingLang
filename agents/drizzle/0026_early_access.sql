-- Account-level opt-in only. No learner history or scheduling changes.
CREATE TABLE IF NOT EXISTS user_feature_preferences (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  beta_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

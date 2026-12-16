-- 2026-11-29: household roles replace the hardcoded 'will' admin checks.
-- Hosted: apply BEFORE deploying code that reads users.role (drizzle selects
-- every schema column). Behaviour-neutral: Will stays the only owner.
ALTER TABLE users ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member';
DO $$ BEGIN
  ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('owner','member'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
UPDATE users SET role = 'owner' WHERE id = 'will';

CREATE TABLE IF NOT EXISTS household_invites (
  token_hash text PRIMARY KEY,
  created_by text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  expires_at timestamptz NOT NULL,
  used_by text REFERENCES users(id) ON DELETE SET NULL,
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS household_invites_creator ON household_invites(created_by);

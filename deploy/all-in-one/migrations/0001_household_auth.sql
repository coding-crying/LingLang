-- LingLang Home 0001: household roles + invite links (SPEC §5).
-- Mirrors agents/drizzle/0032_users_role.sql (hosted, hand-applied).
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member';
DO $$ BEGIN
  ALTER TABLE public.users ADD CONSTRAINT users_role_check CHECK (role IN ('owner','member'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- One-time invite links. Only a SHA-256 digest of the token is stored.
CREATE TABLE IF NOT EXISTS public.household_invites (
  token_hash text PRIMARY KEY,
  created_by text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  expires_at timestamptz NOT NULL,
  used_by text REFERENCES public.users(id) ON DELETE SET NULL,
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS household_invites_creator ON public.household_invites(created_by);

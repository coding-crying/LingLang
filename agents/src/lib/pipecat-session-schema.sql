-- Pipecat session authorization; apply to isolated/new installs first.
-- Worker credentials are stored as SHA-256 digests, never plaintext.
CREATE TABLE IF NOT EXISTS pipecat_sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  language text NOT NULL,
  transport text NOT NULL CHECK (transport IN ('smallwebrtc', 'livekit')),
  expires_at bigint NOT NULL,
  worker_hash text,
  closed_at timestamptz
);
CREATE INDEX IF NOT EXISTS pipecat_sessions_owner ON pipecat_sessions(user_id);
CREATE INDEX IF NOT EXISTS pipecat_sessions_expiry ON pipecat_sessions(expires_at);

CREATE TABLE IF NOT EXISTS pipecat_events (
  session_id text NOT NULL REFERENCES pipecat_sessions(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  language text NOT NULL,
  payload jsonb NOT NULL,
  payload_hash text NOT NULL,
  processing_status text NOT NULL DEFAULT 'pending',
  accepted_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY(session_id,event_id)
);
CREATE INDEX IF NOT EXISTS pipecat_events_pending ON pipecat_events(accepted_at) WHERE processing_status='pending';

-- Drain state (lib/pipecat-event-drain.ts). Idempotent; keep in sync with DRAIN_SCHEMA_SQL.
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS last_error text;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS claimed_by text;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS processed_at timestamptz;
ALTER TABLE pipecat_events ADD COLUMN IF NOT EXISTS srs_updates integer;
CREATE INDEX IF NOT EXISTS pipecat_events_inflight ON pipecat_events(claimed_at)
  WHERE processing_status IN ('claimed','processing');

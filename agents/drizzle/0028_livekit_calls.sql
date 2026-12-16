-- Explicit LiveKit call lifetimes; no learner progress/scoring columns changed.
CREATE TABLE IF NOT EXISTS livekit_calls (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  call_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('cloud','local')),
  ended boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  PRIMARY KEY (user_id, call_id),
  CHECK (ended = (ended_at IS NOT NULL))
);

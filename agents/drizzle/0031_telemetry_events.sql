-- Self-hosted, content-free product telemetry. Additive; nothing reads this table unless
-- LINGLANG_TELEMETRY=on. Numbered 0031 to leave 0029 (call review) and 0030 (retention notice) free.
-- Rollback: DROP TABLE telemetry_events;
CREATE TABLE IF NOT EXISTS telemetry_events (
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  name text NOT NULL,
  -- Keyed hash of the user id (default), or NULL when LINGLANG_TELEMETRY_ID=none.
  uid text,
  build text,
  props jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS telemetry_events_name_ts ON telemetry_events (name, ts);
CREATE INDEX IF NOT EXISTS telemetry_events_uid_ts ON telemetry_events (uid, ts) WHERE uid IS NOT NULL;

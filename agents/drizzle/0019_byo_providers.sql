-- BYO speech-stack providers: per-user provider config + encrypted key vault.
-- Migration: 2026-09-02
-- See lib/provider-config.ts for the shape of speech_providers and how the
-- agent resolves it at session start. Keys live in provider_api_keys,
-- referenced by name — the JSONB column never holds a secret.

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "speech_providers" jsonb;

CREATE TABLE IF NOT EXISTS "provider_api_keys" (
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "key_name" text NOT NULL,
  "key_encrypted" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "provider_api_keys_pk" PRIMARY KEY ("user_id", "key_name")
);

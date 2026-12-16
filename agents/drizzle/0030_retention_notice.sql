-- SPDX-License-Identifier: Apache-2.0
-- Data-retention notice: acknowledgment at signup, one-time banner dismissal
-- for existing users. Additive and nullable; safe to run twice. (0029 is
-- taken by call_review on feat/frontier-driver-20261121.)
BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS retention_notice_version text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS retention_notice_acknowledged_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS retention_banner_dismissed_version text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS retention_banner_dismissed_at timestamptz;
COMMIT;

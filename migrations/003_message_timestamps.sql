BEGIN;
ALTER TABLE usage_events
ADD COLUMN IF NOT EXISTS message_created_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS message_completed_at TIMESTAMPTZ;
-- Backfill completion timestamp from the existing occurred_at field.
UPDATE usage_events
SET message_completed_at = occurred_at
WHERE message_completed_at IS NULL
    AND occurred_at IS NOT NULL;
-- Preserve occurred_at for backward compatibility.
-- New collector code will populate both timestamp columns.
CREATE INDEX IF NOT EXISTS idx_usage_events_message_created_at ON usage_events(message_created_at);
CREATE INDEX IF NOT EXISTS idx_usage_events_message_completed_at ON usage_events(message_completed_at);
INSERT INTO schema_migrations (version)
VALUES ('003_message_timestamps') ON CONFLICT (version) DO NOTHING;
COMMIT;
-- 006_context_archive_checkpoint.sql
ALTER TABLE context_archive_sync_state
ADD COLUMN IF NOT EXISTS last_session_updated_at TIMESTAMPTZ;
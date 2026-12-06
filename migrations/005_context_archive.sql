-- 005_context_archive.sql
-- Persistent, sanitized archive of OpenCode conversation messages.
CREATE TABLE IF NOT EXISTS context_messages (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    project_id TEXT,
    message_type TEXT NOT NULL CHECK (message_type IN ('user', 'assistant')),
    agent TEXT,
    provider_id TEXT,
    model_id TEXT,
    message_created_at TIMESTAMPTZ,
    message_completed_at TIMESTAMPTZ,
    -- Sanitized content only. Reasoning blocks must never be stored here.
    content JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- Flattened sanitized text for full-text search.
    content_text TEXT NOT NULL DEFAULT '',
    -- Safe metadata only; never store the original full API message.
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    content_hash TEXT,
    is_redacted BOOLEAN NOT NULL DEFAULT FALSE,
    archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT context_messages_session_message_unique UNIQUE (session_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_context_messages_session_created ON context_messages (session_id, message_created_at DESC);
CREATE INDEX IF NOT EXISTS idx_context_messages_project_created ON context_messages (project_id, message_created_at DESC);
CREATE INDEX IF NOT EXISTS idx_context_messages_type_created ON context_messages (message_type, message_created_at DESC);
CREATE INDEX IF NOT EXISTS idx_context_messages_content_search ON context_messages USING GIN (to_tsvector('simple', content_text));
-- Archive progress is independent of analytics usage checkpoints.
CREATE TABLE IF NOT EXISTS context_archive_sync_state (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    last_scanned_message_created_at TIMESTAMPTZ,
    -- NULL means the initial full-history archive has not completed.
    full_backfill_completed_at TIMESTAMPTZ,
    last_successful_sync_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_context_archive_sync_state_backfill ON context_archive_sync_state (full_backfill_completed_at);
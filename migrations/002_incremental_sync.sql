BEGIN;

CREATE TABLE IF NOT EXISTS collector_state (
    state_key TEXT PRIMARY KEY,
    state_value JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS session_sync_state (
    session_id TEXT PRIMARY KEY
        REFERENCES sessions(id) ON DELETE CASCADE,

    last_scanned_message_created_at TIMESTAMPTZ,
    last_session_updated_at TIMESTAMPTZ,
    last_successful_sync_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_session_sync_last_success
    ON session_sync_state(last_successful_sync_at);

INSERT INTO collector_state (state_key, state_value)
VALUES (
    'session_sync',
    '{"initialized": false}'::jsonb
)
ON CONFLICT (state_key) DO NOTHING;

INSERT INTO schema_migrations (version)
VALUES ('002_incremental_sync')
ON CONFLICT (version) DO NOTHING;

COMMIT;
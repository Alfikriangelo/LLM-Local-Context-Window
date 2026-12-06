BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(100) PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    directory TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id),
    title TEXT,
    provider_id TEXT,
    model_id TEXT,
    agent TEXT,
    directory TEXT,
    session_created_at TIMESTAMPTZ,
    session_updated_at TIMESTAMPTZ,
    session_cost NUMERIC(20, 10),
    session_tokens JSONB,
    raw_session JSONB NOT NULL DEFAULT '{}'::jsonb,
    collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS usage_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    session_id TEXT NOT NULL REFERENCES sessions(id),
    message_id TEXT NOT NULL,

    project_id TEXT,
    provider_id TEXT,
    model_id TEXT,

    occurred_at TIMESTAMPTZ,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    input_tokens BIGINT,
    output_tokens BIGINT,
    reasoning_tokens BIGINT,
    cache_read_tokens BIGINT,
    cache_write_tokens BIGINT,

    cost NUMERIC(20, 10),

    usage_source TEXT NOT NULL DEFAULT 'assistant_message',
    usage_payload JSONB NOT NULL,

    CONSTRAINT uq_usage_session_message
        UNIQUE (session_id, message_id),

    CONSTRAINT chk_usage_tokens_nonnegative CHECK (
        (input_tokens IS NULL OR input_tokens >= 0) AND
        (output_tokens IS NULL OR output_tokens >= 0) AND
        (reasoning_tokens IS NULL OR reasoning_tokens >= 0) AND
        (cache_read_tokens IS NULL OR cache_read_tokens >= 0) AND
        (cache_write_tokens IS NULL OR cache_write_tokens >= 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_sessions_project
    ON sessions(project_id);

CREATE INDEX IF NOT EXISTS idx_sessions_updated
    ON sessions(session_updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_usage_session
    ON usage_events(session_id);

CREATE INDEX IF NOT EXISTS idx_usage_project
    ON usage_events(project_id);

CREATE INDEX IF NOT EXISTS idx_usage_occurred
    ON usage_events(occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_usage_model
    ON usage_events(provider_id, model_id);

INSERT INTO schema_migrations (version)
VALUES ('001_initial_analytics_schema')
ON CONFLICT (version) DO NOTHING;

COMMIT;

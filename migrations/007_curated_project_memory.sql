-- 007_curated_project_memory.sql
-- Curated, reusable coding knowledge per project.
CREATE TABLE IF NOT EXISTS project_memories (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK (
        category IN (
            'architecture',
            'technology',
            'convention',
            'decision',
            'implementation',
            'issue',
            'workflow',
            'general'
        )
    ),
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    confidence NUMERIC(4, 3) NOT NULL DEFAULT 0.800 CHECK (
        confidence BETWEEN 0 AND 1
    ),
    importance SMALLINT NOT NULL DEFAULT 3 CHECK (
        importance BETWEEN 1 AND 5
    ),
    status TEXT NOT NULL DEFAULT 'active' CHECK (
        status IN ('active', 'superseded', 'archived')
    ),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    content_hash TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    valid_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    valid_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        valid_until IS NULL
        OR valid_until >= valid_from
    )
);
-- Avoid duplicate active memories with the same content.
CREATE UNIQUE INDEX IF NOT EXISTS idx_project_memories_active_hash ON project_memories (project_id, content_hash)
WHERE status = 'active';
-- Retrieve active memories by project and category.
CREATE INDEX IF NOT EXISTS idx_project_memories_project_category ON project_memories (project_id, category, importance DESC)
WHERE status = 'active';
-- Retrieve recently updated memories.
CREATE INDEX IF NOT EXISTS idx_project_memories_updated ON project_memories (project_id, updated_at DESC)
WHERE status = 'active';
-- Full-text search over memory title and content.
CREATE INDEX IF NOT EXISTS idx_project_memories_search ON project_memories USING GIN (
    to_tsvector('simple', title || ' ' || content)
);
-- Track which archived messages support each memory.
CREATE TABLE IF NOT EXISTS project_memory_sources (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    memory_id BIGINT NOT NULL REFERENCES project_memories(id) ON DELETE CASCADE,
    context_message_id BIGINT NOT NULL REFERENCES context_messages(id) ON DELETE CASCADE,
    source_role TEXT NOT NULL DEFAULT 'supporting' CHECK (
        source_role IN (
            'supporting',
            'contradicting',
            'origin'
        )
    ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (memory_id, context_message_id)
);
CREATE INDEX IF NOT EXISTS idx_project_memory_sources_memory ON project_memory_sources (memory_id);
CREATE INDEX IF NOT EXISTS idx_project_memory_sources_context ON project_memory_sources (context_message_id);
-- Track extraction progress independently for each project.
CREATE TABLE IF NOT EXISTS project_memory_extraction_state (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    last_processed_message_id BIGINT,
    last_extracted_at TIMESTAMPTZ,
    last_successful_at TIMESTAMPTZ,
    extraction_status TEXT NOT NULL DEFAULT 'pending' CHECK (
        extraction_status IN (
            'pending',
            'processing',
            'completed',
            'failed'
        )
    ),
    last_error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE project_memories IS 'Curated and reusable coding knowledge for each project.';
COMMENT ON TABLE project_memory_sources IS 'Links curated memories to their supporting archived messages.';
COMMENT ON TABLE project_memory_extraction_state IS 'Tracks asynchronous memory extraction progress per project.';
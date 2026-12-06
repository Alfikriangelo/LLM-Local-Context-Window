
BEGIN;

-- 1. Daily token usage, grouped by provider and model.
CREATE OR REPLACE VIEW v_daily_usage AS
SELECT
    (ue.occurred_at AT TIME ZONE 'Asia/Jakarta')::date AS usage_date,
    ue.provider_id,
    ue.model_id,
    COUNT(*) AS request_count,
    SUM(COALESCE(ue.input_tokens, 0)) AS input_tokens,
    SUM(COALESCE(ue.output_tokens, 0)) AS output_tokens,
    SUM(COALESCE(ue.reasoning_tokens, 0)) AS reasoning_tokens,
    SUM(COALESCE(ue.cache_read_tokens, 0)) AS cache_read_tokens,
    SUM(COALESCE(ue.cache_write_tokens, 0)) AS cache_write_tokens,
    SUM(ue.cost) AS total_cost
FROM usage_events ue
WHERE ue.occurred_at IS NOT NULL
GROUP BY
    (ue.occurred_at AT TIME ZONE 'Asia/Jakarta')::date,
    ue.provider_id,
    ue.model_id;


-- 2. Overall usage grouped by provider and model.
CREATE OR REPLACE VIEW v_model_usage AS
SELECT
    ue.provider_id,
    ue.model_id,
    COUNT(*) AS request_count,
    SUM(COALESCE(ue.input_tokens, 0)) AS input_tokens,
    SUM(COALESCE(ue.output_tokens, 0)) AS output_tokens,
    SUM(COALESCE(ue.reasoning_tokens, 0)) AS reasoning_tokens,
    SUM(COALESCE(ue.cache_read_tokens, 0)) AS cache_read_tokens,
    SUM(COALESCE(ue.cache_write_tokens, 0)) AS cache_write_tokens,
    SUM(ue.cost) AS total_cost,
    MIN(ue.occurred_at) AS first_request_at,
    MAX(ue.occurred_at) AS last_request_at
FROM usage_events ue
GROUP BY ue.provider_id, ue.model_id;


-- 3. Usage grouped by project.
CREATE OR REPLACE VIEW v_project_usage AS
SELECT
    p.id AS project_id,
    p.directory,
    COUNT(ue.id) AS request_count,
    SUM(COALESCE(ue.input_tokens, 0)) AS input_tokens,
    SUM(COALESCE(ue.output_tokens, 0)) AS output_tokens,
    SUM(COALESCE(ue.reasoning_tokens, 0)) AS reasoning_tokens,
    SUM(COALESCE(ue.cache_read_tokens, 0)) AS cache_read_tokens,
    SUM(COALESCE(ue.cache_write_tokens, 0)) AS cache_write_tokens,
    SUM(ue.cost) AS total_cost,
    MIN(ue.occurred_at) AS first_request_at,
    MAX(ue.occurred_at) AS last_request_at
FROM projects p
LEFT JOIN usage_events ue
    ON ue.project_id = p.id
GROUP BY p.id, p.directory;


-- 4. Usage grouped by session.
CREATE OR REPLACE VIEW v_session_usage AS
SELECT
    s.id AS session_id,
    s.project_id,
    p.directory AS project_directory,
    s.title,
    s.provider_id,
    s.model_id,
    s.agent,
    s.session_created_at,
    s.session_updated_at,
    COUNT(ue.id) AS request_count,
    SUM(COALESCE(ue.input_tokens, 0)) AS input_tokens,
    SUM(COALESCE(ue.output_tokens, 0)) AS output_tokens,
    SUM(COALESCE(ue.reasoning_tokens, 0)) AS reasoning_tokens,
    SUM(COALESCE(ue.cache_read_tokens, 0)) AS cache_read_tokens,
    SUM(COALESCE(ue.cache_write_tokens, 0)) AS cache_write_tokens,
    SUM(ue.cost) AS total_cost
FROM sessions s
LEFT JOIN projects p
    ON p.id = s.project_id
LEFT JOIN usage_events ue
    ON ue.session_id = s.id
GROUP BY
    s.id,
    s.project_id,
    p.directory,
    s.title,
    s.provider_id,
    s.model_id,
    s.agent,
    s.session_created_at,
    s.session_updated_at;


-- 5. Individual request duration.
CREATE OR REPLACE VIEW v_request_duration AS
SELECT
    ue.id AS usage_event_id,
    ue.session_id,
    ue.message_id,
    ue.project_id,
    ue.provider_id,
    ue.model_id,
    ue.message_created_at,
    ue.message_completed_at,
    EXTRACT(
        EPOCH FROM (
            ue.message_completed_at - ue.message_created_at
        )
    ) * 1000 AS duration_ms
FROM usage_events ue
WHERE ue.message_created_at IS NOT NULL
  AND ue.message_completed_at IS NOT NULL
  AND ue.message_completed_at >= ue.message_created_at;


-- 6. Daily request duration statistics.
CREATE OR REPLACE VIEW v_daily_request_duration AS
SELECT
    (message_completed_at AT TIME ZONE 'Asia/Jakarta')::date
        AS usage_date,
    provider_id,
    model_id,
    COUNT(*) AS request_count,
    ROUND(AVG(duration_ms)::numeric, 2) AS avg_duration_ms,
    ROUND(MIN(duration_ms)::numeric, 2) AS min_duration_ms,
    ROUND(MAX(duration_ms)::numeric, 2) AS max_duration_ms,
    ROUND(
        (PERCENTILE_CONT(0.50) WITHIN GROUP (
            ORDER BY duration_ms
        ))::numeric,
        2
    ) AS p50_duration_ms,
    ROUND(
        (PERCENTILE_CONT(0.95) WITHIN GROUP (
            ORDER BY duration_ms
        ))::numeric,
        2
    ) AS p95_duration_ms
FROM v_request_duration
GROUP BY
    (message_completed_at AT TIME ZONE 'Asia/Jakarta')::date,
    provider_id,
    model_id;


INSERT INTO schema_migrations(version)
VALUES ('004_analytics_views')
ON CONFLICT DO NOTHING;

COMMIT;

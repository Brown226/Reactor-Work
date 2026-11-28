-- 平台运营只做聚合，不新增事实表；这里补齐窗口扫描与会话平台归属所需索引。
CREATE INDEX IF NOT EXISTS model_calls_started_at_idx
    ON model_calls (started_at DESC);

CREATE INDEX IF NOT EXISTS sessions_client_started_idx
    ON sessions (client_type, started_at DESC)
    WHERE deleted_at IS NULL AND purged_at IS NULL;

CREATE INDEX IF NOT EXISTS sessions_last_live_report_idx
    ON sessions (last_live_report_at DESC)
    WHERE last_live_report_at IS NOT NULL
      AND deleted_at IS NULL
      AND purged_at IS NULL;

CREATE INDEX IF NOT EXISTS oauth_grants_client_created_idx
    ON oauth_grants (client_id, created_at DESC);

CREATE INDEX IF NOT EXISTS browser_sessions_created_idx
    ON browser_sessions (created_at DESC);

CREATE INDEX IF NOT EXISTS billing_transactions_model_settled_idx
    ON billing_transactions (COALESCE(completed_at, started_at) DESC)
    WHERE category = 'model' AND status = 'settled';

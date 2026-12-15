-- 会话级数据源绑定：同一用户同一会话的追问沿用已绑定数据源；显式传 dataSourceId/datasetId 可切换。
CREATE TABLE IF NOT EXISTS analytics_session_binding (
    user_id uuid NOT NULL,
    session_id text NOT NULL,
    data_source_id uuid NOT NULL REFERENCES analytics_data_source(id) ON DELETE CASCADE,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, session_id)
);

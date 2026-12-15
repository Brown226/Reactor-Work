BEGIN;

-- 智能问数：数据源只接 PostgreSQL，密码用 internal/secret 信封加密后落库。
CREATE TABLE analytics_data_source (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    kind text NOT NULL DEFAULT 'postgres',
    host text NOT NULL,
    port integer NOT NULL DEFAULT 5432,
    database_name text NOT NULL,
    username text NOT NULL,
    password_secret text NOT NULL DEFAULT '',
    ssl_mode text NOT NULL DEFAULT 'disable',
    status text NOT NULL DEFAULT 'active',
    last_checked_at timestamptz,
    last_error text NOT NULL DEFAULT '',
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT analytics_data_source_kind_check CHECK (kind IN ('postgres')),
    CONSTRAINT analytics_data_source_status_check CHECK (status IN ('active', 'disabled')),
    CONSTRAINT analytics_data_source_port_check CHECK (port > 0 AND port < 65536)
);

CREATE UNIQUE INDEX analytics_data_source_name_key ON analytics_data_source (lower(name));

-- 每次执行（目前是受控试跑）留一条，带 plan 与 SQL，保证每个数可追溯。
CREATE TABLE analytics_query (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    data_source_id uuid NOT NULL REFERENCES analytics_data_source(id) ON DELETE CASCADE,
    user_id uuid,
    question text NOT NULL DEFAULT '',
    plan jsonb,
    sql text NOT NULL,
    status text NOT NULL DEFAULT 'ok',
    error text NOT NULL DEFAULT '',
    row_count integer NOT NULL DEFAULT 0,
    elapsed_ms integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT analytics_query_status_check CHECK (status IN ('ok', 'failed'))
);

CREATE INDEX analytics_query_created_idx ON analytics_query (created_at DESC);
CREATE INDEX analytics_query_data_source_idx ON analytics_query (data_source_id, created_at DESC);

-- 卡片快照：列定义与前 N 行；超出部分标记 truncated，明细走导出。
CREATE TABLE analytics_query_result (
    query_id uuid PRIMARY KEY REFERENCES analytics_query(id) ON DELETE CASCADE,
    columns jsonb NOT NULL,
    rows jsonb NOT NULL,
    truncated boolean NOT NULL DEFAULT false
);

COMMIT;
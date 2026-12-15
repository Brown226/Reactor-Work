BEGIN;

-- 语义模型：数据集对应一张物理表，字段定角色，指标定口径。
CREATE TABLE analytics_dataset (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    data_source_id uuid NOT NULL REFERENCES analytics_data_source(id) ON DELETE CASCADE,
    schema_name text NOT NULL DEFAULT 'public',
    table_name text NOT NULL,
    label text NOT NULL DEFAULT '',
    description text NOT NULL DEFAULT '',
    time_field text NOT NULL DEFAULT '',
    grain text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'draft',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT analytics_dataset_status_check CHECK (status IN ('draft', 'published')),
    UNIQUE (data_source_id, schema_name, table_name)
);

CREATE TABLE analytics_field (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dataset_id uuid NOT NULL REFERENCES analytics_dataset(id) ON DELETE CASCADE,
    column_name text NOT NULL,
    label text NOT NULL DEFAULT '',
    role text NOT NULL DEFAULT 'dimension',
    data_type text NOT NULL DEFAULT '',
    unit text NOT NULL DEFAULT '',
    description text NOT NULL DEFAULT '',
    ordinal integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT analytics_field_role_check CHECK (role IN ('dimension', 'identifier', 'fact', 'time', 'filter')),
    UNIQUE (dataset_id, column_name)
);

CREATE TABLE analytics_metric (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dataset_id uuid NOT NULL REFERENCES analytics_dataset(id) ON DELETE CASCADE,
    name text NOT NULL,
    label text NOT NULL DEFAULT '',
    expression text NOT NULL,
    aggregation text NOT NULL DEFAULT 'sum',
    filters jsonb NOT NULL DEFAULT '[]'::jsonb,
    unit text NOT NULL DEFAULT '',
    description text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'active',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT analytics_metric_aggregation_check CHECK (aggregation IN ('sum', 'avg', 'min', 'max', 'count', 'count_distinct')),
    CONSTRAINT analytics_metric_status_check CHECK (status IN ('active', 'disabled')),
    UNIQUE (dataset_id, name)
);

CREATE INDEX analytics_dataset_source_idx ON analytics_dataset (data_source_id);
CREATE INDEX analytics_field_dataset_idx ON analytics_field (dataset_id);
CREATE INDEX analytics_metric_dataset_idx ON analytics_metric (dataset_id);

COMMIT;
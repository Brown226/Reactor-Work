BEGIN;

-- 行级规则：命中主体后，编译期把条件注入 WHERE，多个规则取 AND。
CREATE TABLE analytics_row_rule (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dataset_id uuid NOT NULL REFERENCES analytics_dataset(id) ON DELETE CASCADE,
    field_id uuid NOT NULL REFERENCES analytics_field(id) ON DELETE CASCADE,
    subject_type text NOT NULL,
    subject_id text NOT NULL,
    operator text NOT NULL DEFAULT '=',
    values jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT analytics_row_rule_subject_check CHECK (subject_type IN ('user', 'role')),
    CONSTRAINT analytics_row_rule_operator_check CHECK (operator IN ('=', '!=', 'in', 'not in', 'like', 'is null', 'is not null')),
    UNIQUE (dataset_id, subject_type, subject_id, field_id)
);

CREATE INDEX analytics_row_rule_dataset_idx ON analytics_row_rule (dataset_id);

-- 列级规则：hidden 直接从结果里移除，null 把该列置空。
CREATE TABLE analytics_column_rule (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    field_id uuid NOT NULL REFERENCES analytics_field(id) ON DELETE CASCADE,
    subject_type text NOT NULL,
    subject_id text NOT NULL,
    mask text NOT NULL DEFAULT 'hidden',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT analytics_column_rule_subject_check CHECK (subject_type IN ('user', 'role')),
    CONSTRAINT analytics_column_rule_mask_check CHECK (mask IN ('hidden', 'null')),
    UNIQUE (field_id, subject_type, subject_id)
);

-- 可信问题：plan 与期望结果快照，用来做回归。
CREATE TABLE analytics_trusted_query (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dataset_id uuid NOT NULL REFERENCES analytics_dataset(id) ON DELETE CASCADE,
    question text NOT NULL DEFAULT '',
    plan jsonb NOT NULL,
    expected_columns jsonb NOT NULL DEFAULT '[]'::jsonb,
    expected_rows jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL DEFAULT 'active',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT analytics_trusted_query_status_check CHECK (status IN ('active', 'disabled'))
);

CREATE INDEX analytics_trusted_query_dataset_idx ON analytics_trusted_query (dataset_id);

COMMIT;
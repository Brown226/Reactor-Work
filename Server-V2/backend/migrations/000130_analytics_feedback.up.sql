BEGIN;

-- 查询记录补数据集归属：反馈、诊断、对比都按数据集聚合。
ALTER TABLE analytics_query
    ADD COLUMN IF NOT EXISTS dataset_id uuid REFERENCES analytics_dataset(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS analytics_query_dataset_idx
    ON analytics_query (dataset_id, created_at DESC);

-- 答错闭环的起点：用户对某次查询结果留下“应该是什么”，后续诊断与回归都从这里取。
CREATE TABLE analytics_feedback (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    query_id uuid NOT NULL REFERENCES analytics_query(id) ON DELETE CASCADE,
    dataset_id uuid REFERENCES analytics_dataset(id) ON DELETE CASCADE,
    question text NOT NULL DEFAULT '',
    expected text NOT NULL DEFAULT '',
    note text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'open',
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT analytics_feedback_status_check CHECK (status IN ('open', 'fixed', 'dismissed'))
);

CREATE INDEX analytics_feedback_dataset_idx
    ON analytics_feedback (dataset_id, status, created_at DESC);
CREATE INDEX analytics_feedback_query_idx
    ON analytics_feedback (query_id);

COMMIT;
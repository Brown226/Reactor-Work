-- 数据集审批：draft → pending → published；发布时固化一份语义模型快照。
ALTER TABLE analytics_dataset
    ADD COLUMN submitted_at timestamptz,
    ADD COLUMN submitted_by uuid,
    ADD COLUMN published_at timestamptz,
    ADD COLUMN published_by uuid,
    ADD COLUMN review_note text NOT NULL DEFAULT '';

ALTER TABLE analytics_dataset DROP CONSTRAINT analytics_dataset_status_check;
ALTER TABLE analytics_dataset ADD CONSTRAINT analytics_dataset_status_check
    CHECK (status IN ('draft', 'pending', 'published'));

CREATE TABLE analytics_dataset_version (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dataset_id uuid NOT NULL REFERENCES analytics_dataset (id) ON DELETE CASCADE,
    version integer NOT NULL CHECK (version > 0),
    snapshot jsonb NOT NULL,
    published_by uuid,
    published_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (dataset_id, version)
);

CREATE INDEX analytics_dataset_version_dataset_idx
    ON analytics_dataset_version (dataset_id, version DESC);
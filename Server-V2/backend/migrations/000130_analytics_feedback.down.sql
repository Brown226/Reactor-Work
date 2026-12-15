BEGIN;

DROP TABLE IF EXISTS analytics_feedback;

DROP INDEX IF EXISTS analytics_query_dataset_idx;
ALTER TABLE analytics_query DROP COLUMN IF EXISTS dataset_id;

COMMIT;
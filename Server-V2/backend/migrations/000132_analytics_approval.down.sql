DROP TABLE IF EXISTS analytics_dataset_version;

UPDATE analytics_dataset SET status = 'draft' WHERE status = 'pending';

ALTER TABLE analytics_dataset DROP CONSTRAINT analytics_dataset_status_check;
ALTER TABLE analytics_dataset ADD CONSTRAINT analytics_dataset_status_check
    CHECK (status IN ('draft', 'published'));

ALTER TABLE analytics_dataset
    DROP COLUMN IF EXISTS submitted_at,
    DROP COLUMN IF EXISTS submitted_by,
    DROP COLUMN IF EXISTS published_at,
    DROP COLUMN IF EXISTS published_by,
    DROP COLUMN IF EXISTS review_note;
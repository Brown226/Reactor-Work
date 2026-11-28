DROP INDEX IF EXISTS models_fallback_model_id_idx;

ALTER TABLE models DROP CONSTRAINT IF EXISTS models_fallback_model_not_self;

ALTER TABLE models DROP COLUMN IF EXISTS fallback_model_id;

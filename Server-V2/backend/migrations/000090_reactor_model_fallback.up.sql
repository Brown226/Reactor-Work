ALTER TABLE models
    ADD COLUMN fallback_model_id uuid REFERENCES models (id) ON DELETE SET NULL;

ALTER TABLE models
    ADD CONSTRAINT models_fallback_model_not_self
    CHECK (fallback_model_id IS NULL OR fallback_model_id <> id);

CREATE INDEX models_fallback_model_id_idx
    ON models (fallback_model_id)
    WHERE fallback_model_id IS NOT NULL;

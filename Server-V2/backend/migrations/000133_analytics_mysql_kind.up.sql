ALTER TABLE analytics_data_source
    DROP CONSTRAINT analytics_data_source_kind_check,
    ADD CONSTRAINT analytics_data_source_kind_check CHECK (kind IN ('postgres', 'mysql'));
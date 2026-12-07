ALTER TABLE model_calls DROP CONSTRAINT IF EXISTS model_calls_client_type_check;

ALTER TABLE model_calls DROP COLUMN IF EXISTS client_type;

DO $$
BEGIN
    IF to_regclass('model_calls_partitioned') IS NOT NULL THEN
        ALTER TABLE model_calls_partitioned DROP CONSTRAINT IF EXISTS model_calls_partitioned_client_type_check;
        ALTER TABLE model_calls_partitioned DROP COLUMN IF EXISTS client_type;
    END IF;
END;
$$;

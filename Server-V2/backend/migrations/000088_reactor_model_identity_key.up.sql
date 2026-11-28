-- 系统模型按 model_id + protocol + base_url 幂等；先显式拒绝重复数据，避免迁移静默丢行。
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM models
        WHERE ownership_type = 'system'
            AND deleted_at IS NULL
        GROUP BY model_id, protocol, base_url
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'models 存在重复的 system (model_id, protocol, base_url)，请先人工合并后再执行 000088';
    END IF;
END
$$;

CREATE UNIQUE INDEX models_system_identity_key
    ON models (model_id, protocol, base_url)
    WHERE ownership_type = 'system'
        AND deleted_at IS NULL;

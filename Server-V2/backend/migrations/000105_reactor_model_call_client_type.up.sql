-- Reactor：给模型调用记录来源客户端类型，平台运营看板据此准确拆分桌面端 / Web 端。
--
-- 此前只能靠 model_calls.session_id 关联 sessions.client_type 反推：请求没带会话头、
-- 或会话尚未上报客户端类型时，调用一律落到「未打标」。改为写入时由网关从可信请求头
-- （X-MAI-Client-Type）记录来源，统计优先用本列，历史行为 NULL 时回退到会话归属。
ALTER TABLE model_calls ADD COLUMN client_type text;

ALTER TABLE model_calls ADD CONSTRAINT model_calls_client_type_check
    CHECK (client_type IS NULL OR client_type IN ('desktop', 'web', 'extension', 'mobile', 'runtime', 'unknown'));

COMMENT ON COLUMN model_calls.client_type IS
    '调用来源客户端类型；NULL=未采集（历史数据，统计回退到会话归属）';

-- 分区切换前 model_calls 仍是旧表，新表 model_calls_partitioned 需同步加列，
-- 否则切换期的镜像与回填会丢掉该字段。
DO $$
BEGIN
    IF to_regclass('model_calls_partitioned') IS NOT NULL THEN
        ALTER TABLE model_calls_partitioned ADD COLUMN client_type text;
        ALTER TABLE model_calls_partitioned ADD CONSTRAINT model_calls_partitioned_client_type_check
            CHECK (client_type IS NULL OR client_type IN ('desktop', 'web', 'extension', 'mobile', 'runtime', 'unknown'));
    END IF;
END;
$$;

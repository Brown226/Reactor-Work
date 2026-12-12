-- Reactor：分区切换后 model_calls 丢失了 000103 加的 source 列。
--
-- 000032 用 LIKE 建 model_calls_partitioned 时源表还没有 source；之后 000103 的
-- ALTER 落在当时仍叫 model_calls 的旧表上（切换后成为 model_calls_legacy）。
-- 周分区切换把 model_calls_partitioned 改名成 model_calls 后，主表就没有 source 了。
-- billing_activity_mirror 用 jsonb_populate_record 整行镜像到 model_calls_legacy
-- （该表 source NOT NULL），新行缺少该字段被填成 NULL，镜像失败导致整条计费结算事务回滚：
-- model_calls、小时统计、积分扣减因此全部为空。
--
-- 补列后镜像会带上 source=gateway；直连回流（desktopaudit）显式写 source 的 INSERT 也恢复可用。

-- 幂等：已切换的环境直接补主表；尚未切换（全新库按序迁移）时源表还叫
-- model_calls_partitioned，必须一并补列，否则切换后仍会缺列。
ALTER TABLE model_calls ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'gateway';

DO $$
BEGIN
    IF to_regclass('public.model_calls_partitioned') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE model_calls_partitioned ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT ''gateway''';
    END IF;
END
$$;

ALTER TABLE model_calls DROP CONSTRAINT IF EXISTS model_calls_source_check;
ALTER TABLE model_calls ADD CONSTRAINT model_calls_source_check
    CHECK (source IN ('gateway', 'desktop_direct'));

DO $$
BEGIN
    IF to_regclass('public.model_calls_partitioned') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE model_calls_partitioned DROP CONSTRAINT IF EXISTS model_calls_source_check';
        EXECUTE 'ALTER TABLE model_calls_partitioned ADD CONSTRAINT model_calls_source_check CHECK (source IN (''gateway'', ''desktop_direct''))';
    END IF;
END
$$;

-- 幂等靠写入前查重：model_calls 是分区表，唯一索引必须包含分区列 started_at，
-- 无法只对 request_id 建唯一约束。
CREATE INDEX IF NOT EXISTS model_calls_direct_event_idx
    ON model_calls (request_id)
    WHERE source = 'desktop_direct' AND request_id IS NOT NULL;

DO $$
BEGIN
    IF to_regclass('public.model_calls_partitioned') IS NOT NULL THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS model_calls_direct_event_idx ON model_calls_partitioned (request_id) WHERE source = ''desktop_direct'' AND request_id IS NOT NULL';
    END IF;
END
$$;

COMMENT ON COLUMN model_calls.source IS
    'gateway=网关实测；desktop_direct=桌面端直连后经审计事件回流';

-- Reactor：区分用量记录来源。
--
-- 直连模式下请求不经过网关，model_calls 原本没有任何记录，导致用量报表、
-- 平台运营看板看不到这部分调用，也无法据此做额度统计。桌面端会把直连调用的
-- token 用量作为审计事件上报，服务端在审计入库时回流一条 model_calls 记录，
-- 用 source 标记来源，便于统计时区分“网关实测”与“客户端上报”。
ALTER TABLE model_calls ADD COLUMN source text NOT NULL DEFAULT 'gateway';

ALTER TABLE model_calls ADD CONSTRAINT model_calls_source_check
    CHECK (source IN ('gateway', 'desktop_direct'));

-- 幂等靠写入前查重（见 recordDirectUsage）：model_calls 是分区表，
-- 唯一索引必须包含分区列 started_at，无法只对 request_id 建唯一约束。
CREATE INDEX model_calls_direct_event_idx
    ON model_calls (request_id)
    WHERE source = 'desktop_direct' AND request_id IS NOT NULL;

COMMENT ON COLUMN model_calls.source IS
    'gateway=网关实测；desktop_direct=桌面端直连后经审计事件回流';

-- 审计事件也保存直连地址：既便于排查，也作为回流 model_calls 的判定依据。
ALTER TABLE desktop_audit_event ADD COLUMN direct_base_url text;

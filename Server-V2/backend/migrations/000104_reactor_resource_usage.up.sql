-- Reactor：资源使用事实（技能加载 / 专家拉起）。
--
-- 背景：管理台需要「哪个技能/专家用得多」的决策依据。原先只有安装量
-- （user_skill_state / user_expert_state），使用频率完全没有数据：
-- 客户端不调用 POST /skills/{id}/use，也不上报会话（sessions 表长期 0 行）。
--
-- 但客户端其实已经在采集：CLI 在 Skill 工具终态会带 skillName，企业专家
-- 物化成 subagent 时 subagent.lifecycle 带 agentId（server:server:<name>）。
-- 这些事实经行为审计通道上报，服务端在审计入库时回流成本表的一行。
--
-- 为什么不复用 session_skill_events：那张表依赖完整会话上报链路
-- （设备注册 + X-MAI-Machine-ID + turn 上报），代价远大于收益。
--
-- 与 model_calls.source 同构：用 source 区分「客户端上报」与「服务端实测」，
-- 统计时口径可分开。
CREATE TABLE resource_usage (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- 审计 event_id：天然幂等键，离线重传不会重复计数。
    event_id text NOT NULL UNIQUE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- skill / expert / connector
    kind text NOT NULL,
    -- 技能名 / 专家名 / 连接器名。用名字而不是资源 id：审计事件里只有名字，
    -- 且资源可能已下架删除，名字仍要能统计（见 stats 口径）。
    resource_name text NOT NULL,
    source text NOT NULL DEFAULT 'desktop_audit',
    -- 资源来源（skill_use 才有）：remote = 服务端下发，其余为本机/插件。
    resource_source text,
    used_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT resource_usage_kind_check
        CHECK (kind IN ('skill', 'expert', 'connector')),
    CONSTRAINT resource_usage_source_check
        CHECK (source IN ('desktop_audit', 'gateway')),
    CONSTRAINT resource_usage_name_check
        CHECK (btrim(resource_name) <> '')
);

-- 聚合主路径：按 kind + 名字分组统计使用人数与次数。
CREATE INDEX resource_usage_kind_name_idx
    ON resource_usage (kind, resource_name);

-- 按用户看「谁在用」与去重计数。
CREATE INDEX resource_usage_user_idx
    ON resource_usage (user_id, used_at DESC);

COMMENT ON TABLE resource_usage IS
    '资源使用事实：技能加载 / 专家拉起。客户端经审计通道上报，服务端入库时回流';
COMMENT ON COLUMN resource_usage.source IS
    'desktop_audit=客户端上报；gateway=服务端网关实测（连接器预留）';
COMMENT ON COLUMN resource_usage.resource_source IS
    '技能的来源（remote=服务端下发）；专家/连接器为空';

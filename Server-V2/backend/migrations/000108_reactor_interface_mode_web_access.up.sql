-- Reactor：Web 端登录受众策略。
-- 与界面模式、电脑控制共用单行存储，但受众相互独立：管理员可在同一页面单独配置
-- 「谁能登录 Web」。默认 off：未配置时 Web 端对所有企业账号开放（与升级前行为一致，
-- 避免一次升级把存量 Web 用户锁在门外）；显式配置后只放行受众内账号。
ALTER TABLE interface_mode_policy
    ADD COLUMN web_scope_kind text NOT NULL DEFAULT 'off'
        CHECK (web_scope_kind IN ('off', 'all', 'role', 'group', 'user')),
    ADD COLUMN web_scope_roles text[] NOT NULL DEFAULT '{}',
    ADD COLUMN web_scope_group_ids text[] NOT NULL DEFAULT '{}',
    ADD COLUMN web_scope_uids text[] NOT NULL DEFAULT '{}';

-- Reactor：电脑控制（Computer Use）受众策略。
-- 与界面模式共用单行策略，但受众相互独立：管理员可在同一页面分别配置编程界面与电脑控制。
-- 默认 off：未配置时桌面端按「禁止」处理，避免升级后能力自动放开。
ALTER TABLE interface_mode_policy
    ADD COLUMN cua_scope_kind text NOT NULL DEFAULT 'off'
        CHECK (cua_scope_kind IN ('off', 'all', 'role', 'group', 'user')),
    ADD COLUMN cua_scope_roles text[] NOT NULL DEFAULT '{}',
    ADD COLUMN cua_scope_group_ids text[] NOT NULL DEFAULT '{}',
    ADD COLUMN cua_scope_uids text[] NOT NULL DEFAULT '{}';

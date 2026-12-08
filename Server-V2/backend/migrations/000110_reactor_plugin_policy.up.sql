-- Reactor：插件可用性策略（按账号/部门管控内置与市场插件）。
--
-- 为什么需要独立表：内置插件随安装包分发（official-plugin-definitions.ts），不在
-- plugin_marketplace 里，`published` 字段管不到它们。管理员要「下架某个内置插件」或
-- 「只对特定部门开放」，必须有一份服务端权威的可用性策略。
--
-- 语义（与 interface_mode_policy 一致）：
--   - 没有行的插件 = 对所有人可用（保持存量行为，不因升级把插件全关掉）；
--   - 有行 = 按 scope 判定；scope_kind='off' 即「下架」，任何非管理员账号都不可用。
-- 管理员恒可用，避免把运维锁在门外。
CREATE TABLE reactor_plugin_policy (
    plugin_id text PRIMARY KEY,
    scope_kind text NOT NULL DEFAULT 'off'
        CHECK (scope_kind IN ('off', 'all', 'role', 'group', 'user')),
    scope_roles text[] NOT NULL DEFAULT '{}',
    scope_group_ids text[] NOT NULL DEFAULT '{}',
    scope_uids text[] NOT NULL DEFAULT '{}',
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by text,
    CONSTRAINT reactor_plugin_policy_id_check CHECK (btrim(plugin_id) <> '')
);

-- 插件可用性管理权限：与插件市场同属「桌面与治理」分组。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('admin', 'admin:plugin-policy:read'),
    ('admin', 'admin:plugin-policy:update')
ON CONFLICT (role, permission_code) DO NOTHING;

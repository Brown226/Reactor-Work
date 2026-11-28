-- Reactor：编程模式（界面模式）受众单行策略。
-- dept 在新版映射为 group；scope_group_ids 保存 groups.id 的 UUID 文本。
CREATE TABLE interface_mode_policy (
    id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    scope_kind text NOT NULL DEFAULT 'off'
        CHECK (scope_kind IN ('off', 'all', 'role', 'group', 'user')),
    scope_roles text[] NOT NULL DEFAULT '{}',
    scope_group_ids text[] NOT NULL DEFAULT '{}',
    scope_uids text[] NOT NULL DEFAULT '{}',
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by text
);

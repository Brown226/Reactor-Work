CREATE TABLE role_permission_policy (
    role text PRIMARY KEY,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    updated_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT role_permission_policy_role_check
        CHECK (role IN ('admin', 'group_admin', 'user'))
);

CREATE TABLE role_permission_grant (
    role text NOT NULL REFERENCES role_permission_policy (role) ON DELETE CASCADE,
    permission_code text NOT NULL CHECK (btrim(permission_code) <> ''),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (role, permission_code)
);

CREATE INDEX role_permission_grant_code_idx
    ON role_permission_grant (permission_code);

INSERT INTO role_permission_policy (role) VALUES
    ('admin'),
    ('group_admin'),
    ('user');

-- admin 默认拥有全部权限目录；权限目录升级时由后续迁移追加新增项。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('admin', 'admin:users:read'),
    ('admin', 'admin:users:create'),
    ('admin', 'admin:users:update'),
    ('admin', 'admin:users:delete'),
    ('admin', 'admin:users:reset-password:create'),
    ('admin', 'admin:groups:read'),
    ('admin', 'admin:groups:create'),
    ('admin', 'admin:groups:update'),
    ('admin', 'admin:groups:delete'),
    ('admin', 'admin:groups:members:update'),
    ('admin', 'admin:groups:supervisors:update'),
    ('admin', 'admin:roles:read'),
    ('admin', 'admin:roles:update'),
    ('admin', 'admin:audits:read'),
    ('admin', 'admin:statistics:read'),
    ('admin', 'admin:billing:read'),
    ('admin', 'admin:billing:update'),
    ('admin', 'admin:models:read'),
    ('admin', 'admin:models:update'),
    ('admin', 'admin:resources:read'),
    ('admin', 'admin:resources:update'),
    ('admin', 'admin:sessions:read'),
    ('admin', 'admin:settings:read'),
    ('admin', 'admin:settings:update'),
    ('admin', 'admin:desktop-policy:read'),
    ('admin', 'admin:desktop-policy:update'),
    ('admin', 'admin:desktop-audit:read'),
    ('admin', 'admin:quota-alerts:read'),
    ('admin', 'admin:quota-alerts:update'),
    ('admin', 'admin:platform-ops:read'),
    ('admin', 'admin:feedback:read'),
    ('admin', 'admin:feedback:update'),
    ('admin', 'admin:updates:read'),
    ('admin', 'admin:updates:update'),
    ('admin', 'admin:skill-market:read'),
    ('admin', 'admin:skill-market:update'),
    ('admin', 'admin:governance:read'),
    ('admin', 'admin:governance:update'),
    ('admin', 'admin:ldap:read'),
    ('admin', 'admin:ldap:update'),
    ('admin', 'agent:me:read'),
    ('admin', 'agent:permissions:read'),
    ('admin', 'agent:resources:read'),
    ('admin', 'agent:sessions:read'),
    ('admin', 'agent:sessions:update'),
    ('admin', 'agent:feedback:create'),
    ('admin', 'agent:desktop-policy:read');

-- 部门负责人：成员只读/编辑、分组只读、审计/统计/用量只读，以及全部 Agent 能力。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('group_admin', 'admin:users:read'),
    ('group_admin', 'admin:users:update'),
    ('group_admin', 'admin:groups:read'),
    ('group_admin', 'admin:audits:read'),
    ('group_admin', 'admin:billing:read'),
    ('group_admin', 'admin:statistics:read'),
    ('group_admin', 'admin:sessions:read'),
    ('group_admin', 'agent:me:read'),
    ('group_admin', 'agent:permissions:read'),
    ('group_admin', 'agent:resources:read'),
    ('group_admin', 'agent:sessions:read'),
    ('group_admin', 'agent:sessions:update'),
    ('group_admin', 'agent:feedback:create'),
    ('group_admin', 'agent:desktop-policy:read');

-- 普通用户：只保留本人资料、桌面端资源与会话能力。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('user', 'agent:me:read'),
    ('user', 'agent:permissions:read'),
    ('user', 'agent:resources:read'),
    ('user', 'agent:sessions:read'),
    ('user', 'agent:sessions:update'),
    ('user', 'agent:feedback:create'),
    ('user', 'agent:desktop-policy:read');

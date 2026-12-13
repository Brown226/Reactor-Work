-- 角色权限目录 2026-12-12.1 新增权限点：
-- 模型供应商、资源包、知识库治理、API 密钥、资源市场分析。
-- 既有安装的 admin 授权集合不会自动跟随目录扩张，必须在这里补齐，
-- 否则新登记的路由会把平台管理员自己 403 掉。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('admin', 'admin:model-providers:read'),
    ('admin', 'admin:model-providers:update'),
    ('admin', 'admin:resource-packs:read'),
    ('admin', 'admin:resource-packs:update'),
    ('admin', 'admin:kb:read'),
    ('admin', 'admin:kb:update'),
    ('admin', 'admin:api-keys:read'),
    ('admin', 'admin:api-keys:update'),
    ('admin', 'admin:market:read'),
    ('admin', 'admin:sessions:delete')
ON CONFLICT (role, permission_code) DO NOTHING;

-- 二级管理员能看到平台运营、组合用量与反馈页面，读取权限必须同步补齐，
-- 否则导航可见但接口 403。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('group_admin', 'admin:platform-ops:read'),
    ('group_admin', 'admin:feedback:read')
ON CONFLICT (role, permission_code) DO NOTHING;

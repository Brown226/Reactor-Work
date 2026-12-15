-- 智能问数默认只授予平台管理员；二级管理员与普通用户按需在角色权限里单独授权。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('admin', 'admin:analytics:read'),
    ('admin', 'admin:analytics:query'),
    ('admin', 'admin:analytics:update')
ON CONFLICT DO NOTHING;
-- 审批发布权限从 admin:analytics:update 拆出，默认只授予平台管理员。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('admin', 'admin:analytics:approve')
ON CONFLICT DO NOTHING;

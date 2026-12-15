-- 自由 SQL 试跑从问数执行权限拆出，默认只授予平台管理员。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('admin', 'admin:analytics:sql')
ON CONFLICT DO NOTHING;

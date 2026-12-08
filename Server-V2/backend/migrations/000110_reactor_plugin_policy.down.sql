DROP TABLE IF EXISTS reactor_plugin_policy;

DELETE FROM role_permission_grant
WHERE permission_code IN ('admin:plugin-policy:read', 'admin:plugin-policy:update');

DELETE FROM role_permission_grant
WHERE permission_code IN (
    'admin:analytics:read',
    'admin:analytics:query',
    'admin:analytics:update'
);
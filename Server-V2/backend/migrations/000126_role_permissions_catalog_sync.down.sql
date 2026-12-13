DELETE FROM role_permission_grant
WHERE role = 'admin'
  AND permission_code IN (
    'admin:model-providers:read',
    'admin:model-providers:update',
    'admin:resource-packs:read',
    'admin:resource-packs:update',
    'admin:kb:read',
    'admin:kb:update',
    'admin:api-keys:read',
    'admin:api-keys:update',
    'admin:market:read',
    'admin:sessions:delete'
  );

DELETE FROM role_permission_grant
WHERE role = 'group_admin'
  AND permission_code IN ('admin:platform-ops:read', 'admin:feedback:read');

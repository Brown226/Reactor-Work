-- 回滚插件市场：只删本功能新增的表与权限码，不触碰其它模块。
DROP TABLE IF EXISTS plugin_marketplace;

DELETE FROM role_permission_grant
WHERE permission_code IN ('admin:plugin-market:read', 'admin:plugin-market:update');

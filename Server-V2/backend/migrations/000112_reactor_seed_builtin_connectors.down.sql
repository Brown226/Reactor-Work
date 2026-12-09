-- 回滚：删掉 000112 导入的内置工程连接器。
--
-- 只删由 000112 建的那 11 条（按 local_spec.server 精确匹配），管理员后来
-- 手工建的、或改了服务标识的一律不动——回滚不该误删用户数据。
DELETE FROM connectors
WHERE transport = 'local'
  AND deleted_at IS NULL
  AND local_spec ->> 'server' IN (
      'bimbase', 'pkpmmcp', 'sap2000', 'etabs', 'autocad', 'rhino',
      'tekla', 'midas', 'sketchup', 'staadpro', 'abaqus'
  )
  -- 只删「本迁移建的那份」：默认描述与 000112 写入的完全一致。
  AND description = local_spec ->> 'productName';

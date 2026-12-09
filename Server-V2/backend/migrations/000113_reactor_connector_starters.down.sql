-- 回滚：移除 000113 写入的示例问法。
--
-- 只删 starters 这一个键，不动 local_spec 的其它字段——管理员可能已经改过
-- exeName / progId 等参数，整体重置会把这些改动一起抹掉。
UPDATE connectors
SET local_spec = local_spec - 'starters'
WHERE transport = 'local'
  AND deleted_at IS NULL
  AND local_spec ? 'starters';

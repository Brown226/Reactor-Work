-- 回滚 000116：恢复 000061 的视图定义（不含 role 列）。
-- 注意：回滚后按角色授权的查询会再次失败，仅在确认已无 role 授权数据时使用。
CREATE OR REPLACE VIEW effective_resource_grants AS
SELECT resource_type, resource_id, user_id, group_id, all_users, access_level, usage_requirement
FROM resource_access_grants
UNION ALL
SELECT 'kb', k.id, g.user_id, g.group_id, g.all_users, 'read_only', 'optional'
FROM resource_access_grants g
JOIN experts e ON g.resource_type = 'expert' AND e.id = g.resource_id
JOIN expert_knowledge_bases x ON x.expert_id = e.id
JOIN knowledge_bases k ON k.id = x.kb_id
WHERE e.ownership_type = 'user' AND e.enabled AND e.deleted_at IS NULL
    AND k.ownership_type = 'user' AND k.owner_user_id = e.owner_user_id AND k.enabled;

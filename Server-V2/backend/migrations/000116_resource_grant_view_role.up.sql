-- Reactor：修复 effective_resource_grants 视图缺 role 列。
--
-- 根因：000111 给 resource_access_grants 加了 role 列，但视图 000061 定义的是
-- 显式列清单，没跟着重建。agentconfig 的 ListGrants 查询用 rag.role 做「按角色
-- 授权」判定，视图里没这列 → 每次技能/专家目录与详情请求都报
-- 「column rag.role does not exist (SQLSTATE 42703)」，客户端表现为
-- 技能详情「详情加载失败：资源操作失败」。
--
-- 修法：视图第一支补 role；第二支（专家继承知识库的只读授权）没有角色概念，
-- 补 NULL::text 保持列数一致。视图列顺序与 000061 一致，role 追加在末尾。
CREATE OR REPLACE VIEW effective_resource_grants AS
SELECT resource_type, resource_id, user_id, group_id, all_users, access_level, usage_requirement, role
FROM resource_access_grants
UNION ALL
SELECT 'kb', k.id, g.user_id, g.group_id, g.all_users, 'read_only', 'optional', NULL::text
FROM resource_access_grants g
JOIN experts e ON g.resource_type = 'expert' AND e.id = g.resource_id
JOIN expert_knowledge_bases x ON x.expert_id = e.id
JOIN knowledge_bases k ON k.id = x.kb_id
WHERE e.ownership_type = 'user' AND e.enabled AND e.deleted_at IS NULL
    AND k.ownership_type = 'user' AND k.owner_user_id = e.owner_user_id AND k.enabled;

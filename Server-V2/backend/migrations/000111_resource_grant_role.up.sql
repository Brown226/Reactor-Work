-- Reactor：资源授权补「按角色」范围。
--
-- 背景：技能的「可用范围」原本只有 全部用户 / 分组 / 用户 三种（all_users、
-- group_id、user_id）。插件的 reactor_plugin_policy 支持 off/all/role/group/user
-- 五种，管理台两处交互不一致，且「只给组管理员开放」这类需求无法表达。
--
-- 语义（与插件一致，互斥）：
--   - role 非空时表示「按角色授权」，此时 user_id / group_id 必须为空；
--   - 一条 grant 只能表达一种范围：role、user_id、group_id、all_users 四选一。
--
-- 为什么用可空列而不是新表：resource_access_grants 已被技能/专家/连接器/规则/
-- 知识库共用，换表要动五条读写路径；加一列只影响可见性 SQL 与写入校验。
ALTER TABLE resource_access_grants
    ADD COLUMN role text;

-- 角色只允许三种，与 identity 的 effectiveRole 取值一致。
ALTER TABLE resource_access_grants
    ADD CONSTRAINT resource_access_grants_role_check
    CHECK (role IS NULL OR role IN ('admin', 'user', 'group_admin'));

-- 一条授权只能是一种范围。原约束 resource_access_grants_subject_check 只认
-- user_id / group_id / all_users 三选一，会把 role 授权判为非法，必须替换。
ALTER TABLE resource_access_grants
    DROP CONSTRAINT IF EXISTS resource_access_grants_subject_check;

ALTER TABLE resource_access_grants
    ADD CONSTRAINT resource_access_grants_subject_check
    CHECK (
        (CASE WHEN role IS NOT NULL THEN 1 ELSE 0 END)
      + (CASE WHEN user_id IS NOT NULL THEN 1 ELSE 0 END)
      + (CASE WHEN group_id IS NOT NULL THEN 1 ELSE 0 END)
      + (CASE WHEN all_users THEN 1 ELSE 0 END)
      = 1
    );

-- 按角色查询是可见性判定的热路径（每次 catalog 列表都要跑）。
CREATE INDEX resource_access_grants_role_idx
    ON resource_access_grants (resource_type, role)
    WHERE role IS NOT NULL;

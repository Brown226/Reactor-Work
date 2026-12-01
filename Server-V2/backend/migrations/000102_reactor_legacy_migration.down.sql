-- 回滚旧服务端数据迁移：只删本功能新增的映射与归档表，不改业务行。
-- 业务行（用户/组/模型/技能/专家/反馈）由迁移工具 --rollback 按映射删除。
DROP TABLE IF EXISTS reactor_legacy_client_login;
DROP TABLE IF EXISTS reactor_legacy_usage_ledger;
DROP TABLE IF EXISTS reactor_legacy_feedbacks;
DROP TABLE IF EXISTS reactor_legacy_experts;
DROP TABLE IF EXISTS reactor_legacy_skills;
DROP TABLE IF EXISTS reactor_legacy_models;
DROP TABLE IF EXISTS reactor_legacy_providers;
DROP TABLE IF EXISTS reactor_legacy_groups;
DROP TABLE IF EXISTS reactor_legacy_users;

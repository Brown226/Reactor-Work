-- 回滚：恢复邮箱必填且唯一（要求库内无空邮箱，否则先补数据）。
DROP INDEX IF EXISTS users_email_active_key;
CREATE UNIQUE INDEX users_email_active_key ON users (lower(email)) WHERE deleted_at IS NULL;
ALTER TABLE users ALTER COLUMN email DROP DEFAULT;

-- 账号（login_name）成为主要登录标识：邮箱允许留空，空邮箱不参与唯一约束。
ALTER TABLE users ALTER COLUMN email SET DEFAULT '';
DROP INDEX IF EXISTS users_email_active_key;
CREATE UNIQUE INDEX users_email_active_key ON users (lower(email))
    WHERE deleted_at IS NULL AND btrim(email) <> '';

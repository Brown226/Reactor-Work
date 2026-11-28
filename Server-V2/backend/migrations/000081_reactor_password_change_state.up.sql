CREATE TABLE user_password_change_state (
    user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    must_change_password boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- 旧版本地库无法判断哪些历史密码是管理员发放的，保持历史账号可用；
-- 新建/重置账号由 identity 服务显式写入 true。
INSERT INTO user_password_change_state (user_id, must_change_password)
SELECT id, false FROM users
ON CONFLICT (user_id) DO NOTHING;

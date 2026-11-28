-- Reactor：AD/LDAP 登录所需的本地映射与同步日志。
-- auth_source 区分本地密码账号与 LDAP 账号；login_name 保存 AD 登录名（sAMAccountName/uid），
-- 避免把登录名塞进 email 或 user_identities（后者的 provider CHECK 不含 ldap）。
ALTER TABLE users ADD COLUMN auth_source text NOT NULL DEFAULT 'local';
ALTER TABLE users ADD CONSTRAINT users_auth_source_check
    CHECK (auth_source IN ('local', 'ldap'));

ALTER TABLE users ADD COLUMN login_name text;
CREATE UNIQUE INDEX users_login_name_active_key
    ON users (lower(login_name))
    WHERE deleted_at IS NULL AND login_name IS NOT NULL;

ALTER TABLE browser_sessions DROP CONSTRAINT browser_sessions_authentication_method_check;
ALTER TABLE browser_sessions ADD CONSTRAINT browser_sessions_authentication_method_check
    CHECK (authentication_method IN ('password', 'oauth', 'email_code', 'ldap'));

CREATE TABLE ldap_sync_logs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    status text NOT NULL DEFAULT 'running',
    total int NOT NULL DEFAULT 0,
    created int NOT NULL DEFAULT 0,
    updated int NOT NULL DEFAULT 0,
    disabled int NOT NULL DEFAULT 0,
    message text NOT NULL DEFAULT '',
    CONSTRAINT ldap_sync_logs_status_check
        CHECK (status IN ('running', 'success', 'failed'))
);

CREATE INDEX ldap_sync_logs_started_idx ON ldap_sync_logs (started_at DESC);

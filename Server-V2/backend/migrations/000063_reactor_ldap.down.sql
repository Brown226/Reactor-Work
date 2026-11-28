DROP INDEX IF EXISTS ldap_sync_logs_started_idx;
DROP TABLE IF EXISTS ldap_sync_logs;

ALTER TABLE browser_sessions DROP CONSTRAINT browser_sessions_authentication_method_check;
ALTER TABLE browser_sessions ADD CONSTRAINT browser_sessions_authentication_method_check
    CHECK (authentication_method IN ('password', 'oauth', 'email_code'));

DROP INDEX IF EXISTS users_login_name_active_key;
ALTER TABLE users DROP COLUMN IF EXISTS login_name;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_auth_source_check;
ALTER TABLE users DROP COLUMN IF EXISTS auth_source;

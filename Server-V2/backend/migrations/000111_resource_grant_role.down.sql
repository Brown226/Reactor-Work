DROP INDEX IF EXISTS resource_access_grants_role_idx;

ALTER TABLE resource_access_grants
    DROP CONSTRAINT IF EXISTS resource_access_grants_subject_check;

-- 恢复原始三选一约束（不含 role）。
ALTER TABLE resource_access_grants
    ADD CONSTRAINT resource_access_grants_subject_check CHECK (
        (((user_id IS NOT NULL))::integer + ((group_id IS NOT NULL))::integer + (all_users)::integer) = 1);

ALTER TABLE resource_access_grants
    DROP CONSTRAINT IF EXISTS resource_access_grants_role_check;

ALTER TABLE resource_access_grants
    DROP COLUMN IF EXISTS role;

ALTER TABLE interface_mode_policy
    DROP COLUMN IF EXISTS web_scope_kind,
    DROP COLUMN IF EXISTS web_scope_roles,
    DROP COLUMN IF EXISTS web_scope_group_ids,
    DROP COLUMN IF EXISTS web_scope_uids;

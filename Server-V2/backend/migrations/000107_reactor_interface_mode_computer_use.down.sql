ALTER TABLE interface_mode_policy
    DROP COLUMN IF EXISTS cua_scope_kind,
    DROP COLUMN IF EXISTS cua_scope_roles,
    DROP COLUMN IF EXISTS cua_scope_group_ids,
    DROP COLUMN IF EXISTS cua_scope_uids;

-- 回滚工程软件连接器下发：只删本功能新增的列与约束。
DROP INDEX IF EXISTS connectors_local_enabled_idx;

ALTER TABLE connectors DROP CONSTRAINT IF EXISTS connectors_local_no_remote_auth_check;
ALTER TABLE connectors DROP CONSTRAINT IF EXISTS connectors_transport_check;

ALTER TABLE connectors DROP COLUMN IF EXISTS local_spec;
ALTER TABLE connectors DROP COLUMN IF EXISTS transport;

BEGIN;
SET LOCAL lock_timeout = '2s';

-- 逐工具三档策略。按 connector + 工具名持久化，而不是引用 mcp_tools.id：
-- 工具重新发现会 upsert/软删 mcp_tools 行，但管理员策略必须跨发现周期保留。
CREATE TABLE mcp_tool_policy (
    connector_id uuid NOT NULL REFERENCES connectors (id) ON DELETE CASCADE,
    tool_name text NOT NULL CHECK (char_length(btrim(tool_name)) BETWEEN 1 AND 256),
    policy text NOT NULL DEFAULT 'ask' CHECK (policy IN ('allow', 'ask', 'block')),
    updated_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (connector_id, tool_name)
);

CREATE INDEX mcp_tool_policy_updated_idx
    ON mcp_tool_policy (connector_id, updated_at DESC);

COMMIT;

-- Reactor：工程软件连接器改为服务端下发。
--
-- 背景：设置页「Agent 能力 → 工程软件」的 11 个连接器（BIMBase/PKPM、SAP2000、
-- ETABS、AutoCAD、Rhino、Tekla、MIDAS、SketchUp、STAAD.Pro、Abaqus）此前完全是
-- 客户端硬编码（packages/services/src/engineering/mcp-link/registry.ts）。
-- 支持新软件或改 ProgID 都要发客户端版本，内网部署下是实打实的运维负担。
--
-- 边界：只下发「目录与发现规则」。MCP stdio server 与 Python 执行器必须跑在
-- 用户本机（要 Dispatch 本机 COM 对象、读本机注册表、按 PID 反查本机端口），
-- 因此 transport=local 的连接器只用于下发，不经过服务端网关代理。
ALTER TABLE connectors
    ADD COLUMN transport text NOT NULL DEFAULT 'remote',
    ADD COLUMN local_spec jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE connectors
    ADD CONSTRAINT connectors_transport_check
    CHECK (transport IN ('remote', 'local'));

-- local 连接器没有远端地址：url 置空串，授权字段清空。
-- 用约束把这条不变式钉在库里，避免脏数据被网关当成远端连接器去代理。
ALTER TABLE connectors
    ADD CONSTRAINT connectors_local_no_remote_auth_check
    CHECK (
        transport <> 'local'
        OR (btrim(url) = '' AND authorization_mode = 'none' AND authorization_method IS NULL)
    );

COMMENT ON COLUMN connectors.transport IS
    'remote = 远端 MCP 服务（走网关代理）；local = 本机工程软件（仅下发目录，不代理）';
COMMENT ON COLUMN connectors.local_spec IS
    'transport=local 时的发现规格：{exeName, progId, featurePaths, exeEnvVars, rootEnvVars, bridge, catalogId, note, hint}';

-- 下发查询按 transport 过滤，且只取启用的。
CREATE INDEX connectors_local_enabled_idx ON connectors (lower(name))
    WHERE deleted_at IS NULL AND transport = 'local' AND enabled;

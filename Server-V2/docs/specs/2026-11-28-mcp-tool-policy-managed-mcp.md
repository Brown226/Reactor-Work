# Server-V2 托管 MCP 三档工具策略与 managedMcp 下发

> 状态：已实现（2026-11-28）。范围：Server-V2 的 MCP 策略数据模型、管理 API、网关执行、
> 桌面策略下发与管理台工具页。旧版 relay 数据面明确分阶段，不在本轮伪造。

## 1. 背景与目标

旧服务端已有托管 MCP 注册表、工具快照、逐工具 `allow/ask/block` 与管理台下发的
`managedMcp`。Server-V2 已有连接器、实时工具发现、`/mcp/connectors/{id}` JSON-RPC
网关和桌面策略模块，但缺少逐工具策略，因而无法把旧管理台的治理意图带到 V2。

本阶段目标：

1. 策略持久化在 V2 MCP 域，按 `connector + tool_name` 保存；工具重新发现不得丢失。
2. 管理员可整体读取/替换某个连接的策略；未知工具拒绝，非法值按 `ask` 归一化。
3. 新发现工具默认 `ask`；V2 当前没有可靠保存 MCP `readOnlyHint` 的模型，因此**首次发现
   也不自动 allow**，全部从 `ask` 开始（比旧版第一次快照更保守）。
4. `/api/v1/desktop/policy` 增加 `managedMcp`；只含当前用户可见、启用、认证模式为
   `none` 或 `centralized` 的连接，不泄露 URL、headers 或密钥。
5. 网关 `tools/list` 过滤 `block/problem`；`tools/call` 在转发前显式拒绝。
6. 管理台工具页提供三档策略编辑；保存后下一次策略读取立即可见。

## 2. 产品规则与状态所有者

| 状态 | 唯一所有者 | 说明 |
| --- | --- | --- |
| 连接器（connectors） | `internal/mcp` / `resource.CRUD` | 名称、认证、启用状态、所有权与授权 |
| 工具快照（mcp_tools） | `internal/mcp` | 实时发现后 upsert；软删；`enabled` 是工具开关 |
| 逐工具策略（mcp_tool_policy） | `internal/mcp` | 按连接器 + 工具名保存，不引用工具行 id |
| 桌面策略 | `reactor/desktoppolicy` | 组织级策略 + 按 viewer 计算的 `managedMcp` |
| 端侧审批 | 桌面客户端 PermissionService | `ask` 由客户端审批；`allow` 放行；`block` 不注册 |

策略键使用工具名而非 `mcp_tools.id`：独立认证连接可能有多份凭证、同名工具多行；
重新发现会更新/软删工具行，但管理员对工具名的决策必须继续生效。

## 3. 数据模型

迁移：`backend/migrations/000084_reactor_mcp_tool_policy.{up,down}.sql`。

```sql
CREATE TABLE mcp_tool_policy (
    connector_id uuid NOT NULL REFERENCES connectors (id) ON DELETE CASCADE,
    tool_name text NOT NULL CHECK (char_length(btrim(tool_name)) BETWEEN 1 AND 256),
    policy text NOT NULL DEFAULT 'ask' CHECK (policy IN ('allow', 'ask', 'block')),
    updated_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (connector_id, tool_name)
);
```

未命中行 = `ask`，不要求为每个新工具写行。管理员显式保存后行才存在，因此重新发现不会
覆盖管理决策；连接删除时策略级联删除。`mcp_tools.enabled` 仍是独立开关，二者职责不同。

## 4. 管理 API

挂在既有 admin MCP 路由下（仅平台管理员）：

| 方法/路径 | 语义 |
| --- | --- |
| `GET /api/admin/v1/connectors/{id}/tool-policy` | 读取显式策略行、`default_tool_policy=ask`、最近策略更新时间 |
| `PUT /api/admin/v1/connectors/{id}/tool-policy` | 整体替换；请求体 `{"policy":{"tool":"allow"}}` |

PUT 规则：

- `policy` 必须是对象；键必须是该连接当前 `mcp_tools`（未软删）中的工具名，未知键返回 400
  `unknown_mcp_tool`，提示先同步；
- 值非法（非字符串或不等于 `allow/ask/block`）按 `ask` 写入，不因脏值放行；
- 空对象表示清空显式策略 = 全部回到 `ask`；
- 同一事务内先删后写，并写资源审计 `mcp_tool_policy.configure`；
- 响应返回归一化后的策略与 `updated_at`，便于管理台立即重载。

工具列表接口 `/connectors/{id}/tools` 的每一项追加 `policy` 与可选的 `problem`，供管理台
读取；`GET /tool-policy` 用于纯策略读取，避免依赖上游实时探测。

## 5. Agent 下发：managedMcp

`GET /api/v1/desktop/policy` 的 `policy.managedMcp`：

```json
{
  "servers": [
    {
      "id": "uuid",
      "name": "crm",
      "displayName": "客户关系 MCP",
      "type": "http",
      "enabled": true,
      "toolPolicy": {
        "search_contacts": "allow",
        "update_contact": "ask",
        "delete_contact": "block"
      },
      "defaultToolPolicy": "ask",
      "updatedAt": "2026-11-28T06:00:00Z"
    }
  ]
}
```

口径：

- `servers` 只包含 `deleted_at IS NULL`、`enabled`、`authorization_mode IN ('none','centralized')`
  且通过 `resource.CanUseSystem` / 资源授权 / 专家绑定判定的连接；
- `type` 固定 `http`：V2 连接器走 Streamable HTTP 网关，没有旧版独立 SSE 连接类型；
- `displayName` 取连接描述（空则回退名称）；`updatedAt` 取连接更新时间与策略最大更新时间的较晚者；
- `toolPolicy` 只包含当前快照中 `enabled`、非 `problem` 的工具，值按三档归一化；
  `block` 保留在策略表中，端侧显式拒绝；网关目录再单独过滤；
- **不包含** `url`、`headers`、OAuth token、任何加密或末四位信息；
- 查询失败时本次下发空托管面并记 warn，不阻断其余策略字段（与旧版 fail-soft 一致）；
- `policyVersion` 把 `managedMcp.servers` 纳入哈希，策略变化会使端侧会话级「不再询问」失效。

## 6. 目录与调用执行

```mermaid
flowchart LR
  Admin[管理台工具页] -->|PUT tool-policy| Policy[(mcp_tool_policy)]
  Policy -->|默认 ask + 显式行| Catalog[工具视图]
  Remote[MCP 上游 tools/list] --> Catalog
  Catalog -->|block/problem 过滤| List[tools/list 对用户/网关]
  Catalog -->|调用前查策略| Call[tools/call]
  Call -->|block/problem| Deny[JSON-RPC -32003]
  Call -->|allow/ask| Upstream[转发上游]
  Policy --> Managed[managedMcp 下发]
  Managed --> Client[桌面策略缓存/审批闸]
```

定义：

- `block`：用户目录与网关 `tools/list` 不返回；`tools/call` 返回
  `-32003 工具已被企业管理员禁用`，不产生计费、不访问上游；
- `problem`：工具名不合约（`^[A-Za-z0-9_-]{1,128}$`）、缺少 schema、根类型非 `object`、
  schema 超过 64KB 或无法序列化；目录不返回，调用返回 `-32003 工具参数结构不合格，已被停用`；
- `ask`：保留在目录中，由客户端审批；网关不代替端侧审批；
- `allow`：保留在目录中，客户端可直接调用。

`problem` 在 V2 是视图期判定：发现流程仍能容忍个别坏工具，不因一个坏工具拖死整个连接。

## 7. 旧 relay 数据面：本轮不实现

旧版 `/desktop/mcp/relay-token` 与 `/desktop/mcp-relay/:id` 依赖独立的 `aud=mcp-relay`
短期 JWT、SSE 流式转发、上游会话头透传与 relay 专用审计。V2 现有 MCP 网关已经提供：

- 基于 `mcp:invoke` 调用密钥的用户鉴权；
- `tools/list` / `tools/call` 的 JSON-RPC 语义、计费与错误映射；
- 按用户可见性解析连接器与凭证；
- 上游连接秘密只存在服务端。

在没有旧端 relay 客户端改造与 SSE 会话生命周期测试之前，直接复刻会引入新的长期令牌面、
流式背压/断连语义和审计缺口，风险高于收益。因此本轮**明确不提供**旧 relay 端点，也不伪造
“可用”响应。

替代方案（新桌面）：

1. 从 `GET /api/v1/connectors` 或连接的 `mcp_gateway.url` 获取
   `/mcp/connectors/{id}`（独立认证再加 `/credentials/{credentialID}`）；
2. 用 `mcp:invoke` API key 调用 JSON-RPC；
3. `managedMcp` 只用于服务名/展示名/三档策略，不用于取上游地址与凭据。

分阶段计划：Phase 2 若要兼容旧 relay 客户端，需先补 relay token 的 audience/scope 设计、
SSE 透传与断连测试、按用户/连接器的审计，再实现 `/desktop/mcp/relay-token` 与
`/desktop/mcp-relay/:id`；在此之前旧桌面 relay 客户端不支持直连 V2。

## 8. 集成步骤

1. 执行迁移：`migrate -path backend/migrations -database "$MONKEYAI_DATABASE_URL" up`，
   确认 `mcp_tool_policy` 存在；回滚用对应 `down`。
2. 管理员在“工具”页打开一个 `none`/`centralized` 连接，先触发工具发现，再设置三档并保存；
3. 桌面端重新拉取 `/api/v1/desktop/policy`，确认 `managedMcp.servers` 中无 URL/headers；
4. 新桌面改为调用 `/mcp/connectors/{id}` 网关；`block/problem` 工具应不在目录且不可调用；
5. 旧桌面若仍依赖 relay，保持旧服务端或等待 Phase 2；不要把旧 relay 客户端指向 V2。

## 9. 验证与证据

已执行（2026-11-28，本机）：

- `go test ./internal/mcp -run 'TestToolPolicy' -count=1 -v`：`TestToolPolicyNormalizationAndProblem`、
  `TestToolPolicyLifecycleAndManagedMcp` 通过（使用独立 `monkeyai_mcp_test` 数据库执行全量迁移）；
- `go test ./reactor/desktoppolicy -run 'TestDerivePolicyVersion' -count=1`：通过；
- `go vet ./internal/mcp ./reactor/desktoppolicy`：通过；
- `go build ./...`、`go vet ./...`：通过；
- `go run ./tools/sqlcschema -check`、`sqlc diff`：通过；
- 迁移 000084 在全新数据库 `monkeyai_migration_test` 上执行 `up`、`down 1`、`up 1` 通过，
  最终版本 84、`mcp_tool_policy` 存在；
- `down -all` 在既有上游迁移 `000042_mcp_live_tools` 处被 PostgreSQL 拒绝
  （partitioned table 上无法新增 `NOT VALID` 外键），与本迁移无关；本迁移单独 down/up 已验证；
- `pnpm typecheck`（Server-V2/web）：通过；
- `pnpm exec eslint src/pages/admin/tools-page.tsx src/i18n/locales/zh-CN.ts src/i18n/locales/en-US.ts`：通过。

测试覆盖：未知工具拒绝、非法值归一 ask、block/problem 目录过滤与调用拒绝、策略跨重新发现保留、
新工具默认 ask、managedMcp 可见性/策略内容/不泄露 URL 与 Authorization、policyVersion 变化。

## 10. 风险与后续

- **旧桌面 relay 不兼容**：这是本轮明确的分阶段边界；新桌面必须走网关，旧 relay 客户端
  需等 Phase 2。
- **首次发现全 ask**：V2 未保存 `readOnlyHint`，比旧版更保守；如要恢复“只读首次 allow”，
  需要在 `mcp_tools` 增列并扩展发现/快照语义，属后续增强。
- **策略与快照工具的时点差**：managedMcp 只下发当前 `tools_synced_at` 快照内的工具；
  管理员保存后若尚未重新发现，新工具可能暂不在下发中，但默认 `ask` 仍是安全兜底。
- **V2 网关与桌面目录双路径**：本次过滤同时作用于 REST 工具目录和 JSON-RPC 网关，
  后续若新增第三处目录入口，必须复用 `visibleTools`/策略判定，避免绕过。
- **迁移只追加**：000084 仅新增表；回滚会丢失策略行，需在回滚前导出。

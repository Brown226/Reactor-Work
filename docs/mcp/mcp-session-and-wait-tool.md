# MCP 会话视图与 WaitForMcpServers

## 状态

- 阶段：适配层 + 会话视图 + 等待工具已实现；配置热更新未做
- 上游对齐：v4.0.0 `a4b44451` 的 `McpSession` / `WaitForMcpServers`
- 与上游的差异见文末「本地偏离」

## 问题

旧实现把 MCP 状态散在 `AgentRuntime` 上：`mcpStartupPromise`、`mcpInitialized`、
`mcpToolsRegistered`、`mcpToolsSignature`、`mcpToolListRevision` 各自维护。后果：

1. **模型无法查询 MCP 连接状态**。首个请求撞上还在连接的 server 时，模型只能看到工具不可用，
   无法表达「稍等一下」。它要么放弃，要么乱试别的工具。
2. **状态判定没有唯一出口**。连接状态、目录过滤、执行准入、报错文本各自判断，同一状态在不同
   出口结论不一致。

## 设计

### McpSession：会话级 MCP 视图

`core/src/mcp/runtime/session.ts` 把「配置快照 + server 状态 + 工具目录发布」收成一个只读视图：

```ts
export interface McpSessionView {
  readonly configuration: Configuration;
  readonly servers: Record<string, McpServerToolSnapshot>;
  readonly tools: readonly McpToolDefinition[];
}
```

`classifyServer(config, name, status)` 是**唯一的可用性判定**：目录读取、状态事实、执行准入、
报错文本与撤销原因都只读它。

分类与语义：

| class | 含义 | 模型可见的后果 |
| --- | --- | --- |
| `connected` | 已连接 | 工具可调用 |
| `pending` | 正在连接 | 「稍后再试」 |
| `needs_auth` | 需要用户授权 | 让用户去设置页授权 |
| `disabled` | 用户禁用 | 不带该工具继续 |
| `not_configured` | 本会话没有这个 server | 不带该工具继续 |
| `absent` | 没有连接记录 | 按失败报 |
| `failed` | 连接失败 | 按失败报 |

### WaitForMcpServers：让模型能等

工具输入 `{ servers?: string[] }`，输出严格分组：

```ts
{ ready, connected, failed, stillPending, needsAuth, disabled, unknown, isError }
```

目标选择规则：

- 传了 `servers`：按名称匹配（支持配置名与模型可见名，含 `mcp__<server>__` 前缀里的 server 段）。
- 没传：取全部 `pending`；没有 `pending` 时取全部 `failed`。
- 请求了但本会话不存在的名称：原样放进 `unknown`，**不静默丢弃**。

**只等仍在连接的目标（≤5s），不发起连接、不发起授权。** 连接是 runtime 启动的事，授权是用户的
操作，工具都不该替它们做决定。

## 验收场景

1. 首个请求撞上 `pending` server → 调用 `WaitForMcpServers`（无参）→ 5s 内连上则 `ready: true`。
2. server 需要 OAuth → 归入 `needsAuth`，`ready: false`，模型据此提示用户去设置页。
3. 请求一个不存在的 server 名 → 出现在 `unknown`，其余分组不受影响。
4. 全部已连接 → `ready: true`，`connected` 列出全部目标。
5. 工具在 subagent child 里不注册（避免子代理误等父会话的连接）。

## 本地偏离

本仓库尚未把 `AgentRuntime` 的 MCP 所有权迁到 `McpSession`，因此：

- `createMcpServerWaitPort`（`runtime/methods/mcp.ts`）直接读 `mcpPort.getToolSnapshot()` 与
  `config.mcp`，而不是 `runtime.mcpSession.read()`。
- 语义等价：`getToolSnapshot()` 同样是同步、只读内存、不发起 IO；`classifyServer` 复用同一实现。
- `mcpSession` 的完整接线（配置源订阅、工具目录发布、`resolveForExecution` 切换 live entry）
  仍未接；那部分依赖 `McpConfigurationSource` 与 bootstrap 的 `dynamic-mcp-config`，
  见 `UPSTREAM.md` 的待办记录。

## 相关文件

| 路径 | 作用 |
| --- | --- |
| `contracts/src/interfaces/mcp.port.ts` | `McpConfigurationSnapshot`、`McpConfigurationSource`、`McpServerToolSnapshot`、`McpToolCatalogPort` |
| `contracts/src/tools/wait-for-mcp-servers.ts` | 工具名常量、输入/输出 schema |
| `core/src/mcp/runtime/session.ts` | `McpSession`、`classifyServer`、`mcpUnavailableReason` |
| `core/src/tool/handlers/wait-for-mcp-servers.ts` | 工具 handler |
| `core/src/tool/types.ts` | `McpServerWaitPort`、`ToolExecutionContext.mcpServerWaitPort` |
| `core/src/runtime/methods/mcp.ts` | `createMcpServerWaitPort`（本地实现） |
| `core/src/runtime/helpers/runtime-tools.ts` | 端口注入点 |

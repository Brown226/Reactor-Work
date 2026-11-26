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

## 所有权迁移（已完成）

`AgentRuntime` 的 MCP 所有权已迁到 `McpSession`：

- 删除 `mcpStartupPromise` 字段；`startMcpStartup` 改为触发 `mcpSession.start()`，
  本地的启动完成/失败日志与 workspace 隔离参数保留。
- `plugin-reference.ts` 与 `subagent.ts` 改读 `mcpSession.startup`。
- `createMcpServerWaitPort` 改读 `mcpSession.read()`，与上游 v4 一致。
- 借用端口（`createBorrowedSubagentMcpAccess`）带 `Symbol("zcode.borrowedMcpPort")` 标记，
  `isBorrowedMcpPort` 据此让 `createMcpSession` 不订阅配置源、不收敛或关闭父连接。

## 配置热更新与工具目录缓存（已接线）

- `McpConfigurationSource`（adapters `mcp/config-source.ts`）通过
  `options.mcpConfigSourceRegistry` 共享 watcher；bootstrap 的
  `createAppMcpConfigurationSource` 创建并注入 `AgentRuntimeDeps.mcpConfigurationSource`。
  改 MCP 配置不再需要重启会话。
- `createInMemoryMcpToolCatalog` 经 `AgentRuntimeDeps.mcpToolCatalogPort` 注入
  `createMcpSession({ catalog })`，`reconcile` 时 `prepare` 发布、启动完成与快照变化时
  `publish`；`read()` 对仍在连接的 server 用缓存补 `catalogOnly` 工具。
- 两者缺席时行为与之前一致（只读启动时的 `config.mcp`、无缓存）。

## 与上游的语义差异（本地安全强化）

本仓库的 workspace 插件是「先信任后启用」：`plugins.dirs` 只作候选，必须带
`workspaceTrust`（含 `declarationDigest`）才进入加载，且每次读盘重验摘要
（`docs/specs/workspace-plugin-dir-trust.md`）。上游 v4 无此门。

因此下列上游测试在本仓库不成立，已 `it.skip` 并注明原因：

| 文件 | 用例 |
| --- | --- |
| `adapters/tests/mcp-config-loader-rules.test.ts` | 3 个依赖 `plugins.dirs` 直通的用例 |
| `adapters/tests/mcp-dynamic-config.test.ts` | 3 个依赖 dirs 直通的激活用例 |
| `adapters/tests/mcp-config-source-lifecycle.test.ts` | 2 个依赖插件被准入的热替换用例 |

本地语义由同文件的 `keeps a trusted workspace plugin only while its declarations match the
trusted digest` 与 `never loads a pending workspace plugin root in an open session` 覆盖。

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

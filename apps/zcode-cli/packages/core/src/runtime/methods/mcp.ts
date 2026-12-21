import {
  getCapturedZCodeCuaBrokerCredentials,
  ZCODE_CUA_OFFICIAL_PLUGIN_ID,
  ZCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY,
  ZCODE_PLUGIN_ID_ENV_KEY,
} from "@zcode/shared";
import { registerMcpTools, traceContextToLogContext } from "../deps.js";
import type { McpConnectionSnapshot, McpServerConfig, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type {
  McpToolDescriptor,
  PluginReferenceCatalog,
  WaitForMcpServersOutput,
} from "@zcode/contracts";
import { toModelVisibleMcpNamePart } from "../../mcp/name.js";
import { classifyServer, type McpServerClass } from "../../mcp/runtime/session.js";
import type { McpServerWaitPort } from "../../tool/types.js";

/** session 启动等待 OAuth 授权的上限；授权事务本身继续存活。agent-runtime 构造 McpSession 也用它。 */
export const MCP_SESSION_OAUTH_AUTHORIZATION_TIMEOUT_MS = 15_000;
/** 回合开始最多等待 MCP 启动多久；超时先用已连接工具继续，未完成连接在后续回合刷新。 */
export const MCP_TURN_STARTUP_WAIT_MS = 2_000;

export async function refreshWorkspaceTrustAdmission(
  runtime: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<void> {
  try {
    await runtime.mcpPort?.refreshWorkspaceTrustAdmission?.();
  } catch (error) {
    // 提示发布失败不能阻断普通聊天；执行权限仍由 MCP gate 独立检查。
    runtime.logger?.warn("MCP trust admission publication failed", {
      ...traceContextToLogContext(traceContext),
      event: "mcp.trust.admission.failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 只有同时携带 resolver 注入的官方 plugin id 和本进程私有 authority 的 server 才能共享
 * Computer Use 项目授权。server 名、tool 名和 manifest env 都可被第三方仿造，不能单独作为信任依据。
 */
export function computeOfficialCuaServerNames(
  servers: Record<string, McpServerConfig>,
  trustedServerNames: ReadonlySet<string>,
): Set<string> {
  const expectedAuthority = getCapturedZCodeCuaBrokerCredentials().pluginAuthority;
  const names = new Set<string>();
  if (!expectedAuthority) return names;

  for (const [name, config] of Object.entries(servers)) {
    if (!trustedServerNames.has(name)) continue;
    if (config.type !== "stdio") continue;
    if (
      config.env?.[ZCODE_PLUGIN_ID_ENV_KEY]?.trim().toLowerCase() !==
        ZCODE_CUA_OFFICIAL_PLUGIN_ID ||
      config.env?.[ZCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY]?.trim() !== expectedAuthority
    ) {
      continue;
    }
    names.add(name);
  }
  return names;
}

export function startMcpStartup(
  this: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<McpConnectionSnapshot> | undefined {
  if (this.mcpInitialized) return this.mcpSession?.startup;
  this.mcpInitialized = true;

  if (!this.mcpPort || this.config.mcp?.enabled === false) {
    this.mcpToolsRegistered = true;
    return undefined;
  }

  // 会话视图是唯一所有者：启动、状态读取与工具目录发布都经它。
  // 本地仍保留下方无 server 时的既有发现分支与全部日志。
  const session = this.mcpSession;

  const servers = this.config.mcp?.servers ?? {};
  if (Object.keys(servers).length === 0) {
    const startup = Promise.all([this.mcpPort.status(), this.mcpPort.listTools()])
      .then(([statuses, tools]) => ({ statuses, tools }))
      .catch((error) => {
        this.logger?.warn("MCP existing tool discovery failed", {
          ...traceContextToLogContext(traceContext),
          error: error instanceof Error ? error.message : String(error),
          event: "mcp.existing_tools.failed",
          module: "core.runtime",
          status: "failed",
        });
        return { statuses: {}, tools: [] };
      });
    // 无 server 时 session 的 reconcile 只读现有快照，语义与本分支一致；这里仍做一次
    // status()+listTools() 的既有发现，并让 session 记录同一个启动 promise。
    return session ? session.start() : this.trackResidencyBlockingWork(startup);
  }

  const startedAt = Date.now();
  if (!session) {
    // 没有会话视图（理论上不会发生：构造时已按 deps.mcpPort 创建）时退回直接连接，
    // 保持与旧实现一致的行为，不让 MCP 启动因缺少视图而静默跳过。
    const fallback = this.mcpPort
      .connectConfiguredServers(servers, {
        signal: this.shutdownSignal,
        oauthAuthorizationTimeoutMs: MCP_SESSION_OAUTH_AUTHORIZATION_TIMEOUT_MS,
        trace: traceContext,
        workingDirectory: this.workingDirectory,
        workspaceIdentity: this.config.workspaceIdentity?.toString(),
        ...(this.config.workspaceKey ? { workspaceKey: this.config.workspaceKey } : {}),
      })
      .catch(() => ({ statuses: {}, tools: [] }) as McpConnectionSnapshot);
    return this.trackResidencyBlockingWork(fallback);
  }
  // 连接参数（signal / OAuth 等待上限 / workspace 隔离）在构造 McpSession 时已固定，
  // 这里只触发启动；本地的完成与失败日志挂在同一个 promise 上。
  const startup = session
    .start()
    .then((snapshot) => {
      const statusCounts = Object.values(snapshot.statuses).reduce<Record<string, number>>(
        (counts, status) => {
          counts[status.status] = (counts[status.status] ?? 0) + 1;
          return counts;
        },
        {},
      );
      this.logger?.info("MCP startup completed", {
        ...traceContextToLogContext(traceContext),
        durationMs: Date.now() - startedAt,
        event: "mcp.startup.completed",
        module: "core.runtime",
        serverCount: Object.keys(servers).length,
        status: "completed",
        statusCounts,
        toolCount: snapshot.tools.length,
      });
      return snapshot;
    })
    .catch((error) => {
      this.logger?.warn("MCP startup failed", {
        ...traceContextToLogContext(traceContext),
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
        event: "mcp.startup.failed",
        module: "core.runtime",
        status: "failed",
      });
      return { statuses: {}, tools: [] } as McpConnectionSnapshot;
    });
  this.logger?.debug("MCP startup scheduled", {
    ...traceContextToLogContext(traceContext),
    event: "mcp.startup.scheduled",
    module: "core.runtime",
    serverCount: Object.keys(servers).length,
    status: "started",
  });
  return startup;
}

export async function initializeMcp(
  this: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<void> {
  if (this.mcpToolsRegistered) return;

  const startup = this.startMcpStartup(traceContext);
  const mcpPort = this.mcpPort;
  if (!startup || !mcpPort) {
    this.mcpToolsRegistered = true;
    return;
  }
  const serverCount = Object.keys(this.config.mcp?.servers ?? {}).length;

  try {
    await refreshWorkspaceTrustAdmission(this, traceContext);
    // 工具版本号在等待前捕获，避免“启动刚好完成”与 listTools 之间漏掉刷新。
    const revisionBeforeWait = mcpPort.toolListRevision?.();
    const snapshot = await waitForMcpStartupWithinBudget(startup, MCP_TURN_STARTUP_WAIT_MS);
    this.shutdownSignal.throwIfAborted();
    const startupPending = snapshot === null;
    const descriptors = snapshot ? snapshot.tools : await mcpPort.listTools();
    const registered = registerMcpTools(this.registry, mcpPort, descriptors, {
      allowedTools: this.config.toolAllowlist,
      disallowedTools: this.config.toolDisallowlist,
      officialCuaServerNames: computeOfficialCuaServerNames(
        this.config.mcp?.servers ?? {},
        new Set(this.config.mcp?.trustedOfficialCuaServerNames ?? []),
      ),
      // 插件 UI：display.ui 需要 server → pluginId 的归属；catalog 是 session 冻结的唯一权威。
      pluginIdByServerName: buildPluginIdByServerName(this.config.pluginReferenceCatalog),
    });
    if (registered.length > 0) {
      this.invalidateToolCache();
    }
    // A7：记住注册集合与签名，回合边界 refreshMcpToolsIfChanged 据此判断是否重注册。
    this.registeredMcpToolNames = registered;
    this.mcpToolsSignature = mcpToolsSignature(descriptors);
    // 超时继续时记录等待前的版本号：后台启动完成后版本号会递增，下一回合可补齐工具。
    this.mcpToolListRevision = revisionBeforeWait;
    if (startupPending) {
      this.logger?.warn("MCP startup wait budget exceeded; continuing with available tools", {
        ...traceContextToLogContext(traceContext),
        event: "mcp.startup.wait_budget_exceeded",
        module: "core.runtime",
        registeredToolCount: registered.length,
        serverCount,
        status: "waiting",
        waitMs: MCP_TURN_STARTUP_WAIT_MS,
      });
    }
    this.logger?.info("MCP tools registered", {
      ...traceContextToLogContext(traceContext),
      event: "mcp.tools.registered",
      module: "core.runtime",
      registeredToolCount: registered.length,
      serverCount,
      status: "completed",
      ...(startupPending ? { startupPending: true } : {}),
    });
  } catch (error) {
    this.mcpToolsRegistered = true;
    this.logger?.warn("MCP initialization failed", {
      ...traceContextToLogContext(traceContext),
      error: error instanceof Error ? error.message : String(error),
      event: "mcp.initialization.failed",
      module: "core.runtime",
      status: "failed",
    });
  }
  this.mcpToolsRegistered = true;
}

async function waitForMcpStartupWithinBudget(
  startup: Promise<McpConnectionSnapshot>,
  waitMs: number,
): Promise<McpConnectionSnapshot | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      startup,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * server 名 → 插件稳定 id。catalog 里 disabled 插件的 mcpServerNames 为空，天然不参与；
 * 同名冲突插件的 server 名互不相同（带插件名前缀），不需要额外去重。
 */
function buildPluginIdByServerName(
  catalog: PluginReferenceCatalog | undefined,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const plugin of catalog?.plugins ?? []) {
    for (const serverName of plugin.mcpServerNames) map.set(serverName, plugin.pluginId);
  }
  return map;
}

function mcpToolsSignature(descriptors: readonly McpToolDescriptor[]): string {
  return descriptors
    .map((tool) => `${tool.serverName}\u0001${tool.toolName}\u0001${tool.description ?? ""}`)
    .sort()
    .join("\n");
}

/**
 * 回合开始前刷新 MCP 工具表。只有端口报告 tools/list_changed 计数变化时才重新 listTools
 * （adapter 对收到通知的 server 重拉），再比较工具签名，变了就注销旧的、注册新的并失效工具缓存。
 * 不实现 toolListRevision 的端口（mock / 静态 server）永远不刷新；回合内也不刷新（已拍板）。
 */
export async function refreshMcpToolsIfChanged(
  this: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<void> {
  const mcpPort = this.mcpPort;
  if (!mcpPort || !this.mcpToolsRegistered) return;
  const revision = mcpPort.toolListRevision?.();
  if (revision === undefined || revision === this.mcpToolListRevision) return;
  let descriptors: McpToolDescriptor[];
  try {
    descriptors = await mcpPort.listTools();
  } catch {
    return;
  }
  this.mcpToolListRevision = revision;
  const signature = mcpToolsSignature(descriptors);
  if (this.mcpToolsSignature === signature) return;
  const previous = new Set(this.registeredMcpToolNames ?? []);
  for (const name of previous) this.registry.unregister(name);
  const registered = registerMcpTools(this.registry, mcpPort, descriptors, {
    allowedTools: this.config.toolAllowlist,
    disallowedTools: this.config.toolDisallowlist,
    officialCuaServerNames: computeOfficialCuaServerNames(
      this.config.mcp?.servers ?? {},
      new Set(this.config.mcp?.trustedOfficialCuaServerNames ?? []),
    ),
    pluginIdByServerName: buildPluginIdByServerName(this.config.pluginReferenceCatalog),
  });
  this.registeredMcpToolNames = registered;
  this.mcpToolsSignature = signature;
  this.invalidateToolCache();
  this.logger?.info("MCP tools re-registered after list_changed", {
    ...traceContextToLogContext(traceContext),
    event: "mcp.tools.reregistered",
    module: "core.runtime",
    removedToolCount: previous.size,
    registeredToolCount: registered.length,
    status: "completed",
  });
}

/** WaitForMcpServers 的等待上限；与 MCP 工具调用超时无关，只约束本轮等待。 */
const MCP_SERVER_WAIT_MS = 5_000;

/**
 * WaitForMcpServers 的端口。
 *
 * 与上游 v4 的差异：v4 读 `runtime.mcpSession`（会话级配置快照 + server 状态），本仓库尚未把
 * AgentRuntime 的 MCP 所有权迁到 McpSession，因此这里直接读 `mcpPort` 的内存快照
 * （`getToolSnapshot()`，同步、不发起 IO）与 `config.mcp` 配置。
 *
 * 目标选择：传了名称就按名称匹配；否则取全部 pending，没有 pending 时取全部失败的 server。
 * 只等仍在连接的目标（≤5s），**不发起连接、不发起授权**——那是用户操作或 runtime 启动的事。
 */
export function createMcpServerWaitPort(runtime: AgentRuntimeInternal): McpServerWaitPort {
  return {
    async waitForServers(servers, signal): Promise<WaitForMcpServersOutput> {
      const mcpPort = runtime.mcpPort;
      // 会话视图是配置与状态的唯一来源；没有视图时退回 config.mcp（语义相同）。
      const view = runtime.mcpSession?.read();
      const configuration = view?.configuration ?? {
        enabled: runtime.config.mcp?.enabled !== false,
        servers: runtime.config.mcp?.servers ?? {},
      };
      const snapshot = view?.servers ?? mcpPort?.getToolSnapshot?.() ?? {};
      const classOf = (name: string): McpServerClass =>
        classifyServer(configuration, name, snapshot[name]?.status);
      const names = [
        ...new Set([...Object.keys(configuration.servers ?? {}), ...Object.keys(snapshot)]),
      ];
      const requested = servers?.length ? servers : undefined;
      const pending = names.filter((name) => classOf(name) === "pending");
      const targets = requested
        ? names.filter((name) => requested.some((value) => matchesMcpServerName(name, value)))
        : pending.length > 0
          ? pending
          : names.filter((name) => classOf(name) === "failed");

      const startedAt = Date.now();
      await Promise.all(
        targets
          .filter((name) => pending.includes(name))
          .map((name) =>
            mcpPort?.waitForServer?.(name, { timeoutMs: MCP_SERVER_WAIT_MS, signal }),
          ),
      );

      // 等待结束后重新读一次快照：这是「现在」的事实，不是等待前的。
      const settled = runtime.mcpSession?.read().servers ?? mcpPort?.getToolSnapshot?.() ?? {};
      const result: Omit<WaitForMcpServersOutput, "ready" | "isError"> = {
        connected: [],
        failed: [],
        stillPending: [],
        needsAuth: [],
        disabled: [],
        unknown: [],
      };
      const groupOf: Record<McpServerClass, string[]> = {
        connected: result.connected,
        pending: result.stillPending,
        needs_auth: result.needsAuth,
        disabled: result.disabled,
        not_configured: result.unknown,
        // 没有连接记录的已配置 server 归入失败。
        absent: result.failed,
        failed: result.failed,
      };
      for (const name of targets) {
        groupOf[classifyServer(configuration, name, settled[name]?.status)].push(name);
      }
      // 请求了但不存在于本会话的名称：原样回报，不静默丢弃。
      for (const value of requested ?? []) {
        if (!targets.some((name) => matchesMcpServerName(name, value))) result.unknown.push(value);
      }
      const ready =
        result.stillPending.length +
          result.failed.length +
          result.needsAuth.length +
          result.disabled.length +
          result.unknown.length ===
        0;
      runtime.logger?.debug("WaitForMcpServers finished", {
        event: "mcp.server_wait.completed",
        module: "core.runtime",
        waitedMs: Date.now() - startedAt,
        ready,
        targetCount: targets.length,
      });
      return { ...result, ready, isError: false };
    },
  };
}

/** 按配置名或模型可见名匹配；与上游一致，允许 mcp__<server>__ 前缀里的 server 段。 */
function matchesMcpServerName(serverName: string, requested: string): boolean {
  if (serverName === requested) return true;
  const part = toModelVisibleMcpNamePart(requested);
  return toModelVisibleMcpNamePart(serverName) === part;
}

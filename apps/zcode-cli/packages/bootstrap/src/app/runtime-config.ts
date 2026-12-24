import type { ConfigResult } from "@zcode/adapters/config";
import { GEN_UI_OUTPUT_ROOT_ENV } from "@zcode/shared/node";
import { resolveInitialModelSelection, type ModelSelectionOptions } from "@zcode/provider";
import { resolveBashTimeoutPolicy, type AgentProfile, type AgentRuntimeConfig } from "@zcode/core";
import { type BuiltInSubagentModelSelectionOverrides } from "@zcode/shared";
import {
  type CollaborationMode,
  type HookConfigSource,
  type HookEventName,
  type HookMatcherConfig,
  type HooksRuntimeConfig,
  type McpServerConfig,
} from "@zcode/contracts";
import { omitMcpServers, resolveTrustedOfficialCuaServerNames } from "../mcp-config.js";
import { resolveDefaultEmbeddedSearchBackend } from "./embedded-search-backend.js";
import { getProjectMemoryRoot } from "./paths.js";
import type { ZCodeAppOptions } from "./types.js";
import {
  resolveRegistryOwnedModelSelection,
  resolveRegistryModelSelection,
  type ResolvedRegistrySelection,
} from "./provider-registry-selection.js";

interface ResolvedAppRuntimeConfig {
  configuredMcpServers: Record<string, McpServerConfig>;
  runtimeConfig: AgentRuntimeConfig;
  untrustedProjectMcpServers: Set<string>;
}

interface ResolvedInitialRegistrySelection extends ResolvedRegistrySelection {
  readonly selectionOptions?: ModelSelectionOptions;
}

export function resolveAppRuntimeConfig(input: {
  cliStorageRoot: string;
  configResult: ConfigResult;
  options: ZCodeAppOptions;
  persistedMode?: CollaborationMode;
  builtInMcpServers?: Record<string, McpServerConfig>;
  builtInSubagentModelSelectionOverrides?: BuiltInSubagentModelSelectionOverrides;
  pluginHooks?: Partial<Record<HookEventName, HookMatcherConfig[]>>;
  pluginMcpServers?: Record<string, McpServerConfig>;
  pluginRuntimeFeatures?: AgentRuntimeConfig["runtimeFeatures"];
  subagentOutputRootDir: string;
  subagentProfiles?: readonly AgentProfile[];
  storageRoot?: string;
  workingDirectory: string;
  workspaceIdentity?: string;
}): ResolvedAppRuntimeConfig {
  const {
    cliStorageRoot,
    configResult,
    options,
    persistedMode,
    builtInMcpServers,
    pluginMcpServers,
    pluginRuntimeFeatures,
    subagentOutputRootDir,
    subagentProfiles = [],
    workingDirectory,
    workspaceIdentity,
  } = input;
  const userInstructions = options.runtimeConfig?.userInstructions ?? { workingDirectory };
  const registrySelection = resolveInitialRegistrySelection(options);
  // 恢复历史不等于开始执行：失效/缺失选择保持未绑定，不能借 configured default 补齐。
  const initialModelSelection = options.resume
    ? registrySelection?.selection
    : (options.runtimeConfig?.modelSelection ?? registrySelection?.selection);
  // 空白会话先创建、再应用本次 Submission 的选择；强制初始默认模型会
  // 让未配置 default 的用户在 switch/send 前就创建失败。未绑定 Runtime 可以存在，
  // 真正执行仍由 admission/ModelFactory 校验完整选择，不能在这里偷偷选择 Registry 首项。
  const auxiliaryModelSelection = resolveAuxiliaryModelSelection(options.env ?? process.env);
  const requestedTitleGeneration = options.runtimeConfig?.titleGeneration;
  const requestedTitleModelSelection =
    requestedTitleGeneration?.modelSelection ?? auxiliaryModelSelection;
  const titleGeneration =
    requestedTitleGeneration === undefined
      ? undefined
      : {
          ...requestedTitleGeneration,
          // 标题生成 sidecar 默认 15s 在慢模型/代理链路下容易超时，
          // 入口层统一补 60s，避免旧 core 默认值或空配置让桌面端继续回落到 15s。
          timeoutMs: requestedTitleGeneration.timeoutMs ?? 60_000,
          // 空 titleGeneration 表示启用默认标题生成，模型必须跟随会话当前模型。
          // 如果这里在草稿 session 创建时固化另一份标题模型，之后切模型只会更新主链路，
          // 首发时的 generate title sidecar 会继续使用切换前的旧 provider/model。
          ...(requestedTitleModelSelection
            ? {
                modelSelection: requestedTitleModelSelection,
              }
            : {}),
        };
  // Protocol session/create 传入的 mcp.servers 只包含 UI MCP 设置里的用户配置，
  // 不包含插件注册的 MCP。宿主内建 server 最后合并并保留其 identity，避免用户或第三方
  // 用同名配置劫持 mcp__node_repl__*；普通 plugin MCP 仍允许显式用户配置覆盖。
  const configuredMcpServers = {
    ...pluginMcpServers,
    ...(options.runtimeConfig?.mcp?.servers ?? configResult.config.mcp.servers),
    ...builtInMcpServers,
  };
  // 办公套件（doc/pdf/ppt/xls）的 plugin.json 历史上漏写 timeoutMs（默认仅 30s）。用户机实测 Node MCP
  // 冷启动普遍 25~64s，30s 超时会杀进程重连死循环；这里按名称/路径兜底到与 file-tools 一致的 600s，
  // 对已缓存的旧 plugin.json 与协议传入 mcpServers 两条来源同时生效。
  for (const [name, config] of Object.entries(configuredMcpServers)) {
    if (config.type !== "stdio") continue;
    const shortName = name.split(":").at(-1) ?? name;
    const joinedArgs = (config.args ?? []).join(" ").replaceAll("\\", "/");
    const isOffice =
      ["documents", "pdf", "presentations", "spreadsheets"].includes(shortName) ||
      /\/(documents|pdf|presentations|spreadsheets)(-plugin)?\//.test(joinedArgs);
    if (isOffice && (config.timeoutMs ?? 0) < 600_000) {
      configuredMcpServers[name] = { ...config, timeoutMs: 600_000 };
    }
  }
  const trustedOfficialCuaServerNames = resolveTrustedOfficialCuaServerNames(
    configuredMcpServers,
    pluginMcpServers ?? {},
  );
  const cuaBridgeServerNames = new Set(trustedOfficialCuaServerNames);
  if (pluginRuntimeFeatures?.computerUse === true && configuredMcpServers.node_repl) {
    // node_repl 需要 broker 注入，但不是 CUA MCP server。注入资格与官方 CUA 图片
    // authority 必须分开；把它塞进 trustedOfficialCuaServerNames 会让整个
    // 通用 node_repl 结果被误送进 exact-raster gate，Browser 截图和 console 日志都会失败。
    cuaBridgeServerNames.add("node_repl");
  }
  const untrustedProjectMcpServers = new Set<string>();
  for (const [name, config] of Object.entries(configuredMcpServers)) {
    if (
      config.source?.kind === "workspace" ||
      (!config.source && configResult.sources.mcp.serverSources[name] === "project")
    ) {
      configuredMcpServers[name] = { ...config, source: { kind: "workspace" } };
      untrustedProjectMcpServers.add(name);
    } else if (!config.source && configResult.sources.mcp.serverSources[name] === "user") {
      // headless 配置也保留用户来源，项目文件损坏不能把用户 MCP 当成待信任声明。
      configuredMcpServers[name] = { ...config, source: { kind: "user" } };
    }
  }
  const autoConnectMcpServers = omitMcpServers(
    configuredMcpServers,
    new Set(),
    cuaBridgeServerNames,
  );
  const runtimeBuiltInModelSelectionOverrides =
    options.runtimeConfig?.subagents?.builtInModelSelectionOverrides ?? {};
  const runtimeConfig: AgentRuntimeConfig = {
    ...options.runtimeConfig,
    genUiOutputRoot: (options.env ?? process.env)[GEN_UI_OUTPUT_ROOT_ENV],
    bashTimeoutPolicy:
      options.runtimeConfig?.bashTimeoutPolicy ??
      resolveBashTimeoutPolicy(options.env ?? process.env),
    mode: options.runtimeConfig?.mode ?? persistedMode ?? configResult.config.permission.mode,
    modelSelection: initialModelSelection,
    // 仅接受显式传入的会话级工具面（ZCode Protocol session/create 或 CLI
    // --allowed-tools/--disallowed-tools）。不要从 config.permission.allowedTools
    // 回落：那个键的既有语义是“免审批清单”，把它投影到注册面会让老配置里
    // 只写了几个 allowedTools 的用户突然丢失其余全部工具。
    toolAllowlist: options.runtimeConfig?.toolAllowlist,
    toolDisallowlist: options.runtimeConfig?.toolDisallowlist,
    embeddedSearchBackend:
      options.runtimeConfig?.embeddedSearchBackend ??
      resolveDefaultEmbeddedSearchBackend({
        env: options.env,
      }),
    runtimeFeatures: pluginRuntimeFeatures,
    language: options.runtimeConfig?.language,
    titleGeneration,
    workingDirectory,
    additionalDirectories: options.additionalDirectories,
    userInstructions: {
      ...userInstructions,
      workingDirectory: userInstructions.workingDirectory ?? workingDirectory,
    },
    compact: resolveCompactRuntimeConfig(
      options.runtimeConfig?.compact,
      configResult.config.features.compact,
      options.env ?? process.env,
    ),
    codeMode: resolveCodeModeRuntimeConfig(
      options.runtimeConfig?.codeMode,
      options.env ?? process.env,
    ),
    toolSurface: resolveToolSurfaceRuntimeConfig(
      options.runtimeConfig?.toolSurface,
      options.env ?? process.env,
    ),
    decisionLedger: resolveDecisionLedgerRuntimeConfig(
      options.runtimeConfig?.decisionLedger,
      options.env ?? process.env,
    ),
    skillMetadataBudget:
      options.runtimeConfig?.skillMetadataBudget ?? configResult.config.skills.metadataBudget,
    toolConcurrency: {
      maxConcurrency:
        options.runtimeConfig?.toolConcurrency?.maxConcurrency ??
        configResult.config.toolConcurrency.maxConcurrency,
    },
    modelAnomalyGuard: {
      ...configResult.config.modelAnomalyGuard,
      ...options.runtimeConfig?.modelAnomalyGuard,
    },
    mcp: {
      enabled: options.runtimeConfig?.mcp?.enabled ?? configResult.config.features.mcp,
      servers: autoConnectMcpServers,
      trustedOfficialCuaServerNames: [...trustedOfficialCuaServerNames],
    },
    hooks: mergeRuntimeHooks(
      options.runtimeConfig?.hooks
        ? withHookConfigSource(options.runtimeConfig.hooks, { kind: "internal" })
        : configResult.config.hooks,
      input.pluginHooks,
    ),
    subagents: {
      ...readSubagentStallNotifyOverride(options.env ?? process.env),
      ...options.runtimeConfig?.subagents,
      enabled: options.runtimeConfig?.subagents?.enabled ?? configResult.config.features.subagent,
      outputRootDir: options.runtimeConfig?.subagents?.outputRootDir ?? subagentOutputRootDir,
      builtInModelSelectionOverrides: {
        ...(input.builtInSubagentModelSelectionOverrides ?? {}),
        ...runtimeBuiltInModelSelectionOverrides,
      },
      profiles: [...(options.runtimeConfig?.subagents?.profiles ?? []), ...subagentProfiles],
    },
    memory: {
      cliStorageRoot,
      enabled: options.runtimeConfig?.memory?.enabled ?? configResult.config.features.memory,
      ...(() => {
        const retrieval = resolveMemoryRetrievalMode(
          options.runtimeConfig?.memory?.retrieval,
          options.env ?? process.env,
        );
        return retrieval ? { retrieval } : {};
      })(),
      ...(options.runtimeConfig?.memory?.extractionModelSelection ?? auxiliaryModelSelection
        ? {
            extractionModelSelection:
              options.runtimeConfig?.memory?.extractionModelSelection ?? auxiliaryModelSelection,
          }
        : {}),
      ...(options.runtimeConfig?.memory?.extractionEnabled === undefined
        ? {}
        : { extractionEnabled: options.runtimeConfig.memory.extractionEnabled }),
      ...(input.storageRoot ? { storageRoot: input.storageRoot } : {}),
      use: options.runtimeConfig?.memory?.use ?? configResult.config.memory.use,
      workspaceIdentity: workspaceIdentity?.trim() || undefined,
    },
  };
  return {
    configuredMcpServers,
    runtimeConfig,
    untrustedProjectMcpServers,
  };
}

function resolveCompactRuntimeConfig(
  configured: AgentRuntimeConfig["compact"],
  compactFeatureEnabled: boolean,
  env: Record<string, string | undefined>,
): NonNullable<AgentRuntimeConfig["compact"]> {
  const envRatio = parseThresholdRatio(env.ZCODE_AUTOCOMPACT_THRESHOLD_RATIO);
  return {
    ...configured,
    enabled: configured?.enabled ?? compactFeatureEnabled !== false,
    thresholdRatio: configured?.thresholdRatio ?? envRatio ?? 0.7,
    microcompact: {
      enabled: true,
      keepRecentToolResults: 3,
      ...configured?.microcompact,
    },
  };
}

function resolveCodeModeRuntimeConfig(
  configured: AgentRuntimeConfig["codeMode"],
  env: Record<string, string | undefined>,
): NonNullable<AgentRuntimeConfig["codeMode"]> {
  const raw = env.ZCODE_CODE_MODE?.trim().toLowerCase();
  const envEnabled = raw === "1" || raw === "true" || raw === "on";
  return {
    ...configured,
    enabled: configured?.enabled ?? envEnabled,
  };
}

function resolveToolSurfaceRuntimeConfig(
  configured: AgentRuntimeConfig["toolSurface"],
  env: Record<string, string | undefined>,
): NonNullable<AgentRuntimeConfig["toolSurface"]> {
  const raw = env.ZCODE_UNIFIED_TOOL_SURFACE?.trim().toLowerCase();
  const envEnabled = raw === "1" || raw === "true" || raw === "on";
  return {
    ...configured,
    unified: configured?.unified ?? envEnabled,
  };
}

function resolveDecisionLedgerRuntimeConfig(
  configured: AgentRuntimeConfig["decisionLedger"],
  env: Record<string, string | undefined>,
): NonNullable<AgentRuntimeConfig["decisionLedger"]> {
  const raw = env.ZCODE_DECISION_LEDGER?.trim().toLowerCase();
  const envEnabled = raw === "1" || raw === "true" || raw === "on";
  return {
    ...configured,
    enabled: configured?.enabled ?? envEnabled,
  };
}

function resolveMemoryRetrievalMode(
  configured: "index" | "on_demand" | undefined,
  env: Record<string, string | undefined>,
): "index" | "on_demand" | undefined {
  if (configured === "on_demand" || configured === "index") return configured;
  const raw = env.ZCODE_MEMORY_RETRIEVAL?.trim().toLowerCase();
  if (raw === "on_demand" || raw === "on-demand" || raw === "ondemand" || raw === "1" || raw === "true") {
    return "on_demand";
  }
  if (raw === "index") return "index";
  return undefined;
}

function resolveAuxiliaryModelSelection(
  env: Record<string, string | undefined>,
): { providerId: string; modelId: string } | undefined {
  const raw = env.ZCODE_AUXILIARY_MODEL?.trim();
  if (!raw) return undefined;
  const separator = raw.indexOf("/");
  if (separator <= 0 || separator === raw.length - 1) return undefined;
  const providerId = raw.slice(0, separator).trim();
  const modelId = raw.slice(separator + 1).trim();
  return providerId && modelId ? { providerId, modelId } : undefined;
}

function parseThresholdRatio(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 1) return undefined;
  return value;
}

function withHookConfigSource(
  config: HooksRuntimeConfig,
  source: HookConfigSource,
): HooksRuntimeConfig {
  return {
    ...config,
    events: Object.fromEntries(
      Object.entries(config.events).map(([eventName, matchers]) => [
        eventName,
        matchers?.map((matcher) => ({
          ...matcher,
          hooks: matcher.hooks.map((hook) => ({ ...hook, source: hook.source ?? source })),
        })),
      ]),
    ) as HooksRuntimeConfig["events"],
  };
}

function resolveInitialRegistrySelection(
  options: ZCodeAppOptions,
): ResolvedInitialRegistrySelection | undefined {
  const registry = options.providerRegistry;
  if (!registry) return undefined;

  if (options.runtimeConfig?.modelSelection) {
    const selection = options.runtimeConfig.modelSelection;
    if (options.resume && !registry.validateSelection(selection).ok) return undefined;
    const resolved = resolveRegistryOwnedModelSelection(registry, selection);
    return resolved
      ? {
          ...resolved,
          ...(selection.options ? { selectionOptions: selection.options } : {}),
        }
      : undefined;
  }

  if (options.resume) return undefined;
  const initial = resolveInitialModelSelection({
    configuredDefault: options.configuredDefaultModelSelection,
    registry: registry.getView(),
  });
  if (initial.source === "none") return undefined;
  const resolved = resolveRegistryOwnedModelSelection(registry, initial.selection);
  return resolved
    ? {
        ...resolved,
        ...(initial.selection.options ? { selectionOptions: initial.selection.options } : {}),
      }
    : undefined;
}

function mergeRuntimeHooks(
  base: HooksRuntimeConfig | undefined,
  pluginHooks: Partial<Record<HookEventName, HookMatcherConfig[]>> | undefined,
): HooksRuntimeConfig | undefined {
  if (!pluginHooks || Object.values(pluginHooks).every((matchers) => !matchers?.length)) {
    return base;
  }

  const mergedEvents: HooksRuntimeConfig["events"] = {
    ...base?.events,
  };
  for (const [eventName, matchers] of Object.entries(pluginHooks) as Array<
    [HookEventName, HookMatcherConfig[]]
  >) {
    if (matchers.length === 0) continue;
    mergedEvents[eventName] = [...(mergedEvents[eventName] ?? []), ...matchers];
  }

  return {
    enabled: true,
    events: mergedEvents,
    maxOutputBytes: base?.maxOutputBytes ?? 32768,
    timeoutMs: base?.timeoutMs ?? 60000,
  };
}

export function runtimeConfigLogContext(
  runtimeConfig: AgentRuntimeConfig,
  workingDirectory: string,
) {
  const memoryRoot = runtimeConfig.memory?.cliStorageRoot
    ? getProjectMemoryRoot(
        runtimeConfig.memory.cliStorageRoot,
        workingDirectory,
        runtimeConfig.memory.workspaceIdentity,
      )
    : undefined;
  return {
    mcpEnabled: runtimeConfig.mcp?.enabled !== false,
    memoryEnabled: runtimeConfig.memory?.enabled !== false,
    memoryExtractionEnabled: runtimeConfig.memory?.extractionEnabled !== false,
    memoryRoot,
    memoryUse: runtimeConfig.memory?.use !== false,
    mcsMode: runtimeConfig.midConversationSystem?.mode,
    mode: runtimeConfig.mode,
    model: runtimeConfig.modelSelection
      ? `${runtimeConfig.modelSelection.providerId}/${runtimeConfig.modelSelection.modelId}`
      : undefined,
    runtimeFeatureBrowserUse: runtimeConfig.runtimeFeatures?.browserUse === true,
    runtimeFeatureNodeRepl: runtimeConfig.runtimeFeatures?.nodeRepl === true,
    // 只在被改过（开发环境变量或 runtimeConfig）时出现，便于确认 ZCODE_SUBAGENT_STALL_NOTIFY_MS 生效值。
    ...(runtimeConfig.subagents?.backgroundStallNotifyMs !== undefined
      ? { subagentStallNotifyMs: runtimeConfig.subagents.backgroundStallNotifyMs }
      : {}),
    workingDirectory,
  };
}

/**
 * 开发与验收用：缩短后台 Agent 无进展提醒的首次阈值（毫秒），便于在真实会话里复现提醒、唤醒与
 * 间隔加倍（07-subagent.md「后台 Agent 无进展提醒」）。
 * - 未设置、不是整数或 ≤ 0：不覆盖，使用 core 的默认值（15 分钟）；
 * - 低于 10 秒：按 10 秒算。每次提醒都会在父会话空闲时开一轮模型调用，间隔从 1 ms 起加倍要几十轮
 *   才到分钟级，误设会短时间内烧掉大量 token（!3563 评审 SG-03）；
 * - 优先级低于 `runtimeConfig.subagents.backgroundStallNotifyMs`（展开顺序在前）。
 * 生效值出现在 runtimeConfigLogContext 的 `subagentStallNotifyMs`。
 */
export const SUBAGENT_STALL_NOTIFY_MS_ENV = "ZCODE_SUBAGENT_STALL_NOTIFY_MS";
export const SUBAGENT_STALL_NOTIFY_MIN_MS = 10_000;

function readSubagentStallNotifyOverride(env: NodeJS.ProcessEnv): {
  backgroundStallNotifyMs?: number;
} {
  const raw = env[SUBAGENT_STALL_NOTIFY_MS_ENV]?.trim() ?? "";
  if (!/^\d+$/.test(raw)) return {};
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) return {};
  return { backgroundStallNotifyMs: Math.max(SUBAGENT_STALL_NOTIFY_MIN_MS, value) };
}

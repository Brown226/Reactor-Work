/**
 * 工程软件连接层入口。
 *
 * 只在需要驱动工程软件（BIMBase/PKPM、SAP2000、AutoCAD、Rhino、Office）时使用。
 * 连接后通过 Python 执行器注入工具函数，Agent 写脚本批量调用。
 */

export * from "./contract.js";

export {
  COM_SERVER_SPECS,
  LOCAL_API_SERVER_SPECS,
  MODELING_CORE_SPECS,
  connectToServer,
  disconnectAll,
  disconnectServer,
  getActiveLink,
  getActiveLinks,
  getConnectedServers,
  hasEngineeringPortResolver,
  invalidateEngineeringFactories,
  isServerConnected,
  listComServerSpecs,
  listDesktopServerSpecs,
  listSupportedServers,
  reconcileEngineeringConnections,
  setEngineeringCatalogFreshnessEnforced,
  setEngineeringPortResolver,
} from "./mcp-link/registry.js";
export type {
  ComServerSpec,
  DesktopServerSpec,
  EngineeringPortResolver,
} from "./mcp-link/registry.js";

/**
 * 目录刷新钩子：同步器由 services 根装配（node.ts）注入，这里只留一个转发口。
 *
 * 为什么不直接 import 同步器：`engineering/index` 会被 MCP 子进程（`process.execPath`
 * 起的独立进程）加载，那条链路解析不到 `#src/*` 映射，也不该在子进程里建会话。
 * 宿主（desktop main）经 IPC 触发 `refreshEngineeringCatalog()`，真正干活的是宿主侧那份同步器。
 */
type EngineeringCatalogRefresher = () => Promise<unknown>;

let catalogRefresher: EngineeringCatalogRefresher | undefined;

/** 注入（或清除）目录刷新实现；传 undefined 清除。 */
export function setEngineeringCatalogRefresher(refresher?: EngineeringCatalogRefresher): void {
  catalogRefresher = refresher;
}

/** 主动与服务端对齐一次连接器目录；宿主未装配时是空操作。 */
export async function refreshEngineeringCatalog(): Promise<void> {
  await catalogRefresher?.();
}

export { BimBaseLink } from "./mcp-link/links/bimbase.js";

export { PythonWorkerPool } from "./executor/python-pool.js";
export type {
  PythonWorkerOptions,
  PythonRunRequest,
  PythonRunResult,
} from "./executor/types.js";
export {
  renderInjectionStubs,
  renderInjectionPreamble,
  safeParamName,
  HOST_CALL_ENTRY,
} from "./executor/inject-stubs.js";

export {
  REQUIRED_SPEC_FIELDS,
  preflightSpec,
  describePreflight,
  evaluateEvidence,
  describeVerdict,
} from "./determinism/index.js";
export type {
  RequiredSpecField,
  AnalysisSpec,
  PreflightStatus,
  PreflightIssue,
  PreflightResult,
  AcceptanceOperator,
  AcceptanceCriterion,
  EvidenceVerdict,
  EvidenceIssue,
} from "./determinism/index.js";

export {
  builtinEngineeringSkillsRoot,
  listBuiltinEngineeringSkills,
  getBuiltinEngineeringSkill,
  setEngineeringSkillsRoot,
} from "./skills/builtin-skills.js";
export type { BuiltinSkillSummary } from "./skills/builtin-skills.js";

export { openMcpSession } from "./mcp-link/session.js";
export type { McpSession, McpSessionOptions } from "./mcp-link/session.js";

export { EngineeringExecutor } from "./executor/engineering-executor.js";
export type {
  EngineeringRunRequest,
  EngineeringRunResult,
} from "./executor/engineering-executor.js";

export {
  startEngineeringMcpServer,
  engineeringMcpServerConfig,
} from "./mcp-server.js";
export type { EngineeringMcpServerOptions } from "./mcp-server.js";

export {
  compactMessages,
  findSafeCutoff,
  atomicGroupStarts,
  DEFAULT_TAIL_KEEP,
} from "./context/compaction.js";
export type {
  CompactableMessage,
  CompactionOptions,
  CompactionResult,
} from "./context/compaction.js";

export {
  classifyTool,
  decidePermission,
  describeDecision,
} from "./permission/permission.js";
export type {
  PermissionMode,
  DangerLevel,
  PermissionDecision,
  ToolCallSummary,
} from "./permission/permission.js";

export { ComSoftwareLink } from "./mcp-link/links/com-software.js";
export type { ComLinkOptions } from "./mcp-link/links/com-software.js";
export {
  loadApiCatalogTools,
  clearApiCatalogCache,
  resolveApiCatalogPath,
} from "./mcp-link/api-catalog.js";
export type { ApiCatalogSpec } from "./mcp-link/api-catalog.js";

export {
  renderHostBridge,
  startHostBridge,
  bridgeDirName,
} from "./executor/host-bridge.js";

export { findProcessesByExecutable, normalizePath, samePath, isProcessAlive } from "./mcp-link/process-discovery.js";
export type { MatchedProcess } from "./mcp-link/process-discovery.js";

export {
  findListeningPortsByPid,
  findMcpPortByPid,
  waitForMcpPortByPid,
  rankCandidatePorts,
  isLoopbackAddress,
  parseNetTcpConnection,
  parseWindowsNetstat,
  parsePosixSs,
  parseLsof,
} from "./mcp-link/port-lookup.js";
export type {
  ListeningPort,
  PortLookupOptions,
  McpPortLookupOptions,
  McpPortWaitOptions,
  CommandRunner,
} from "./mcp-link/port-lookup.js";

export {
  ENGINEERING_TOOLS,
  invokeEngineeringTool,
} from "./agent-tools.js";
export type {
  EngineeringTool,
  EngineeringToolCall,
  EngineeringToolResult,
} from "./agent-tools.js";

export { diagnose, probePort } from "./mcp-link/diagnostics.js";
export type { DiagnosticCheck, DiagnosticReport, DiagnoseOptions } from "./mcp-link/diagnostics.js";

export { listCapabilities } from "./mcp-link/capabilities.js";
export type { EngineeringCapability } from "./mcp-link/capabilities.js";

export { verifiedRun, extractCriteria } from "./determinism/verified-run.js";
export type { VerifiedRunRequest, VerifiedRunResult } from "./determinism/verified-run.js";

export { listMcpTools, callMcpTool } from "./mcp-adapter.js";
export type {
  McpToolDefinition,
  McpToolResult,
  EngineeringMcpOptions,
} from "./mcp-adapter.js";

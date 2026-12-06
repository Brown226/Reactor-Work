/**
 * 端侧审计/用量契约（服务端 `server/packages/shared/src/audit.ts` 的镜像）。
 *
 * 为什么是镜像而不是复用：`server/` 是独立的 pnpm workspace，主仓库 import 不到它的包。
 * 因此这里只镜像**上行需要的字段**，并补齐调用方要用到的常量；字段增删必须两边一起改，
 * 服务端 `repo.ts` 有对应校验（`summary` ≤200 字、`uid`/`deptId` 由服务端按令牌写入、
 * 请求体带了直接 400）。
 *
 * 红线（NFR-P-01：正文不落服务端）：只承载结构化元数据 + 用量计数，
 * **不含提示词/回复/工具输出正文**；`summary` 只放短标签。
 */
import { join } from "node:path";
import { getZCodeDataRootDir, getZCodeUserScopedDataRootDir } from "../paths.js";

/** 事件动作类别（v1 只用 `model_call`，其余留给 P4.3）。 */
export type AuditActionKind =
  | "model_call"
  | "tool_call"
  | "approval"
  | "policy_block"
  | "session"
  | "admin_action"
  | "auth"
  /**
   * 资源使用（2026-12-04）：技能被成功加载 / 企业专家被拉起。
   *
   * 为什么不复用 `tool_call`：那条路径要求 `sideEffect === true`（只读工具不上报），
   * 而技能加载与专家拉起都是只读操作，复用等于永远不上报。
   */
  | "skill_use"
  | "expert_use";

/**
 * 审批结论词表（与服务端 `repo.ts` 的 `APPROVALS` 同步，两边一起改）。
 * 事实面的 permission decision（allow/deny/escalate/modify）由映射层折算到这四个词。
 */
export type AuditApprovalDecision = "allow" | "deny" | "ask" | "forbidden";

/** 事件结果。 */
export type AuditOutcome = "ok" | "error" | "denied" | "cancelled";

/** 用量分项（缺省字段服务端视为 0）。 */
export interface AuditUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  /** 端侧上报只作无价目时的兜底；服务端按四段价核算为准。 */
  cost?: number;
  currency?: string;
  model?: string;
  provider?: string;
  /**
   * 走了客户端直连时填上游地址（2026-10-22）。非空 = 本次调用未经网关，
   * 服务端据此把用量补记进计量账本（否则直连流量的报表与部门额度会漏计）。
   * 经网关转发的调用**不填**：网关已经记过账，再补会重复。
   */
  directBaseUrl?: string;
}

/** 端侧上报的单条事件。**不含 uid/deptId**：归属由服务端按令牌写入。 */
export interface AuditEventInput {
  /** 端侧幂等键（离线重传不会重复入库）。 */
  eventId: string;
  /** 事件发生时间（ISO8601）。 */
  ts: string;
  sessionId?: string;
  action: AuditActionKind;
  outcome?: AuditOutcome;
  durationMs?: number;
  errorCode?: string;
  /** 短摘要（≤200 字，不得含正文）。 */
  summary?: string;
  filesTouched?: number;
  usage?: AuditUsage;
  /**
   * 工具名（`tool_call`/`approval`/`policy_block` 用；服务端列 `tool_name`）。
   * 与服务端 `AuditEventInput` 同名字段镜像，截 128 防超长（服务端不校验此列）。
   */
  toolName?: string;
  /** 对象标识（服务端校验 ≤128）：工具事件放 toolCallId，管理事件放路径。 */
  target?: string;
  /** 审批结论（服务端按 `APPROVALS` 白名单校验）。 */
  approvalDecision?: AuditApprovalDecision;
  /**
   * 结构化附加信息（服务端原样存 `details` jsonb）。
   * 目前只用于 `skill_use` 的 `skillSource`，判断是否为服务端下发技能。
   * 红线同上：只放枚举/标识类短值，不放正文。
   */
  details?: Record<string, string>;
}

export interface AuditBatchRequest {
  batchId?: string;
  events: AuditEventInput[];
}

export interface AuditBatchResponse {
  accepted: number;
  duplicates: number;
  rejected: Array<{ eventId: string; reason: string }>;
}

/** 与服务端 `shared/src/audit.ts` 保持一致；两边一起改。 */
export const MAX_AUDIT_BATCH = 500;
export const MAX_AUDIT_SUMMARY_CHARS = 200;

/** outbox 上限：超出丢最旧（磁盘有界优先于"永不丢"，见 docs/未完成/未完成-服务端接线-P4-用量上报与策略.md §7）。 */
export const AUDIT_OUTBOX_MAX_EVENTS = 5000;

/** 待上报事件的落盘文件：`{用户数据根}/audit-outbox.jsonl`。 */
export function resolveAuditOutboxPath(): string {
  const scoped = getZCodeUserScopedDataRootDir();
  return join(scoped ?? getZCodeDataRootDir(), "audit-outbox.jsonl");
}

/** 短摘要裁剪：按字符截断并补省略号，保证不超服务端上限。 */
export function truncateAuditSummary(summary: string | undefined): string | undefined {
  if (!summary) return undefined;
  const trimmed = summary.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.length <= MAX_AUDIT_SUMMARY_CHARS
    ? trimmed
    : `${trimmed.slice(0, MAX_AUDIT_SUMMARY_CHARS - 1)}…`;
}

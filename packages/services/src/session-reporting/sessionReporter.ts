/**
 * Server-V2 会话上报生产端。
 *
 * 数据源是 Host 已经收到的 ZCode session 事件（turn.started / turn.completed /
 * tool.updated / permission.* / session.titleUpdated / state.updated），不重新解析
 * 消息正文，也不依赖 CLI 进程内状态。上报目标由 serverV2Service 负责鉴权和刷新 token。
 *
 * 这里只做聚合与节流：每个 session 串行 flush，turn 批量最多 50 条；
 * 服务端本身按 turn_index + hash 幂等，重复提交不会产生重复行。
 */
import type { ZCodeSessionEvent } from "@zcode/shared"
import { createHash } from "node:crypto";

import type { ZCodeAgentServiceEvent } from "../zcode-agent/zcodeAgent.js";

const EMPTY_SNAPSHOT_ID = "sha256:4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";
const FACTS_VERSION = 1;
const MAX_INPUT_TEXT_CODEPOINTS = 2000;
const MAX_TURNS_PER_BATCH = 50;
const DEFAULT_FLUSH_DELAY_MS = 800;
const MAX_RETRY_ATTEMPTS = 5;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 桌面/CLI 内部会话 ID 带 `sess_` 前缀；服务端只接受 UUID。 */
const SESSION_ID_PREFIX_RE = /^(?:sess_|session_)/i;

function normalizeSessionId(raw: string): string | null {
  const value = raw.trim().replace(SESSION_ID_PREFIX_RE, "");
  return UUID_RE.test(value) ? value.toLowerCase() : null;
}

export interface SessionReportingIdentity {
  readonly machineId: string;
  readonly clientType: string;
  readonly clientVersion: string;
}

export interface SessionUpsertResult {
  readonly state_seq: number;
  readonly acked_turn: number;
  readonly server_time: string;
}

export interface SessionTurnsResult {
  readonly acked_turn: number;
  readonly accepted: number;
  readonly duplicates: number;
  readonly snapshots_acked: readonly string[];
}

export interface SessionReportingTransport {
  readonly upsert: (
    sessionId: string,
    body: Record<string, unknown>,
  ) => Promise<SessionUpsertResult>;
  readonly postTurns: (
    sessionId: string,
    afterTurn: number,
    body: Record<string, unknown>,
  ) => Promise<SessionTurnsResult>;
  readonly getIdentity: () => Promise<SessionReportingIdentity>;
}

export interface SessionReporterLogger {
  debug(message: string, meta?: unknown): void
  warn(message: string, meta?: unknown): void
}

/**
 * 资源快照条目：服务端按「规范化 items 的 sha256」校验 snapshot_id，
 * 因此字段顺序与省略规则必须和 Go 侧 normalizedSnapshotItem 完全一致。
 *
 * 目前客户端能提供的真实清单只有服务端下发的技能与专家；
 * 连接器/规则尚未接入，宁可缺也不伪造。
 */
export interface ResourceSnapshotItem {
  readonly id: string
  readonly kind: string
  readonly name?: string
  readonly source?: string
  readonly version?: string
  readonly digest?: string
  readonly enabled: boolean
  readonly available: boolean
  readonly status?: string
  readonly reason?: string
}

interface ToolAggregate {
  name: string;
  category: string;
  calls: number;
  failed: number;
  durationMs: number;
}

interface TurnFact {
  turnIndex: number;
  inputSeq: number;
  startedAtMs: number;
  endedAtMs: number;
  stopReason: string;
  errorCode?: string;
  inputText: string;
  inputTruncated: boolean;
  attachments: number;
  toolAggregates: Map<string, ToolAggregate>;
  skillEvents: Array<Record<string, unknown>>;
  permissionsAsked: number;
  permissionsAllowed: number;
  permissionsDenied: number;
  compactions: number;
  filesChanged?: { created: number; updated: number; deleted: number };
  contextUsed?: number;
  contextWindow?: number;
  modelId?: string;
  thinkingEnabled?: boolean;
  thinkingEffort?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
}

interface SessionState {
  sessionId: string;
  /** 上报到服务端的 UUID（去掉 `sess_` 前缀）；无法归一化时为 null，只本地聚合不上报。 */
  reportId: string | null;
  startedAtMs: number;
  title?: string;
  titleSource?: string;
  modelId?: string;
  mode?: string;
  contextWindow?: number;
  thinkingEnabled?: boolean;
  thinkingEffort?: string;
  stateSeq: number;
  ackedTurn: number;
  inputSeq: number;
  lastTurnIndex: number;
  metadataDirty: boolean;
  pending: TurnFact[];
  current?: TurnFact;
  retryAttempt: number;
  timer?: ReturnType<typeof setTimeout>;
  inFlight?: Promise<void>;
  identity?: SessionReportingIdentity;
  resourceSnapshot?: ResourceSnapshot;
  snapshotPromise?: Promise<ResourceSnapshot>;
}

interface ResourceSnapshot {
  id: string
  items: ResourceSnapshotItem[]
}

export interface SessionReporter {
  handleAgentEvent(input: { sessionId: string; event: ZCodeAgentServiceEvent }): void;
  flushNow(): Promise<void>;
  dispose(): Promise<void>;
}

export function createSessionReporter(input: {
  transport: SessionReportingTransport;
  logger?: SessionReporterLogger;
  flushDelayMs?: number;
  /** 返回本次会话可上报的资源清单；缺省时退回空快照。 */
  getResourceItems?: () => Promise<readonly ResourceSnapshotItem[]>;
}): SessionReporter {
  const { transport, logger } = input;
  const flushDelayMs = input.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
  const sessions = new Map<string, SessionState>();
  let disposed = false;
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();

  function stateOf(sessionId: string): SessionState {
    const existing = sessions.get(sessionId);
    if (existing) return existing;
    const created: SessionState = {
      sessionId,
      reportId: normalizeSessionId(sessionId),
      startedAtMs: Date.now(),
      stateSeq: 0,
      ackedTurn: 0,
      inputSeq: 0,
      lastTurnIndex: 0,
      metadataDirty: false,
      pending: [],
      retryAttempt: 0,
    };
    sessions.set(sessionId, created);
    return created;
  }

  /** 与 Go 侧 normalizedSnapshotItem 对齐的字段顺序与省略规则。 */
  function canonicalItem(item: ResourceSnapshotItem): Record<string, unknown> {
    const value: Record<string, unknown> = { id: item.id, kind: item.kind }
    if (item.name) value.name = item.name
    if (item.source) value.source = item.source
    if (item.version) value.version = item.version
    if (item.digest) value.digest = item.digest
    value.enabled = item.enabled
    value.available = item.available
    if (item.status) value.status = item.status
    if (item.reason) value.reason = item.reason
    return value
  }

  function sortedItems(
    items: readonly ResourceSnapshotItem[],
  ): ResourceSnapshotItem[] {
    return [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  function canonicalJSON(items: readonly ResourceSnapshotItem[]): string {
    return JSON.stringify(sortedItems(items).map(canonicalItem))
      .replaceAll("<", "\\u003c")
      .replaceAll(">", "\\u003e")
      .replaceAll("&", "\\u0026")
      .replaceAll("\u2028", "\\u2028")
      .replaceAll("\u2029", "\\u2029")
  }

  /** 每个会话只生成一次；失败退回空快照，不阻断 turn 上报。 */
  async function ensureSnapshot(state: SessionState): Promise<ResourceSnapshot> {
    if (state.resourceSnapshot) return state.resourceSnapshot
    if (!state.snapshotPromise) {
      state.snapshotPromise = (async () => {
        const items = input.getResourceItems
          ? await input.getResourceItems()
          : []
        const snapshot: ResourceSnapshot = {
          id: `sha256:${createHash("sha256").update(canonicalJSON(items)).digest("hex")}`,
          items: sortedItems(items),
        }
        state.resourceSnapshot = snapshot
        return snapshot
      })().catch((error: unknown) => {
        state.snapshotPromise = undefined
        logger?.warn("资源快照生成失败，退回空快照", {
          event: "session.reporting.snapshot.failed",
          error: error instanceof Error ? error.message : String(error),
        })
        const empty: ResourceSnapshot = { id: EMPTY_SNAPSHOT_ID, items: [] }
        state.resourceSnapshot = empty
        return empty
      })
    }
    return state.snapshotPromise
  }

  function markMetadataDirty(state: SessionState): void {
    state.stateSeq += 1;
    state.metadataDirty = true;
  }

  function schedule(state: SessionState): void {
    if (disposed || state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      void flush(state).catch(() => undefined);
    }, flushDelayMs);
  }

  function scheduleRetry(state: SessionState, attempt: number): void {
    if (disposed || attempt > MAX_RETRY_ATTEMPTS) return;
    const delay = Math.min(30_000, 1000 * 2 ** (attempt - 1));
    const timer = setTimeout(() => {
      retryTimers.delete(timer);
      void flush(state).catch(() => undefined);
    }, delay);
    retryTimers.add(timer);
  }

  async function flush(state: SessionState): Promise<void> {
    if (disposed) return;
    if (state.inFlight) return state.inFlight;
    state.inFlight = (async () => {
      try {
        const reportId = state.reportId;
        if (!reportId) {
          logger?.debug("会话 ID 不是 UUID，跳过上报", {
            event: "session.reporting.sessionId.unsupported",
            sessionId: state.sessionId,
          });
          return;
        }
        const identity = await ensureIdentity(state);
        if (!identity) return;
        await upsertMetadata(state, identity, reportId);
        await postPendingTurns(state, identity, reportId);
      } catch (error) {
        logger?.warn("会话上报失败", {
          event: "session.reporting.flush.failed",
          sessionId: state.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      } finally {
        state.inFlight = undefined;
      }
    })();
    return state.inFlight;
  }

  async function ensureIdentity(state: SessionState): Promise<SessionReportingIdentity | null> {
    if (state.identity) return state.identity;
    try {
      state.identity = await transport.getIdentity();
      return state.identity;
    } catch (error) {
      logger?.debug("会话上报身份不可用，跳过", {
        event: "session.reporting.identity.unavailable",
        sessionId: state.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  function buildSessionBody(
    state: SessionState,
    identity: SessionReportingIdentity,
  ): Record<string, unknown> {
    return {
      state_seq: state.stateSeq,
      client: {
        type: identity.clientType,
        machine_id: identity.machineId,
        version: identity.clientVersion,
      },
      session_type: "conversation",
      ...(state.title ? { title: state.title } : {}),
      ...(state.titleSource ? { title_source: state.titleSource } : {}),
      ...(state.modelId && UUID_RE.test(state.modelId) ? { model_id: state.modelId } : {}),
      // 客户端只知道模型标识串（如 deepseek-v4.1-flash），服务端据此解析成 models.id；
      // 之前只发 UUID，导致非 UUID 的模型串被丢弃、会话模型维度全空。
      ...(state.modelId && !UUID_RE.test(state.modelId)
        ? { model_name: state.modelId }
        : {}),
      ...(state.mode ? { mode: state.mode } : {}),
      started_at: new Date(state.startedAtMs).toISOString(),
    };
  }

  async function upsertMetadata(
    state: SessionState,
    identity: SessionReportingIdentity,
    reportId: string,
  ): Promise<void> {
    if (!state.metadataDirty) return;
    let attempt = 0;
    while (attempt < 4) {
      try {
        const result = await transport.upsert(reportId, buildSessionBody(state, identity));
        state.metadataDirty = false;
        if (typeof result.acked_turn === "number") {
          state.ackedTurn = Math.max(state.ackedTurn, result.acked_turn);
        }
        if (typeof result.state_seq === "number") {
          state.stateSeq = Math.max(state.stateSeq, result.state_seq);
        }
        return;
      } catch (error) {
        if (!isStateConflict(error) || attempt >= 3) throw error;
        state.stateSeq = nextStateSeq(error, state.stateSeq);
        attempt += 1;
      }
    }
  }

  async function postPendingTurns(
    state: SessionState,
    identity: SessionReportingIdentity,
    reportId: string,
  ): Promise<void> {
    while (state.pending.length > 0) {
      const batch = state.pending.slice(0, MAX_TURNS_PER_BATCH);
      const snapshot = await ensureSnapshot(state);
      const body = {
        facts_version: FACTS_VERSION,
        snapshots: [{ snapshot_id: snapshot.id, items: snapshot.items }],
        turns: batch.map((turn) => turnBody(turn, identity, snapshot.id)),
      };
      try {
        const result = await transport.postTurns(reportId, state.ackedTurn, body);
        state.ackedTurn = Math.max(state.ackedTurn, result.acked_turn);
        state.retryAttempt = 0;
        state.pending.splice(0, batch.length);
      } catch (error) {
        if (isRetryable(error)) {
          state.retryAttempt += 1;
          if (state.retryAttempt > MAX_RETRY_ATTEMPTS) {
            logger?.warn("会话轮次上报重试耗尽，丢弃该批", {
              event: "session.reporting.turns.retry_exhausted",
              sessionId: state.sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
            state.pending.splice(0, batch.length);
            state.retryAttempt = 0;
            return;
          }
          scheduleRetry(state, state.retryAttempt);
          return;
        }
        logger?.warn("会话轮次上报被拒绝，丢弃该批", {
          event: "session.reporting.turns.rejected",
          sessionId: state.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
        state.pending.splice(0, batch.length);
        state.retryAttempt = 0;
      }
    }
  }

  function turnBody(
    turn: TurnFact,
    identity: SessionReportingIdentity,
    snapshotID: string,
  ): Record<string, unknown> {
    return {
      turn_index: turn.turnIndex,
      input_seq: turn.inputSeq,
      started_at: new Date(turn.startedAtMs).toISOString(),
      ended_at: new Date(turn.endedAtMs).toISOString(),
      stop_reason: turn.stopReason,
      ...(turn.errorCode ? { error_code: turn.errorCode } : {}),
      recovered: false,
      client_version: identity.clientVersion,
      ...(turn.modelId && UUID_RE.test(turn.modelId) ? { model_id: turn.modelId } : {}),
      ...(turn.modelId && !UUID_RE.test(turn.modelId)
        ? { model_name: turn.modelId }
        : {}),
      ...(turn.thinkingEnabled === undefined
        ? {}
        : {
            thinking: {
              enabled: turn.thinkingEnabled,
              ...(turn.thinkingEffort ? { effort: turn.thinkingEffort } : {}),
            },
          }),
      resources_snapshot_id: snapshotID,
      ...(turn.usage
        ? {
            usage: {
              ...(turn.usage.inputTokens === undefined
                ? {}
                : { input_tokens: turn.usage.inputTokens }),
              ...(turn.usage.outputTokens === undefined
                ? {}
                : { output_tokens: turn.usage.outputTokens }),
              ...(turn.usage.cacheWriteTokens === undefined
                ? {}
                : { cache_creation_input_tokens: turn.usage.cacheWriteTokens }),
              ...(turn.usage.cacheReadTokens === undefined
                ? {}
                : { cache_read_input_tokens: turn.usage.cacheReadTokens }),
            },
          }
        : {}),
      input: {
        kind: "text",
        text: turn.inputText,
        text_truncated: turn.inputTruncated,
        origin: { client_type: identity.clientType, machine_id: identity.machineId },
        attachments: turn.attachments,
        canvas_nodes: 0,
        steers: 0,
      },
      permissions: {
        asked: turn.permissionsAsked,
        allowed: turn.permissionsAllowed,
        denied: turn.permissionsDenied,
      },
      ...(turn.filesChanged ? { files_changed: turn.filesChanged } : {}),
      ...(turn.contextUsed === undefined ? {} : { context_used: turn.contextUsed }),
      ...(turn.contextWindow === undefined ? {} : { context_window: turn.contextWindow }),
      compactions: turn.compactions,
      tools: [...turn.toolAggregates.values()].map((tool, index) => ({
        ordinal: index,
        category: tool.category,
        name: tool.name,
        calls: tool.calls,
        failed: tool.failed,
        duration_ms: tool.durationMs,
      })),
      skill_events: turn.skillEvents,
      truncated: false,
    };
  }

  function handleSessionEvent(sessionId: string, event: ZCodeSessionEvent): void {
    const state = stateOf(sessionId);
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    switch (event.type) {
      case "session.created":
      case "session.resumed":
        state.startedAtMs = Math.min(state.startedAtMs, event.timestamp);
        if (event.type === "session.created") {
          const contextWindow = positiveInteger(payload.contextWindow);
          if (contextWindow) state.contextWindow = contextWindow;
        }
        markMetadataDirty(state);
        schedule(state);
        return;
      case "session.titleUpdated": {
        const title = stringValue(payload.title);
        if (title) state.title = title;
        const source = stringValue(payload.source);
        if (source) state.titleSource = source;
        markMetadataDirty(state);
        schedule(state);
        return;
      }
      case "turn.started": {
        finalizeTurn(state, "unknown");
        const turnIndex = positiveInteger(payload.turnNumber) ?? state.lastTurnIndex + 1;
        state.lastTurnIndex = Math.max(state.lastTurnIndex, turnIndex);
        state.inputSeq += 1;
        const inputTextRaw = stringValue(payload.input) ?? "";
        const codepoints = Array.from(inputTextRaw);
        const inputText = codepoints.slice(0, MAX_INPUT_TEXT_CODEPOINTS).join("");
        state.current = {
          turnIndex,
          inputSeq: state.inputSeq,
          startedAtMs: positiveNumber(payload.executionStartedAt) ?? event.timestamp,
          endedAtMs: event.timestamp,
          stopReason: "unknown",
          inputText,
          inputTruncated: codepoints.length > MAX_INPUT_TEXT_CODEPOINTS,
          attachments: Array.isArray(payload.attachments) ? payload.attachments.length : 0,
          toolAggregates: new Map(),
          skillEvents: [],
          permissionsAsked: 0,
          permissionsAllowed: 0,
          permissionsDenied: 0,
          compactions: 0,
          ...(state.contextWindow ? { contextWindow: state.contextWindow } : {}),
          ...(state.modelId ? { modelId: state.modelId } : {}),
          ...(state.thinkingEnabled === undefined
            ? {}
            : { thinkingEnabled: state.thinkingEnabled }),
          ...(state.thinkingEffort ? { thinkingEffort: state.thinkingEffort } : {}),
        };
        markMetadataDirty(state);
        schedule(state);
        return;
      }
      case "tool.updated": {
        if (!state.current) return;
        const kind = stringValue(payload.kind);
        const toolCallId = stringValue(payload.toolCallId);
        if (!toolCallId) return;
        const toolName = stringValue(payload.toolName) ?? toolCallId;
        const existing = state.current.toolAggregates.get(toolCallId);
        if (kind === "scheduled") {
          state.current.toolAggregates.set(toolCallId, {
            name: toolName,
            category: toolCategory(toolName),
            calls: 1,
            failed: 0,
            durationMs: 0,
          });
        } else if (kind === "result") {
          if (existing) {
            existing.durationMs += nonNegativeInteger(payload.duration) ?? 0;
          }
        } else if (kind === "error") {
          if (existing) existing.failed += 1;
          else {
            state.current.toolAggregates.set(toolCallId, {
              name: toolName,
              category: toolCategory(toolName),
              calls: 1,
              failed: 1,
              durationMs: 0,
            });
          }
        }
        if (kind === "result" || kind === "error") {
          const skill = asRecord(payload.skillMetadata);
          if (skill) {
            const skillName = stringValue(skill.name) ?? stringValue(skill.qualifiedName);
            if (skillName) {
              state.current.skillEvents.push({
                ordinal: state.current.skillEvents.length,
                skill_id: stringValue(skill.qualifiedName) ?? skillName,
                name: skillName,
                ...(stringValue(skill.pluginId) || stringValue(skill.source)
                  ? { origin: stringValue(skill.pluginId) ?? stringValue(skill.source) }
                  : {}),
                trigger: "model",
                ok: kind === "result",
                ...(kind === "error"
                  ? { reason: stringValue(asRecord(payload.error)?.code) ?? "tool_error" }
                  : {}),
              });
            }
          }
        }
        return;
      }
      case "session.updated": {
        // ModelComplete / SessionCompacted 走默认映射落到 session.updated：
        // 这里接住文件变更、上下文窗口和压缩计数。
        const fileChanges = asRecord(payload.fileChanges);
        if (fileChanges && state.current) {
          const files = nonNegativeInteger(fileChanges.files) ?? 0;
          state.current.filesChanged = { created: 0, updated: files, deleted: 0 };
        }
        const contextWindow = nonNegativeInteger(payload.contextWindow);
        if (contextWindow && state.current) state.current.contextWindow = contextWindow;
        if (contextWindow) state.contextWindow = contextWindow;
        const usage = asRecord(payload.usage);
        if (usage && state.current) {
          const input = nonNegativeInteger(usage.inputTokens ?? usage.input_tokens);
          const output = nonNegativeInteger(usage.outputTokens ?? usage.output_tokens);
          if (input !== undefined || output !== undefined) {
            state.current.contextUsed = (input ?? 0) + (output ?? 0);
          }
        }
        if (payload.compactBoundary !== undefined && state.current) {
          state.current.compactions += 1;
        }
        return;
      }
      case "permission.requested": {
        if (state.current) state.current.permissionsAsked += 1;
        return;
      }
      case "permission.resolved": {
        if (!state.current) return;
        const decision = stringValue(payload.decision);
        if (decision === "deny") state.current.permissionsDenied += 1;
        else state.current.permissionsAllowed += 1;
        return;
      }
      case "turn.completed": {
        if (!state.current) return;
        const duration = nonNegativeNumber(payload.duration) ?? 0;
        state.current.endedAtMs = state.current.startedAtMs + duration;
        const usage = asRecord(payload.usage);
        if (usage) {
          state.current.usage = {
            inputTokens: nonNegativeInteger(usage.inputTokens),
            outputTokens: nonNegativeInteger(usage.outputTokens),
            cacheReadTokens: nonNegativeInteger(usage.cacheReadTokens),
            cacheWriteTokens: nonNegativeInteger(usage.cacheWriteTokens),
          };
        }
        const resultType = stringValue(payload.resultType) ?? "success";
        state.current.stopReason = stopReasonOf(resultType);
        finalizeTurn(state, state.current.stopReason);
        schedule(state);
        return;
      }
      case "turn.failed": {
        if (!state.current) return;
        const error = asRecord(payload.error);
        state.current.stopReason = "error";
        const code = stringValue(error?.code) ?? stringValue(error?.type);
        if (code) state.current.errorCode = code;
        state.current.endedAtMs = event.timestamp;
        finalizeTurn(state, "error");
        schedule(state);
        return;
      }
      default:
        return;
    }
  }

  function finalizeTurn(state: SessionState, fallbackStopReason: string): void {
    const turn = state.current;
    state.current = undefined;
    if (!turn) return;
    if (turn.stopReason === "unknown") turn.stopReason = fallbackStopReason;
    if (turn.endedAtMs < turn.startedAtMs) turn.endedAtMs = turn.startedAtMs;
    // v4 会在 gap 恢复/重放时重复发同一个 TurnStarted；同 turn_index 重复提交会被
    // 服务端按内容哈希判成 report_conflict，这里只保留最后一份。
    if (turn.turnIndex <= state.ackedTurn) return;
    const existingIndex = state.pending.findIndex((item) => item.turnIndex === turn.turnIndex);
    if (existingIndex >= 0) state.pending[existingIndex] = turn;
    else state.pending.push(turn);
    if (state.pending.length >= MAX_TURNS_PER_BATCH) {
      void flush(state).catch(() => undefined);
    }
  }

  function handleStateUpdated(
    event: Extract<ZCodeAgentServiceEvent, { type: "state.updated" }>,
  ): void {
    const notification = event.notification;
    if (!notification.sessionId) return;
    const state = stateOf(notification.sessionId);
    const patch = asRecord(notification.patch);
    const model = asRecord(patch?.model);
    const current = asRecord(model?.current);
    const modelId = stringValue(current?.modelId);
    // 之前只接受 UUID，网关模型用的是 "deepseek-v4.1-flash" 这种标识串，
    // 结果会话与轮次的模型维度全空。现在原样记下，上报时 UUID 走 model_id、
    // 标识串走 model_name，由服务端解析成 models.id。
    if (modelId && modelId !== state.modelId) {
      state.modelId = modelId;
      markMetadataDirty(state);
      schedule(state);
    }
    const thought = asRecord(patch?.thoughtLevel);
    const enabled = typeof thought?.enabled === "boolean" ? thought.enabled : undefined;
    const effort = stringValue(thought?.current);
    if (enabled !== undefined) state.thinkingEnabled = enabled;
    if (effort) state.thinkingEffort = effort;
    if (state.current) {
      if (enabled !== undefined) state.current.thinkingEnabled = enabled;
      if (effort) state.current.thinkingEffort = effort;
    }
  }

  return {
    handleAgentEvent({ sessionId, event }) {
      if (disposed) return;
      try {
        if (event.type === "session.event") {
          handleSessionEvent(sessionId, event.event);
        } else if (event.type === "state.updated") {
          handleStateUpdated(event);
        }
      } catch (error) {
        logger?.warn("会话上报事件处理失败", {
          event: "session.reporting.event.failed",
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    async flushNow() {
      if (disposed) return;
      await Promise.all([...sessions.values()].map((state) => flush(state).catch(() => undefined)));
    },
    async dispose() {
      if (disposed) return;
      for (const timer of retryTimers) clearTimeout(timer);
      retryTimers.clear();
      await Promise.all([...sessions.values()].map((state) => flush(state).catch(() => undefined)));
      disposed = true;
      for (const state of sessions.values()) {
        if (state.timer) clearTimeout(state.timer);
      }
      sessions.clear();
    },
  };
}

function stopReasonOf(resultType: string): string {
  switch (resultType) {
    case "success":
      return "complete";
    case "cancelled":
      return "interrupted";
    case "error_max_turns":
      return "max_turns";
    case "error_max_budget":
      return "output_limit";
    case "error_max_tool_calls":
    case "error_during_execution":
      return "error";
    default:
      return "unknown";
  }
}

function toolCategory(name: string): string {
  if (name.startsWith("mcp__")) return "local_mcp";
  if (name.includes("__")) return "connector";
  return "builtin";
}

function isStateConflict(error: unknown): boolean {
  const code = stringValue(asRecord(error)?.code);
  return code === "stale_state_seq" || code === "state_conflict";
}

function nextStateSeq(error: unknown, current: number): number {
  const record = asRecord(error);
  const details = asRecord(record?.details) ?? asRecord(record?.payload);
  const nested = asRecord(details?.error) ?? details;
  const references = asRecord(nested?.references);
  const serverSeq = positiveInteger(references?.state_seq);
  return Math.max(current + 1, (serverSeq ?? current) + 1);
}

function isRetryable(error: unknown): boolean {
  const record = asRecord(error);
  const status = typeof record?.status === "number" ? record.status : undefined;
  return status === undefined || status === 408 || status === 429 || status >= 500;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

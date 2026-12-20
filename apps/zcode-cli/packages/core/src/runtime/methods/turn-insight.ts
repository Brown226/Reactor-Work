import {
  SessionEventType,
  createModelUsageSummaryFromEvents,
  getModelUsageContextTokens,
  type ModelStreamingPayload,
  type ModelUsage,
  type SessionEvent,
} from "../deps.js";

export type TurnInsightOutcome = "completed" | "failed" | "cancelled";
export type TurnInsightFirstOutputKind = "text" | "reasoning" | "tool";

/**
 * Per-turn steady-state metrics derived from the authoritative session events.
 * Kept content-free so it can be logged safely and replayed offline.
 */
export interface TurnInsight {
  outcome: TurnInsightOutcome;
  durationMs: number;
  executionMs: number;
  firstOutputMs?: number;
  firstOutputKind?: TurnInsightFirstOutputKind;
  firstTextMs?: number;
  firstReasoningMs?: number;
  firstToolMs?: number;
  firstRequestMs?: number;
  mainModelRequestCount: number;
  auxModelRequestCount: number;
  modelCompleteCount: number;
  modelRetryCount: number;
  providerMs: number;
  timeToFirstProviderEventMs?: number;
  timeToFirstContentMs?: number;
  timeToFirstTextMs?: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  cacheHitRate: number | null;
  contextWindow?: number;
  lastContextUsedTokens?: number;
  peakContextUsedTokens?: number;
  peakContextUsedPercent?: number;
  toolCallCount: number;
  toolSuccessCount: number;
  toolErrorCount: number;
  toolDurationMs: number;
  toolNames?: string[];
  compactionStartedCount: number;
  compactionCompletedCount: number;
  compactionFailedCount: number;
  compactionDurationMs: number;
  errorCount: number;
}

interface MutableTurnInsightState {
  firstOutputAt?: number;
  firstOutputKind?: TurnInsightFirstOutputKind;
  firstTextAt?: number;
  firstReasoningAt?: number;
  firstToolAt?: number;
  firstRequestAt?: number;
  mainModelRequestCount: number;
  auxModelRequestCount: number;
  modelCompleteCount: number;
  modelRetryCount: number;
  providerMs: number;
  timeToFirstProviderEventMs?: number;
  timeToFirstContentMs?: number;
  timeToFirstTextMs?: number;
  contextWindow?: number;
  lastContextUsedTokens?: number;
  peakContextUsedTokens?: number;
  toolCallIds: Set<string>;
  toolSuccessCount: number;
  toolErrorCount: number;
  toolDurationMs: number;
  toolNames: string[];
  compactionStartedCount: number;
  compactionCompletedCount: number;
  compactionFailedCount: number;
  compactionDurationMs: number;
  compactionStartedAt?: number;
  errorCount: number;
}

export function buildTurnInsight(
  events: readonly SessionEvent[],
  options: { startedAtMs: number; completedAtMs?: number; outcome: TurnInsightOutcome },
): TurnInsight {
  const completedAtMs = options.completedAtMs ?? Date.now();
  const startedAtMs = options.startedAtMs;
  const state = createState();
  let executionStartedAtMs = startedAtMs;

  for (const event of events) {
    const at = eventTimeMs(event);
    if (event.type === SessionEventType.TurnStarted) {
      const payload = event.payload as { executionStartedAt?: unknown };
      if (typeof payload.executionStartedAt === "number" && Number.isFinite(payload.executionStartedAt)) {
        executionStartedAtMs = Math.min(payload.executionStartedAt, startedAtMs);
      }
      continue;
    }
    switch (event.type) {
      case SessionEventType.ModelStreaming:
        observeModelStreaming(state, event.payload as Partial<ModelStreamingPayload>, at);
        break;
      case SessionEventType.ToolCallScheduled:
        observeToolScheduled(state, event.payload, at);
        break;
      case SessionEventType.ToolCallResult: {
        const payload = event.payload as { result?: { success?: unknown }; duration?: unknown };
        if (payload.result?.success === false) state.toolErrorCount += 1;
        else state.toolSuccessCount += 1;
        if (typeof payload.duration === "number" && Number.isFinite(payload.duration)) {
          state.toolDurationMs += Math.max(0, payload.duration);
        }
        break;
      }
      case SessionEventType.ToolCallError:
        state.toolErrorCount += 1;
        break;
      case SessionEventType.ModelRequest: {
        const payload = event.payload as { querySource?: unknown };
        if (isMainQuerySource(payload.querySource)) state.mainModelRequestCount += 1;
        else state.auxModelRequestCount += 1;
        state.firstRequestAt = minDefined(state.firstRequestAt, at);
        break;
      }
      case SessionEventType.ModelComplete: {
        const payload = event.payload as {
          querySource?: unknown;
          usage?: ModelUsage;
          contextWindow?: unknown;
        };
        state.modelCompleteCount += 1;
        if (typeof payload.contextWindow === "number" && payload.contextWindow > 0) {
          state.contextWindow = payload.contextWindow;
        }
        const contextUsed = getModelUsageContextTokens(payload.usage);
        if (contextUsed !== undefined && contextUsed > 0) {
          state.lastContextUsedTokens = contextUsed;
          state.peakContextUsedTokens = Math.max(state.peakContextUsedTokens ?? 0, contextUsed);
        }
        break;
      }
      case SessionEventType.ModelNetworkStatus:
        observeModelNetworkStatus(state, event.payload);
        break;
      case SessionEventType.CompactStarted:
        state.compactionStartedCount += 1;
        state.compactionStartedAt ??= at;
        break;
      case SessionEventType.CompactCompleted:
        state.compactionCompletedCount += 1;
        if (state.compactionStartedAt !== undefined) {
          state.compactionDurationMs += Math.max(0, at - state.compactionStartedAt);
          state.compactionStartedAt = undefined;
        }
        break;
      case SessionEventType.CompactFailed:
        state.compactionFailedCount += 1;
        if (state.compactionStartedAt !== undefined) {
          state.compactionDurationMs += Math.max(0, at - state.compactionStartedAt);
          state.compactionStartedAt = undefined;
        }
        break;
      case SessionEventType.ModelError:
      case SessionEventType.TurnError:
        state.errorCount += 1;
        break;
      default:
        break;
    }
  }

  const usage = createModelUsageSummaryFromEvents(events);
  const inputTokens = usage?.inputTokens ?? 0;
  const cacheReadTokens = usage?.cacheReadTokens ?? 0;
  const floor = (value: number) => Math.max(0, Math.round(value));
  const msSinceStart = (at: number | undefined) =>
    at === undefined ? undefined : floor(Math.max(0, at - startedAtMs));
  const peakPercent =
    state.peakContextUsedTokens !== undefined && state.contextWindow !== undefined
      ? Math.min(999.99, Math.round((state.peakContextUsedTokens / state.contextWindow) * 10000) / 100)
      : undefined;

  return {
    outcome: options.outcome,
    durationMs: floor(Math.max(0, completedAtMs - startedAtMs)),
    executionMs: floor(Math.max(0, completedAtMs - executionStartedAtMs)),
    ...defined({
      firstOutputMs: msSinceStart(state.firstOutputAt),
      firstOutputKind: state.firstOutputKind,
      firstTextMs: msSinceStart(state.firstTextAt),
      firstReasoningMs: msSinceStart(state.firstReasoningAt),
      firstToolMs: msSinceStart(state.firstToolAt),
      firstRequestMs: msSinceStart(state.firstRequestAt),
    }),
    mainModelRequestCount: state.mainModelRequestCount,
    auxModelRequestCount: state.auxModelRequestCount,
    modelCompleteCount: state.modelCompleteCount,
    modelRetryCount: state.modelRetryCount,
    providerMs: floor(state.providerMs),
    ...defined({
      timeToFirstProviderEventMs: state.timeToFirstProviderEventMs,
      timeToFirstContentMs: state.timeToFirstContentMs,
      timeToFirstTextMs: state.timeToFirstTextMs,
    }),
    inputTokens,
    outputTokens: usage?.outputTokens ?? 0,
    totalTokens: usage?.totalTokens ?? 0,
    cacheReadTokens,
    cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
    reasoningTokens: usage?.reasoningTokens ?? 0,
    cacheHitRate:
      inputTokens > 0 ? Math.round((cacheReadTokens / inputTokens) * 10000) / 10000 : null,
    ...defined({
      contextWindow: state.contextWindow,
      lastContextUsedTokens: state.lastContextUsedTokens,
      peakContextUsedTokens: state.peakContextUsedTokens,
      peakContextUsedPercent: peakPercent,
    }),
    toolCallCount: state.toolCallIds.size,
    toolSuccessCount: state.toolSuccessCount,
    toolErrorCount: state.toolErrorCount,
    toolDurationMs: floor(state.toolDurationMs),
    ...(state.toolNames.length > 0 ? { toolNames: state.toolNames.slice(0, 16) } : {}),
    compactionStartedCount: state.compactionStartedCount,
    compactionCompletedCount: state.compactionCompletedCount,
    compactionFailedCount: state.compactionFailedCount,
    compactionDurationMs: floor(state.compactionDurationMs),
    errorCount: state.errorCount,
  };
}

function createState(): MutableTurnInsightState {
  return {
    mainModelRequestCount: 0,
    auxModelRequestCount: 0,
    modelCompleteCount: 0,
    modelRetryCount: 0,
    providerMs: 0,
    toolCallIds: new Set(),
    toolSuccessCount: 0,
    toolErrorCount: 0,
    toolDurationMs: 0,
    toolNames: [],
    compactionStartedCount: 0,
    compactionCompletedCount: 0,
    compactionFailedCount: 0,
    compactionDurationMs: 0,
    errorCount: 0,
  };
}

function observeModelStreaming(
  state: MutableTurnInsightState,
  payload: Partial<ModelStreamingPayload>,
  at: number,
): void {
  if (payload.kind === "tool_call" && payload.toolName?.trim()) {
    markFirstOutput(state, at, "tool");
    return;
  }
  if (!payload.delta?.trim()) return;
  if (payload.kind === "text_delta") {
    state.firstTextAt = minDefined(state.firstTextAt, at);
    markFirstOutput(state, at, "text");
    return;
  }
  if (payload.kind === "reasoning_delta") {
    state.firstReasoningAt = minDefined(state.firstReasoningAt, at);
    markFirstOutput(state, at, "reasoning");
    return;
  }
  if (payload.kind === "tool_input_delta") {
    markFirstOutput(state, at, "tool");
  }
}

function markFirstOutput(
  state: MutableTurnInsightState,
  at: number,
  kind: TurnInsightFirstOutputKind,
): void {
  if (state.firstOutputAt === undefined || at < state.firstOutputAt) {
    state.firstOutputAt = at;
    state.firstOutputKind = kind;
  }
}

function observeToolScheduled(
  state: MutableTurnInsightState,
  rawPayload: unknown,
  at: number,
): void {
  const payload = rawPayload as {
    toolCallId?: unknown;
    toolName?: unknown;
    source?: unknown;
  };
  if (payload.source === "subagent") return;
  if (typeof payload.toolCallId === "string") state.toolCallIds.add(payload.toolCallId);
  else state.toolCallIds.add(`anonymous:${state.toolCallIds.size}`);
  if (typeof payload.toolName === "string" && payload.toolName.trim()) {
    const name = payload.toolName.trim();
    if (!state.toolNames.includes(name)) state.toolNames.push(name);
  }
  state.firstToolAt = minDefined(state.firstToolAt, at);
  markFirstOutput(state, at, "tool");
}

function observeModelNetworkStatus(state: MutableTurnInsightState, rawPayload: unknown): void {
  const payload = rawPayload as {
    type?: unknown;
    durationMs?: unknown;
    timeToFirstProviderEventMs?: unknown;
    timeToFirstContentMs?: unknown;
    timeToFirstTextMs?: unknown;
  };
  if (payload.type === "model_retry_scheduled") {
    state.modelRetryCount += 1;
    return;
  }
  if (payload.type === "model_request_completed" || payload.type === "model_request_failed") {
    if (typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs)) {
      state.providerMs += Math.max(0, payload.durationMs);
    }
  }
  if (payload.type !== "model_request_completed") return;
  if (
    state.timeToFirstProviderEventMs === undefined &&
    typeof payload.timeToFirstProviderEventMs === "number" &&
    Number.isFinite(payload.timeToFirstProviderEventMs)
  ) {
    state.timeToFirstProviderEventMs = Math.round(Math.max(0, payload.timeToFirstProviderEventMs));
  }
  if (
    state.timeToFirstContentMs === undefined &&
    typeof payload.timeToFirstContentMs === "number" &&
    Number.isFinite(payload.timeToFirstContentMs)
  ) {
    state.timeToFirstContentMs = Math.round(Math.max(0, payload.timeToFirstContentMs));
  }
  if (
    state.timeToFirstTextMs === undefined &&
    typeof payload.timeToFirstTextMs === "number" &&
    Number.isFinite(payload.timeToFirstTextMs)
  ) {
    state.timeToFirstTextMs = Math.round(Math.max(0, payload.timeToFirstTextMs));
  }
}

function isMainQuerySource(value: unknown): boolean {
  return value === undefined || value === "main_turn";
}

function eventTimeMs(event: SessionEvent): number {
  const timestamp = event.timestamp as unknown;
  if (timestamp instanceof Date) return timestamp.getTime();
  if (typeof timestamp === "number") return timestamp;
  if (typeof timestamp === "string") {
    const parsed = Date.parse(timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function minDefined(current: number | undefined, next: number): number {
  return current === undefined ? next : Math.min(current, next);
}

function defined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

import { describe, expect, it } from "vitest";
import { SessionEventType } from "@zcode/contracts";
import type { SessionEvent } from "@zcode/contracts";
import { buildTurnInsight } from "../src/runtime/methods/turn-insight.js";

describe("buildTurnInsight", () => {
  it("derives timing, usage, cache, tool and compaction metrics from session events", () => {
    const start = 1_000_000;
    const events: SessionEvent[] = [
      event(SessionEventType.TurnStarted, { turnNumber: 1, input: "", executionStartedAt: start - 50 }, start + 10),
      event(
        SessionEventType.ModelRequest,
        { messages: [], providerId: "magpie", modelId: "m", querySource: "main_turn" },
        start + 20,
      ),
      event(
        SessionEventType.ModelNetworkStatus,
        { type: "model_request_started", requestId: "r1", attempt: 1 },
        start + 20,
      ),
      event(
        SessionEventType.ModelNetworkStatus,
        { type: "model_retry_scheduled", requestId: "r1", attempt: 1, delayMs: 100 },
        start + 200,
      ),
      event(
        SessionEventType.ModelNetworkStatus,
        {
          type: "model_request_completed",
          requestId: "r1",
          attempt: 2,
          durationMs: 600,
          timeToFirstProviderEventMs: 120,
          timeToFirstContentMs: 300,
          timeToFirstTextMs: 450,
        },
        start + 640,
      ),
      event(
        SessionEventType.ModelStreaming,
        { kind: "reasoning_delta", delta: "think", done: false },
        start + 520,
      ),
      event(
        SessionEventType.ModelStreaming,
        { kind: "text_delta", delta: "hello", done: false },
        start + 820,
      ),
      event(
        SessionEventType.ModelStreaming,
        { kind: "text_delta", delta: "   ", done: false },
        start + 830,
      ),
      event(
        SessionEventType.ToolCallScheduled,
        {
          toolCallId: "call_1",
          toolName: "Read",
          input: { path: "a.md" },
          schedule: { parallelGroups: [["call_1"]], executionOrder: ["call_1"] },
        },
        start + 1_000,
      ),
      event(
        SessionEventType.ToolCallScheduled,
        {
          toolCallId: "child_1",
          toolName: "Bash",
          source: "subagent",
          input: {},
          schedule: { parallelGroups: [["child_1"]], executionOrder: ["child_1"] },
        },
        start + 1_010,
      ),
      event(
        SessionEventType.ToolCallResult,
        {
          toolCallId: "call_1",
          result: { success: true, content: "ok" },
          duration: 120,
        },
        start + 1_150,
      ),
      event(
        SessionEventType.ToolCallResult,
        {
          toolCallId: "call_2",
          result: { success: false, content: "failed" },
          duration: 30,
        },
        start + 1_200,
      ),
      event(
        SessionEventType.ModelRequest,
        { messages: [], providerId: "magpie", modelId: "m", querySource: "compact" },
        start + 1_300,
      ),
      event(SessionEventType.CompactStarted, { trigger: "auto" }, start + 1_300),
      event(SessionEventType.CompactCompleted, { trigger: "auto" }, start + 1_500),
      event(
        SessionEventType.ModelComplete,
        {
          content: "",
          stopReason: "stop",
          querySource: "main_turn",
          contextWindow: 10_000,
          usage: { inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 50 },
        },
        start + 2_500,
      ),
      event(
        SessionEventType.ModelComplete,
        {
          content: "",
          stopReason: "stop",
          querySource: "compact",
          usage: { inputTokens: 200, outputTokens: 20 },
        },
        start + 2_600,
      ),
      event(SessionEventType.ModelError, {}, start + 2_700),
      event(
        SessionEventType.ModelNetworkStatus,
        { type: "model_request_failed", requestId: "r2", attempt: 1, durationMs: 50, retryable: true },
        start + 2_750,
      ),
    ];

    const insight = buildTurnInsight(events, {
      startedAtMs: start,
      completedAtMs: start + 3_000,
      outcome: "completed",
    });

    expect(insight).toMatchObject({
      outcome: "completed",
      durationMs: 3_000,
      executionMs: 3_050,
      firstOutputMs: 520,
      firstOutputKind: "reasoning",
      firstReasoningMs: 520,
      firstTextMs: 820,
      firstToolMs: 1_000,
      firstRequestMs: 20,
      mainModelRequestCount: 1,
      auxModelRequestCount: 1,
      modelCompleteCount: 2,
      modelRetryCount: 1,
      providerMs: 650,
      timeToFirstProviderEventMs: 120,
      timeToFirstContentMs: 300,
      timeToFirstTextMs: 450,
      inputTokens: 1_200,
      outputTokens: 120,
      totalTokens: 1_320,
      cacheReadTokens: 800,
      cacheWriteTokens: 50,
      cacheHitRate: 0.6667,
      contextWindow: 10_000,
      lastContextUsedTokens: 220,
      peakContextUsedTokens: 1_100,
      peakContextUsedPercent: 11,
      toolCallCount: 1,
      toolSuccessCount: 1,
      toolErrorCount: 1,
      toolDurationMs: 150,
      toolNames: ["Read"],
      compactionStartedCount: 1,
      compactionCompletedCount: 1,
      compactionFailedCount: 0,
      compactionDurationMs: 200,
      errorCount: 1,
    });
  });

  it("keeps failed turns observable without fabricating first output", () => {
    const start = 2_000_000;
    const insight = buildTurnInsight(
      [
        event(SessionEventType.TurnStarted, { turnNumber: 2, input: "" }, start + 5),
        event(SessionEventType.TurnError, { error: { type: "runtime", message: "boom" } }, start + 80),
      ],
      { startedAtMs: start, completedAtMs: start + 100, outcome: "failed" },
    );

    expect(insight.outcome).toBe("failed");
    expect(insight.durationMs).toBe(100);
    expect(insight.firstOutputMs).toBeUndefined();
    expect(insight.firstTextMs).toBeUndefined();
    expect(insight.errorCount).toBe(1);
    expect(insight.toolCallCount).toBe(0);
    expect(insight.cacheHitRate).toBeNull();
  });
});

function event(
  type: SessionEvent["type"],
  payload: Record<string, unknown>,
  atMs: number,
): SessionEvent {
  return {
    id: `evt_${atMs}_${type}`,
    sessionId: "sess_test",
    turnId: "turn_test",
    type,
    timestamp: new Date(atMs),
    traceId: "trace_test",
    sequenceNumber: 0,
    payload,
  } as unknown as SessionEvent;
}

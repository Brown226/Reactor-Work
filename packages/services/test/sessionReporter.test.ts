import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";

import { createSessionReporter } from "../src/session-reporting/sessionReporter.js";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const MACHINE_ID = "22222222-2222-4222-8222-222222222222";
const MODEL_ID = "33333333-3333-4333-8333-333333333333";

type UpsertCall = { sessionId: string; body: Record<string, unknown> };
type TurnsCall = {
  sessionId: string;
  afterTurn: number;
  body: { turns: Array<Record<string, unknown>> };
};

function createHarness() {
  const upserts: UpsertCall[] = [];
  const turns: TurnsCall[] = [];
  const reporter = createSessionReporter({
    transport: {
      getIdentity: async () => ({
        machineId: MACHINE_ID,
        clientType: "desktop",
        clientVersion: "1.5.0",
      }),
      upsert: async (sessionId, body) => {
        upserts.push({ sessionId, body });
        return { state_seq: Number(body.state_seq ?? 1), acked_turn: 0, server_time: "" };
      },
      postTurns: async (sessionId, afterTurn, body) => {
        turns.push({ sessionId, afterTurn, body: body as TurnsCall["body"] });
        const last = (body.turns as Array<{ turn_index: number }>).at(-1);
        return {
          acked_turn: last?.turn_index ?? afterTurn,
          accepted: (body.turns as unknown[]).length,
          duplicates: 0,
          snapshots_acked: [],
        };
      },
    },
    flushDelayMs: 0,
  });
  return { reporter, upserts, turns };
}

function emit(
  reporter: ReturnType<typeof createSessionReporter>,
  type: string,
  payload: Record<string, unknown>,
  timestamp = Date.parse("2026-12-06T10:00:00Z"),
) {
  reporter.handleAgentEvent({
    sessionId: SESSION_ID,
    event: {
      type: "session.event",
      event: {
        eventId: `evt-${type}`,
        sessionId: SESSION_ID,
        seq: 1,
        timestamp,
        type,
        payload,
      } as never,
    },
  });
}

describe("createSessionReporter", () => {
  it("聚合会话元数据、轮次事实、工具和权限", async () => {
    const { reporter, upserts, turns } = createHarness();
    emit(reporter, "session.created", { mode: "default", contextWindow: 200000 });
    emit(reporter, "session.titleUpdated", {
      previousTitle: "",
      title: "排查构建失败",
      source: "generated",
    });
    reporter.handleAgentEvent({
      sessionId: SESSION_ID,
      event: {
        type: "state.updated",
        notification: {
          type: "state.updated",
          scope: "session",
          sessionId: SESSION_ID,
          revision: 1,
          patch: { model: { current: { providerId: "p", modelId: MODEL_ID } } },
        },
      } as never,
    });
    emit(
      reporter,
      "turn.started",
      { turnNumber: 1, input: "帮我看看为什么构建失败", executionStartedAt: 1_000 },
      1_000,
    );
    emit(reporter, "tool.updated", { kind: "scheduled", toolCallId: "t1", toolName: "Bash" });
    emit(reporter, "tool.updated", {
      kind: "result",
      toolCallId: "t1",
      toolName: "Bash",
      duration: 120,
      skillMetadata: { name: "pdf", qualifiedName: "plugin/pdf" },
    });
    emit(reporter, "session.updated", {
      fileChanges: { files: 2 },
      contextWindow: 200_000,
      usage: { inputTokens: 100, outputTokens: 20 },
    });
    emit(reporter, "session.updated", { compactBoundary: {} });
    emit(reporter, "permission.requested", {
      toolCallId: "t1",
      toolName: "Bash",
      riskLevel: "low",
      reason: "run",
      input: {},
      options: [],
    });
    emit(reporter, "permission.resolved", { toolCallId: "t1", decision: "allow" });
    emit(
      reporter,
      "turn.completed",
      {
        response: "ok",
        tokenCount: 42,
        toolCallCount: 1,
        duration: 2_000,
        resultType: "success",
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 10,
          cacheWriteTokens: 5,
        },
      },
      3_000,
    );

    await reporter.flushNow();
    await reporter.dispose();

    expect(upserts.length).toBeGreaterThan(0);
    const lastUpsert = upserts.at(-1)!;
    expect(lastUpsert.body).toMatchObject({
      session_type: "conversation",
      title: "排查构建失败",
      title_source: "generated",
      model_id: MODEL_ID,
      client: { type: "desktop", machine_id: MACHINE_ID, version: "1.5.0" },
    });

    expect(turns).toHaveLength(1);
    const [turn] = turns[0]!.body.turns;
    expect(turn).toMatchObject({
      turn_index: 1,
      stop_reason: "complete",
      model_id: MODEL_ID,
      resources_snapshot_id: expect.stringContaining("sha256:"),
      input: {
        kind: "text",
        text: "帮我看看为什么构建失败",
        origin: { client_type: "desktop", machine_id: MACHINE_ID },
      },
      usage: {
        input_tokens: 100,
        output_tokens: 20,
        cache_read_input_tokens: 10,
        cache_creation_input_tokens: 5,
      },
      permissions: { asked: 1, allowed: 1, denied: 0 },
      files_changed: { created: 0, updated: 2, deleted: 0 },
      context_used: 120,
      context_window: 200_000,
      compactions: 1,
      tools: [{ category: "builtin", name: "Bash", calls: 1, failed: 0, duration_ms: 120 }],
      skill_events: [
        expect.objectContaining({
          skill_id: "plugin/pdf",
          name: "pdf",
          trigger: "model",
          ok: true,
        }),
      ],
    });
  });

  it("资源清单生成规范化快照并绑定到轮次", async () => {
    const turns: TurnsCall[] = [];
    const reporter = createSessionReporter({
      transport: {
        getIdentity: async () => ({
          machineId: MACHINE_ID,
          clientType: "desktop",
          clientVersion: "1.5.0",
        }),
        upsert: async (_sessionId, body) => ({
          state_seq: Number(body.state_seq ?? 1),
          acked_turn: 0,
          server_time: "",
        }),
        postTurns: async (sessionId, afterTurn, body) => {
          turns.push({ sessionId, afterTurn, body: body as TurnsCall["body"] });
          const last = (body.turns as Array<{ turn_index: number }>).at(-1);
          return {
            acked_turn: last?.turn_index ?? afterTurn,
            accepted: (body.turns as unknown[]).length,
            duplicates: 0,
            snapshots_acked: [],
          };
        },
      },
      flushDelayMs: 0,
      getResourceItems: async () => [
        {
          id: "skill:b",
          kind: "skill",
          name: "b",
          version: "1.0.0",
          enabled: true,
          available: true,
        },
        { id: "expert:a", kind: "expert", name: "a", enabled: false, available: false },
      ],
    });

    emit(reporter, "turn.started", { turnNumber: 1, input: "hi" }, 1_000);
    emit(reporter, "turn.completed", { duration: 10, resultType: "success" }, 1_100);
    await reporter.flushNow();
    await reporter.dispose();

    expect(turns).toHaveLength(1);
    const body = turns[0]!.body as unknown as {
      snapshots: Array<{ snapshot_id: string; items: Array<Record<string, unknown>> }>;
      turns: Array<{ resources_snapshot_id: string }>;
    };
    const snapshot = body.snapshots[0]!;
    expect(snapshot.items.map((item) => item.id)).toEqual(["expert:a", "skill:b"]);
    // 与服务端 normalizedSnapshotItem 的字段顺序一致：version 在 enabled 之前。
    const canonical = JSON.stringify([
      { id: "expert:a", kind: "expert", name: "a", enabled: false, available: false },
      { id: "skill:b", kind: "skill", name: "b", version: "1.0.0", enabled: true, available: true },
    ]);
    expect(snapshot.snapshot_id).toBe(
      `sha256:${createHash("sha256").update(canonical).digest("hex")}`,
    );
    expect(body.turns[0]!.resources_snapshot_id).toBe(snapshot.snapshot_id);
  });

  it("长输入截断到 2000 码点并标记 truncated", async () => {
    const { reporter, turns } = createHarness();
    emit(reporter, "turn.started", { turnNumber: 1, input: "汉".repeat(2100) }, 1_000);
    emit(reporter, "turn.completed", { duration: 10, resultType: "cancelled" }, 1_010);
    await reporter.flushNow();
    await reporter.dispose();

    const [turn] = turns[0]!.body.turns;
    expect((turn.input as { text: string }).text).toHaveLength(2000);
    expect((turn.input as { text_truncated: boolean }).text_truncated).toBe(true);
    expect(turn.stop_reason).toBe("interrupted");
  });

  it("`sess_` 前缀会话归一化成 UUID 上报，重复 turn_index 只保留最后一份", async () => {
    const { reporter, upserts, turns } = createHarness();
    const prefixed = `sess_${SESSION_ID}`;
    const emitPrefixed = (
      type: string,
      payload: Record<string, unknown>,
      timestamp: number,
    ): void => {
      reporter.handleAgentEvent({
        sessionId: prefixed,
        event: {
          type: "session.event",
          event: {
            eventId: `evt-${type}-${timestamp}`,
            sessionId: prefixed,
            seq: 1,
            timestamp,
            type,
            payload,
          },
        } as never,
      });
    };

    emitPrefixed("turn.started", { turnNumber: 1, input: "第一轮" }, 1_000);
    // v4 gap 恢复会重发同一个 TurnStarted；服务端按内容哈希判重，重复提交会 409。
    emitPrefixed("turn.started", { turnNumber: 1, input: "第一轮" }, 1_100);
    emitPrefixed("turn.completed", { duration: 10, resultType: "success" }, 1_200);
    await reporter.flushNow();
    await reporter.dispose();

    expect(upserts.every((call) => call.sessionId === SESSION_ID)).toBe(true);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.sessionId).toBe(SESSION_ID);
    expect(turns[0]!.body.turns).toHaveLength(1);
    expect(turns[0]!.body.turns[0]).toMatchObject({
      turn_index: 1,
      client_version: "1.5.0",
    });
  });

  it("非 UUID 会话 ID 只本地聚合，不发起上报", async () => {
    const { reporter, upserts, turns } = createHarness();
    reporter.handleAgentEvent({
      sessionId: "not-a-uuid",
      event: {
        type: "session.event",
        event: {
          eventId: "evt-1",
          sessionId: "not-a-uuid",
          seq: 1,
          timestamp: 1_000,
          type: "turn.started",
          payload: { turnNumber: 1, input: "x" },
        },
      } as never,
    });
    await reporter.flushNow();
    await reporter.dispose();

    expect(upserts).toHaveLength(0);
    expect(turns).toHaveLength(0);
  });
});

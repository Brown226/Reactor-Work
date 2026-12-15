// BotAdminRequested 必须作为**独立协议事件**出去，不能落进 session.updated。
// 为什么这条要钉住：它落在 session.updated 里也能过（payload 是宽松对象），但下游只剩
// 「按 payload 形状猜」这一条路；renderer 侧靠 type 分流，猜错就表现成请求被静默丢弃，
// 工具白等到 60 秒超时——编译和类型都发现不了。
import { describe, expect, it } from "vitest";
import { SessionEventType } from "@zcode/contracts";

import { mapSessionEvent } from "../src/zcode-protocol/session-mapper.js";

function botAdminEvent(payload: unknown) {
  return {
    id: "evt-1",
    sessionId: "sess-1",
    turnId: "turn-1",
    traceId: "trace-1",
    type: SessionEventType.BotAdminRequested,
    timestamp: new Date(1_700_000_000_000),
    sequenceNumber: 7,
    payload,
  } as never;
}

describe("BotAdminRequested 的协议映射", () => {
  const payload = {
    interactionId: "bot-admin:sess-1:call-1",
    request: {
      kind: "botAdmin",
      operation: "create",
      input: { name: "文档" },
      toolCallId: "call-1",
    },
  };

  it("映射成独立的 botAdmin.requested 类型", () => {
    expect(mapSessionEvent(botAdminEvent(payload)).type).toBe("botAdmin.requested");
  });

  it("interactionId 与 request 原样透传（渲染侧要靠它执行与回执）", () => {
    const mapped = mapSessionEvent(botAdminEvent(payload));
    expect(mapped.payload).toMatchObject(payload);
    expect(mapped.sessionId).toBe("sess-1");
    // 时间戳进协议是毫秒数；渲染侧拿它丢弃重放的历史请求。
    expect(mapped.timestamp).toBe(1_700_000_000_000);
  });
});
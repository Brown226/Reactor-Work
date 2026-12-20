import { expect, it } from "vitest";
import { RUN_CODE_TOOL_NAME, SessionEventType, type SessionEvent } from "@zcode/contracts";
import { ConversationTopicPublisher, ProductProjection } from "../src/zcode-protocol-v4/index.js";
import {
  applyConversationDeltas,
  type ConversationSnapshot,
} from "@zcode/shared/zcode-protocol-v4";

it("groups nested run_code child events under the parent tool row in live and snapshot projections", () => {
  const projection = new ProductProjection("session", "epoch");
  const publisher = new ConversationTopicPublisher("session", "epoch");
  let sequence = 0;
  const emit = (type: SessionEvent["type"], payload: unknown) => {
    const event = {
      id: `event-${++sequence}`,
      sessionId: "session",
      turnId: "turn",
      traceId: "trace",
      timestamp: new Date(1700000000000 + sequence),
      sequenceNumber: sequence,
      type,
      payload,
    } as SessionEvent;
    const deltas = projection.applyEvent(event);
    publisher.ingest(event);
    return deltas;
  };
  emit(SessionEventType.SessionCreated, { mode: "build", contextWindow: 200000 });
  emit(SessionEventType.TurnStarted, { turnNumber: 1, input: "run code", messageId: "user" });
  const subscription = publisher.subscribe({
    connectionId: "continuous",
    deliveryProfile: "continuous",
  });
  if (subscription.frame?.payload.kind !== "snapshot") throw new Error("expected initial snapshot");
  let snapshot = subscription.frame.payload.snapshot as ConversationSnapshot;
  const flush = () => {
    const frame = publisher.flush(subscription.ack.subscriptionId);
    if (frame?.payload.kind !== "deltas") throw new Error("expected deltas");
    snapshot = {
      ...applyConversationDeltas(snapshot, frame.payload.deltas),
      seq: frame.toSeq,
    } as ConversationSnapshot;
  };

  const parentId = "call-parent";
  emit(SessionEventType.ToolCallScheduled, {
    toolCallId: parentId,
    toolName: RUN_CODE_TOOL_NAME,
    input: { code: "await tools.Read({})" },
    schedule: { parallelGroups: [[parentId]], executionOrder: [parentId] },
  });
  emit(SessionEventType.ToolCallStarted, { toolCallId: parentId, toolName: RUN_CODE_TOOL_NAME });
  flush();
  expect(
    snapshot.rows.window.find((row) => row.kind === "toolCall" && row.toolCallId === parentId),
  ).toMatchObject({ status: "running" });

  emit(SessionEventType.ToolCallStarted, {
    toolCallId: `${parentId}:rc:1`,
    toolName: "Read",
    parentToolCallId: parentId,
    startedAt: new Date(1700000000004),
  });
  emit(SessionEventType.ToolCallResult, {
    toolCallId: `${parentId}:rc:1`,
    parentToolCallId: parentId,
    result: { success: true, content: "hello child" },
    duration: 12,
  });
  emit(SessionEventType.ToolCallStarted, {
    toolCallId: `${parentId}:rc:2`,
    toolName: "Write",
    parentToolCallId: parentId,
    startedAt: new Date(1700000000006),
  });
  emit(SessionEventType.ToolCallError, {
    toolCallId: `${parentId}:rc:2`,
    parentToolCallId: parentId,
    error: { type: "permission_denied", message: "denied by plan mode" },
  });
  flush();

  const parentRunning = snapshot.rows.window.find(
    (row) => row.kind === "toolCall" && row.toolCallId === parentId,
  );
  expect(parentRunning?.kind).toBe("toolCall");
  if (parentRunning?.kind !== "toolCall") throw new Error("missing parent row");
  expect(parentRunning.childCalls).toMatchObject([
    {
      toolCallId: `${parentId}:rc:1`,
      toolName: "Read",
      status: "success",
      output: { text: "hello child" },
    },
    {
      toolCallId: `${parentId}:rc:2`,
      toolName: "Write",
      status: "error",
      error: { code: "permission_denied", message: "denied by plan mode" },
    },
  ]);

  emit(SessionEventType.ToolCallResult, {
    toolCallId: parentId,
    result: { success: true, content: "result summary" },
    duration: 50,
  });
  flush();
  const parentDone = snapshot.rows.window.find(
    (row) => row.kind === "toolCall" && row.toolCallId === parentId,
  );
  if (parentDone?.kind !== "toolCall") throw new Error("missing parent row");
  expect(parentDone).toMatchObject({
    status: "success",
    output: { text: "result summary" },
  });
  expect(parentDone.childCalls).toHaveLength(2);
  expect(parentDone.childCalls?.map((child) => child.toolName)).toEqual(["Read", "Write"]);
  // Existing non-child tool rows still project normally.
  emit(SessionEventType.ToolCallScheduled, {
    toolCallId: "call-normal",
    toolName: "Read",
    input: { file_path: "/tmp/a" },
    schedule: { parallelGroups: [["call-normal"]], executionOrder: ["call-normal"] },
  });
  emit(SessionEventType.ToolCallStarted, { toolCallId: "call-normal", toolName: "Read" });
  emit(SessionEventType.ToolCallResult, {
    toolCallId: "call-normal",
    result: { success: true, content: "normal" },
    duration: 1,
  });
  const normal = projection
    .getSnapshot()
    .rows.window.find((row) => row.kind === "toolCall" && row.toolCallId === "call-normal");
  expect(normal).toMatchObject({ status: "success" });
  expect(normal?.kind === "toolCall" ? normal.childCalls : undefined).toBeUndefined();
});

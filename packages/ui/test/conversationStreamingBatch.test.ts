import assert from "node:assert/strict";
import test from "node:test";
import {
  hasAcceptedInputProjection,
  isStreamingOnlyDeltaFrame,
} from "../src/v4/conversationProjectionStore.js";
import { optimisticCommandDisplay } from "../src/v4/optimisticCommandDisplay.js";
import { toolCallRowToLegacyNode } from "../src/v4/toolCallRowAdapter.js";

function frame(payload: unknown) {
  return { payload } as never;
}

test("streaming-only delta frames are identified for animation-frame batching", () => {
  assert.equal(
    isStreamingOnlyDeltaFrame(
      frame({
        kind: "deltas",
        deltas: [
          { op: "row.delta", rowId: 1, path: "text", append: "a" },
          { op: "row.delta", rowId: 1, path: "text", append: "b" },
        ],
      }),
    ),
    true,
  );
  assert.equal(
    isStreamingOnlyDeltaFrame(
      frame({
        kind: "deltas",
        deltas: [
          { op: "row.delta", rowId: 1, path: "text", append: "a" },
          { op: "row.upserted", row: { rowId: 2 } },
        ],
      }),
    ),
    false,
  );
  assert.equal(isStreamingOnlyDeltaFrame(frame({ kind: "snapshot", snapshot: {} })), false);
  assert.equal(isStreamingOnlyDeltaFrame(frame({ kind: "deltas", deltas: [] })), false);
});

test("optimistic user display is built from sendText and createSession payloads", () => {
  assert.deepEqual(
    optimisticCommandDisplay("sendText", {
      text: "  hello ",
      attachments: [{}, {}],
    }),
    { text: "hello", attachmentCount: 2 },
  );
  assert.deepEqual(
    optimisticCommandDisplay("createSession", { firstInput: { text: "first task" } }),
    { text: "first task" },
  );
  assert.equal(optimisticCommandDisplay("sendText", { text: "   " }), undefined);
  assert.equal(optimisticCommandDisplay("cancelBackgroundWork", { workId: "x" }), undefined);
  const long = "x".repeat(5_000);
  assert.equal(optimisticCommandDisplay("sendText", { text: long })?.text.length, 4_001);
});

test("run_code childCalls are adapted into grouped legacy child tool calls", () => {
  const node = toolCallRowToLegacyNode({
    rowId: 1,
    turnId: "turn",
    createdAt: 1,
    createdAtSeq: 1,
    kind: "toolCall",
    toolCallId: "tool_parent",
    toolName: "run_code",
    status: "success",
    inputText: '{"code":"await tools.Read({})"}',
    input: { code: "await tools.Read({})" },
    output: { text: "result summary" },
    childCalls: [
      {
        toolCallId: "tool_parent:rc:1",
        toolName: "Read",
        status: "success",
        output: { text: "hello child" },
        startedAt: 2,
        endedAt: 3,
      },
      {
        toolCallId: "tool_parent:rc:2",
        toolName: "Write",
        status: "error",
        error: { code: "permission_denied", message: "denied" },
        startedAt: 4,
        endedAt: 5,
      },
    ],
  } as never);
  assert.equal(node.toolCall.toolName, "run_code");
  assert.equal(node.childToolCalls.length, 2);
  assert.deepEqual(node.childToolCalls[0]?.toolCall, {
    toolId: "tool_parent:rc:1",
    parentToolUseId: "tool_parent",
    toolName: "Read",
    kind: "Read",
    input: undefined,
    status: "completed",
    output: "hello child",
    error: undefined,
    raw: {
      error: undefined,
      rawOutput: "hello child",
      outputTruncated: undefined,
      status: "completed",
      toolCallId: "tool_parent:rc:1",
      toolName: "Read",
      v4Status: "success",
      parentToolUseId: "tool_parent",
    },
    startedAt: 2,
  });
  assert.deepEqual(node.childToolCalls[0]?.childToolCalls, []);
  assert.equal(node.childToolCalls[1]?.toolCall.toolId, "tool_parent:rc:2");
  assert.equal(node.childToolCalls[1]?.toolCall.toolName, "Write");
  assert.equal(node.childToolCalls[1]?.toolCall.status, "failed");
  assert.equal(node.childToolCalls[1]?.toolCall.error, "denied");
});

test("hasAcceptedInputProjection recognizes queue items and user rows by command id", () => {
  const base = { queue: { items: [] }, rows: { window: [] } };
  assert.equal(hasAcceptedInputProjection(base as never, "cmd_1"), false);
  assert.equal(
    hasAcceptedInputProjection(
      { ...base, queue: { items: [{ sourceCommandId: "cmd_1" }] } } as never,
      "cmd_1",
    ),
    true,
  );
  assert.equal(
    hasAcceptedInputProjection(
      {
        ...base,
        rows: { window: [{ kind: "userInput", origin: "realUser", sourceCommandId: "cmd_2" }] },
      } as never,
      "cmd_2",
    ),
    true,
  );
});

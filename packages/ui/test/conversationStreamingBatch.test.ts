import assert from "node:assert/strict";
import test from "node:test";
import {
  hasAcceptedInputProjection,
  isStreamingOnlyDeltaFrame,
} from "../src/v4/conversationProjectionStore.js";
import { optimisticCommandDisplay } from "../src/v4/optimisticCommandDisplay.js";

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

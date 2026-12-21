import { describe, expect, it } from "vitest";
import {
  DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOL_RESULTS,
  maybeLocalMicrocompactMessages,
} from "../src/compact/index.js";

describe("microcompact summary and retention", () => {
  it("keeps the three most recent tool result groups by default", () => {
    expect(DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOL_RESULTS).toBe(3);
    const messages = [];
    for (let index = 0; index < 5; index += 1) {
      messages.push(
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: `call_${index}`, name: "Bash", input: {} }],
        },
        {
          role: "tool",
          content: `result-${index} `.repeat(120),
          toolCallId: `call_${index}`,
          toolName: "Bash",
        },
      );
    }
    const result = maybeLocalMicrocompactMessages({
      config: { enabled: true, minTokenSavings: 1, thresholdTokens: 1 },
      messages,
    });
    expect(result.payload).toMatchObject({
      clearedToolCallIds: ["call_0", "call_1"],
      keptToolCallIds: ["call_2", "call_3", "call_4"],
    });
    expect(String(result.messages[1]?.content)).toContain("tool=Bash");
    expect(String(result.messages[1]?.content)).toContain("originalChars=");
    expect(String(result.messages[9]?.content)).toContain("result-4");
  });

  it("records the persisted artifact path in the cleared summary", () => {
    const persisted =
      "<persisted-output>\nOutput too large (88KB). Full output saved to: /tmp/old-output.log\n\nPreview (first 2KB):\nold\n</persisted-output>";
    const result = maybeLocalMicrocompactMessages({
      config: { enabled: true, keepRecentToolResults: 1, minTokenSavings: 1, thresholdTokens: 1 },
      messages: [
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call_old", name: "Bash", input: {} }],
        },
        {
          role: "tool",
          content: persisted,
          toolCallId: "call_old",
          toolName: "Bash",
        },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call_new", name: "Bash", input: {} }],
        },
        {
          role: "tool",
          content: "latest output ".repeat(80),
          toolCallId: "call_new",
          toolName: "Bash",
        },
      ],
    });
    expect(result.payload?.clearedToolCallIds).toEqual(["call_old"]);
    expect(String(result.messages[1]?.content)).toContain("[Old tool result content cleared]");
    expect(String(result.messages[1]?.content)).toContain("tool=Bash");
    expect(String(result.messages[1]?.content)).toContain("artifact=/tmp/old-output.log");
    expect(String(result.messages[3]?.content)).toContain("latest output");
  });
});

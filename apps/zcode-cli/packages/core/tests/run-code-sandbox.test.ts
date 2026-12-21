import { describe, expect, it } from "vitest";
import { createToolCallId } from "@zcode/contracts";
import { runCodeInWorker } from "../src/tool/run-code/sandbox.js";
import type { ToolExecutionResult } from "../src/tool/types.js";

function successResult(output: unknown): ToolExecutionResult {
  const now = new Date();
  return {
    toolCallId: createToolCallId("child"),
    toolName: "Echo",
    success: true,
    output,
    durationMs: 1,
    startedAt: now,
    completedAt: now,
  };
}

describe("run_code worker sandbox", () => {
  it("strips TypeScript, bridges tool calls, and captures logs", async () => {
    const calls: Array<{ name: string; input: unknown }> = [];
    const output = await runCodeInWorker({
      code: `
        enum Mode { Loud = "loud" }
        const greeting: string = await tools.Echo({ text: "hi" });
        console.log("called", greeting, Mode.Loud);
        return { upper: greeting.toUpperCase(), mode: Mode.Loud };
      `,
      toolNames: ["Echo"],
      parentToolCallId: "parent",
      timeoutMs: 5_000,
      signal: new AbortController().signal,
      callTool: async (name, input) => {
        calls.push({ name, input });
        return successResult("hi");
      },
    });
    expect(output.error).toBeUndefined();
    expect(calls).toEqual([{ name: "Echo", input: { text: "hi" } }]);
    expect(JSON.parse(output.result ?? "null")).toEqual({ upper: "HI", mode: "loud" });
    expect(output.logs).toContain("called hi loud");
    expect(output.childCalls).toHaveLength(1);
    expect(output.childCalls[0]).toMatchObject({ tool: "Echo", success: true });
  });

  it("rejects tools outside the allowed catalog and propagates tool failures", async () => {
    const denied = await runCodeInWorker({
      code: `return await tools.Write({ path: "x" });`,
      toolNames: ["Read"],
      parentToolCallId: "parent-denied",
      timeoutMs: 5_000,
      signal: new AbortController().signal,
      callTool: async () => successResult("never"),
    });
    expect(denied.error?.message).toContain("not available inside run_code");

    const failed = await runCodeInWorker({
      code: `
        try {
          await tools.Read({});
          return "unexpected";
        } catch (error) {
          return "caught:" + error.message;
        }
      `,
      toolNames: ["Read"],
      parentToolCallId: "parent-failed",
      timeoutMs: 5_000,
      signal: new AbortController().signal,
      callTool: async () => ({
        toolCallId: createToolCallId("child"),
        toolName: "Read",
        success: false,
        output: undefined,
        durationMs: 1,
        startedAt: new Date(),
        completedAt: new Date(),
        error: { type: "tool_execution_failed", message: "nope" },
      }),
    });
    expect(failed.error).toBeUndefined();
    expect(failed.result).toBe("caught:nope");
    expect(failed.childCalls[0]?.success).toBe(false);
  });

  it("keeps the sandbox realm separated from worker process globals", async () => {
    const output = await runCodeInWorker({
      code: `
        let escaped = "no";
        try {
          escaped = String(tools.Echo.constructor("return typeof process")());
        } catch (error) {
          escaped = error.name;
        }
        return {
          process: typeof process,
          require: typeof require,
          escaped,
        };
      `,
      toolNames: ["Echo"],
      parentToolCallId: "parent-isolation",
      timeoutMs: 5_000,
      signal: new AbortController().signal,
      callTool: async () => successResult("ok"),
    });
    expect(output.error).toBeUndefined();
    expect(JSON.parse(output.result ?? "null")).toEqual({
      process: "undefined",
      require: "undefined",
      escaped: "EvalError",
    });
  });

  it("terminates runaway code on timeout and abort", async () => {
    const timedOut = await runCodeInWorker({
      code: `await new Promise(() => {});`,
      toolNames: [],
      parentToolCallId: "parent-timeout",
      timeoutMs: 120,
      signal: new AbortController().signal,
      callTool: async () => successResult("never"),
    });
    expect(timedOut.error?.code).toBe("timeout");

    const controller = new AbortController();
    const pending = runCodeInWorker({
      code: `await new Promise(() => {});`,
      toolNames: [],
      parentToolCallId: "parent-abort",
      timeoutMs: 5_000,
      signal: controller.signal,
      callTool: async () => successResult("never"),
    });
    setTimeout(() => controller.abort(), 30);
    const aborted = await pending;
    expect(aborted.error?.code).toBe("aborted");
  });

  it("returns syntax errors instead of throwing from the sandbox", async () => {
    const output = await runCodeInWorker({
      code: `const broken: = ;`,
      toolNames: [],
      parentToolCallId: "parent-syntax",
      timeoutMs: 1_000,
      signal: new AbortController().signal,
      callTool: async () => successResult("never"),
    });
    expect(output.error?.name).toBe("SyntaxError");
    expect(output.childCalls).toEqual([]);
  });
});

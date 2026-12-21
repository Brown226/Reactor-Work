import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  RUN_CODE_TOOL_NAME,
  SessionEventType,
  createSessionId,
  createToolCallId,
} from "@zcode/contracts";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import { MemoryFileSystem } from "./memory-test-utils.js";
import { createTestModelSelection } from "./test-model-selection.js";

const WORKSPACE = resolve("run-code-tool-workspace");
const FILE_A = resolve(WORKSPACE, "a.txt");
const FILE_B = resolve(WORKSPACE, "b.txt");
const FILE_NEW = resolve(WORKSPACE, "new.txt");

function createRuntime(
  options: { mode?: "build" | "plan" | "yolo"; codeModeEnabled?: boolean } = {},
) {
  const fileSystemPort = new MemoryFileSystem({
    [FILE_A]: "hello from run_code\n",
    [FILE_B]: "second file\n",
  });
  const eventStore = createTestSessionEventStore();
  const sessionId = createSessionId(`run-code-${Math.random().toString(36).slice(2)}`);
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      mode: options.mode ?? "build",
      modelSelection: createTestModelSelection("test/model"),
      titleGeneration: { enabled: false },
      workingDirectory: WORKSPACE,
      codeMode: { enabled: options.codeModeEnabled ?? true },
    },
    {
      eventStore,
      fileSystemPort,
      modelFactory: createTestModelFactory({}),
    },
  );
  return { runtime, fileSystemPort, eventStore, sessionId };
}

describe("run_code tool (code mode)", () => {
  it("exposes only run_code with a compact typed catalog when code mode is enabled", () => {
    const { runtime } = createRuntime({ codeModeEnabled: true });
    const tools = runtime.getTools();
    expect(tools.map((tool) => tool.name)).toEqual([RUN_CODE_TOOL_NAME]);
    const description = tools[0]?.description ?? "";
    expect(description).toContain("Read(input:");
    expect(description).toContain("Bash(input:");
    expect(description).toContain("tools.call(name, input)");
    expect(description.length).toBeLessThan(20_000);

    runtime.updateConfig({ codeMode: { enabled: false } });
    const normalTools = runtime.getTools();
    expect(normalTools.some((tool) => tool.name === "Read")).toBe(true);
    expect(normalTools.some((tool) => tool.name === RUN_CODE_TOOL_NAME)).toBe(false);
  });

  it("runs nested calls through the real executor and emits child lifecycle events", async () => {
    const { runtime, eventStore, sessionId } = createRuntime();
    const result = await runtime.getToolExecutor().execute({
      id: createToolCallId("run-code-child-events"),
      name: RUN_CODE_TOOL_NAME,
      input: {
        code: `
          const first: any = await tools.Read({ file_path: ${JSON.stringify(FILE_A)} });
          const second: any = await tools.Read({ file_path: ${JSON.stringify(FILE_B)} });
          console.log("read both");
          return { first, second };
        `,
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    const output = result.output as {
      result?: string;
      logs: string;
      error?: { message: string };
      childCalls: Array<{ tool: string; success: boolean; toolCallId: string }>;
    };
    expect(output.error).toBeUndefined();
    expect(output.logs).toContain("read both");
    expect(output.result).toContain("hello from run_code");
    expect(output.result).toContain("second file");
    expect(output.childCalls).toHaveLength(2);
    expect(output.childCalls.every((call) => call.tool === "Read" && call.success)).toBe(true);
    const events = await eventStore.getEvents(sessionId);
    const parentStarted = events.find(
      (event) =>
        event.type === SessionEventType.ToolCallStarted &&
        String((event.payload as { toolCallId?: string }).toolCallId).includes(
          "run-code-child-events",
        ) &&
        !(event.payload as { parentToolCallId?: string }).parentToolCallId,
    );
    const parentToolCallId = (parentStarted?.payload as { toolCallId?: string } | undefined)
      ?.toolCallId;
    expect(parentToolCallId).toBeDefined();
    const childStarted = events.filter(
      (event) =>
        event.type === SessionEventType.ToolCallStarted &&
        (event.payload as { parentToolCallId?: string }).parentToolCallId === parentToolCallId,
    );
    expect(
      childStarted.map((event) => (event.payload as { toolName?: string }).toolName),
    ).toEqual(["Read", "Read"]);
    const childResults = events.filter(
      (event) =>
        event.type === SessionEventType.ToolCallResult &&
        (event.payload as { parentToolCallId?: string }).parentToolCallId === parentToolCallId,
    );
    expect(childResults).toHaveLength(2);
  });

  it("reuses nested permission checks: Write is denied in plan mode but reads still work", async () => {
    const { runtime, fileSystemPort } = createRuntime({ mode: "plan" });
    const result = await runtime.getToolExecutor().execute({
      id: createToolCallId("run-code-plan-denied"),
      name: RUN_CODE_TOOL_NAME,
      input: {
        code: `
          let deniedMessage = "";
          try {
            await tools.Write({ file_path: ${JSON.stringify(FILE_NEW)}, content: "nope" });
            return "write unexpectedly succeeded";
          } catch (error) {
            deniedMessage = String(error && error.message);
          }
          const read: any = await tools.Read({ file_path: ${JSON.stringify(FILE_A)} });
          return { deniedMessage, read };
        `,
      },
    });
    const output = result.output as {
      result?: string;
      childCalls: Array<{ tool: string; success: boolean; error?: string }>;
    };
    expect(output.childCalls.map((call) => [call.tool, call.success])).toEqual([
      ["Write", false],
      ["Read", true],
    ]);
    expect(output.result).toContain("hello from run_code");
    expect(output.result).not.toContain("write unexpectedly succeeded");
    expect(fileSystemPort.files[FILE_NEW]).toBeUndefined();
  });

  it("returns timeout errors within the per-call budget", async () => {
    const { runtime } = createRuntime();
    const startedAt = Date.now();
    const result = await runtime.getToolExecutor().execute({
      id: createToolCallId("run-code-timeout"),
      name: RUN_CODE_TOOL_NAME,
      input: { code: "await new Promise(() => {});", timeout_ms: 120 },
    });
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    const output = result.output as { error?: { code?: string; message?: string } };
    expect(output.error?.code).toBe("timeout");
    expect(output.error?.message).toContain("timed out");
  });
});

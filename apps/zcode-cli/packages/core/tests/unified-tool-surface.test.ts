import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  createSessionId,
  createToolCallId,
  type ExecutionPort,
  type ExecutionResult,
} from "@zcode/contracts";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import { createTestModelSelection } from "./test-model-selection.js";
import { MemoryFileSystem } from "./memory-test-utils.js";
import { bashToolEntry } from "../src/tool/handlers/bash.js";
import { createToolRegistry } from "../src/tool/registry.js";
import { createToolExecutor } from "../src/tool/executor.js";
import { PermissionService } from "../src/permission/service.js";

const WORKSPACE = resolve("unified-tool-surface-workspace");

function createRuntime(unified: boolean) {
  const fileSystemPort = new MemoryFileSystem({});
  const eventStore = createTestSessionEventStore();
  const sessionId = createSessionId(`unified-${unified ? "on" : "off"}`);
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      mode: "yolo",
      modelSelection: createTestModelSelection("test/model"),
      titleGeneration: { enabled: false },
      workingDirectory: WORKSPACE,
      toolSurface: { unified },
    },
    {
      eventStore,
      fileSystemPort,
      modelFactory: createTestModelFactory({}),
    },
  );
  return { runtime, fileSystemPort, eventStore, sessionId };
}

describe("unified tool surface", () => {
  it("keeps default ZCode tools unchanged when disabled", () => {
    const { runtime } = createRuntime(false);
    const names = runtime.getTools().map((tool) => tool.name);
    expect(names).toContain("Write");
    expect(names).toContain("Edit");
    expect(names).toContain("Bash");
    expect(names).not.toContain("ApplyPatch");
    expect(runtime.getToolRegistry().get("Shell")?.metadata.name).toBe("Bash");
  });

  it("replaces Write/Edit with ApplyPatch and exposes Shell alias when enabled", () => {
    const { runtime } = createRuntime(true);
    const names = runtime.getTools().map((tool) => tool.name);
    expect(names).toContain("ApplyPatch");
    expect(names).toContain("Read");
    expect(names).not.toContain("Write");
    expect(names).not.toContain("Edit");
    expect(runtime.getToolRegistry().get("Shell")?.metadata.name).toBe("Bash");
  });

  it("accepts freeform raw patch text and normalizes aliases through the executor", async () => {
    const { runtime, fileSystemPort, eventStore, sessionId } = createRuntime(true);
    const add = await runtime.getToolExecutor().execute({
      id: createToolCallId("apply-freeform-add"),
      name: "ApplyPatch",
      input: [
        "*** Begin Patch",
        "*** Add File: notes.txt",
        "+hello",
        "+world",
        "*** End Patch",
      ].join("\n"),
    });
    expect(add.error).toBeUndefined();
    expect(add.success).toBe(true);
    expect(fileSystemPort.files[resolve(WORKSPACE, "notes.txt")]).toBe("hello\nworld\n");
    expect((add.output as { summary: string }).summary).toContain("A ");
    expect((add.output as { summary: string }).summary).toContain("notes.txt");

    const update = await runtime.getToolExecutor().execute({
      id: createToolCallId("apply-freeform-update"),
      name: "ApplyPatch",
      input: {
        patch: [
          "*** Begin Patch",
          "*** Update File: notes.txt",
          "@@",
          " hello",
          "-world",
          "+reactor",
          "*** End Patch",
        ].join("\n"),
      },
    });
    expect(update.error).toBeUndefined();
    expect(fileSystemPort.files[resolve(WORKSPACE, "notes.txt")]).toBe("hello\nreactor\n");
    const events = await eventStore.getEvents(sessionId);
    expect(
      events.some(
        (event) =>
          event.type === SessionEventType.ToolCallResult &&
          (event.payload as { toolCallId?: string }).toolCallId === "tool_apply-freeform-update",
      ),
    ).toBe(true);
  });

  it("canonicalizes the Shell alias to the Bash execution path", async () => {
    const run = async (): Promise<ExecutionResult> => ({
      status: "completed",
      exitCode: 0,
      stdout: { text: "ok\n", bytes: 3, truncated: false },
      stderr: { text: "", bytes: 0, truncated: false },
      durationMs: 1,
      timedOut: false,
      cancelled: false,
      startedAt: new Date(),
      completedAt: new Date(),
    });
    const executionPort: ExecutionPort = { run };
    const registry = createToolRegistry();
    registry.register(bashToolEntry);
    const executor = createToolExecutor({
      registry,
      permissionService: new PermissionService(),
      executionPort,
      mode: "yolo",
      emitEvent: async () => {},
      workingDirectory: WORKSPACE,
      sessionId: createSessionId("shell-alias"),
    });
    const result = await executor.execute({
      id: createToolCallId("shell-alias-call"),
      name: "Shell",
      input: { command: "echo ok" },
    });
    expect(result.success).toBe(true);
    expect(result.toolName).toBe("Bash");
    expect(JSON.stringify(result.output)).toContain("ok\\n");
  });
});

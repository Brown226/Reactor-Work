import { describe, expect, it } from "vitest";
import {
  createRootTraceContext,
  createSessionId,
  createToolCallId,
  createTurnId,
  type ToolExecutionContext,
} from "@zcode/contracts";
import { PermissionService, defaultPermissionConfig } from "../src/permission/service.js";
import {
  getKnowledgeKbIds,
  setKnowledgeScope,
} from "../src/runtime/methods/config.js";
import { createToolExecutor } from "../src/tool/executor.js";
import { createToolRegistry } from "../src/tool/registry.js";
import type { ToolEntry } from "../src/tool/types.js";
import type { HookRunner } from "../src/hooks/index.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function probeEntry(handler: ToolEntry["handler"]): ToolEntry {
  return {
    capability: "Observe knowledge scope",
    metadata: {
      name: "KnowledgeScopeProbe",
      description: "Observe the frozen execution scope",
      readOnly: true,
      destructive: false,
      concurrentSafe: true,
      timeoutMs: 1_000,
      maxOutputBytes: 10_000,
      sideEffectScope: "none",
      riskLevel: "low",
      needsApproval: false,
    },
    handler,
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    permission: {
      permission: "knowledgeScopeProbe",
      reason: "probe",
      riskLevel: "low",
      sideEffectScope: "none",
      needsApproval: false,
      patternSources: ["toolName"],
      denyPriority: "never",
    },
    resultBudget: { maxInlineBytes: 10_000, maxModelBytes: 10_000, strategy: "truncate" },
    timeout: { defaultMs: 1_000, maxMs: 1_000, allowCallOverride: false },
    cancellation: { supported: false, cleanup: "none", userVisibleMessage: "n/a" },
    trace: {
      required: true,
      propagateToAdapters: false,
      recordInput: "none",
      recordOutput: "none",
    },
  };
}

describe("runtime knowledge scope", () => {
  it("setter/getter 保留三态并防御外部数组修改", () => {
    const runtime = { config: {} as { knowledgeKbIds?: readonly string[] | null } };
    const input = ["kb-a"];
    setKnowledgeScope.call(runtime as never, input);
    input.push("external");
    expect(getKnowledgeKbIds.call(runtime as never)).toEqual(["kb-a"]);
    const output = getKnowledgeKbIds.call(runtime as never);
    output?.push("getter-mutation");
    expect(getKnowledgeKbIds.call(runtime as never)).toEqual(["kb-a"]);
    setKnowledgeScope.call(runtime as never, []);
    expect(getKnowledgeKbIds.call(runtime as never)).toEqual([]);
    setKnowledgeScope.call(runtime as never, null);
    expect(getKnowledgeKbIds.call(runtime as never)).toBeNull();
  });
});

describe("ToolExecutor knowledgeScope getter", () => {
  it("已创建执行器的新调用读取三态，并冻结在飞调用与数组", async () => {
    const sessionId = createSessionId("knowledge-scope");
    const turnId = createTurnId("knowledge-scope");
    const traceContext = createRootTraceContext({ sessionId, turnId });
    let scope: readonly string[] | null | undefined = ["old"];
    const seen: Array<readonly string[] | null | undefined> = [];
    const firstStarted = deferred<void>();
    const releaseFirst = deferred<void>();
    let hookCalls = 0;
    const hookRunner: HookRunner = {
      async run() {
        hookCalls += 1;
        if (hookCalls === 1) {
          firstStarted.resolve();
          await releaseFirst.promise;
        }
        return { additionalContexts: [] };
      },
    };
    const registry = createToolRegistry();
    registry.register(
      probeEntry(async (_input, context) => {
        seen.push(context?.knowledgeScope);
        return { ok: true };
      }),
    );
    const executor = createToolExecutor({
      registry,
      permissionService: new PermissionService(defaultPermissionConfig),
      emitEvent: async () => {},
      sessionId,
      turnId,
      traceContext,
      knowledgeScope: ["stale-constructor-value"],
      getKnowledgeScope: () => scope,
      hookRunner,
    });

    const first = executor.execute(
      { id: createToolCallId("first"), name: "KnowledgeScopeProbe", input: {} },
      { traceContext },
    );
    await firstStarted.promise;
    scope = [];
    const second = await executor.execute(
      { id: createToolCallId("second"), name: "KnowledgeScopeProbe", input: {} },
      { traceContext },
    );
    expect(second.success).toBe(true);
    // 修改运行时数组不能改写在飞 context 的冻结副本。
    (scope as string[]).push("mutated");
    releaseFirst.resolve();
    expect((await first).success).toBe(true);
    expect(seen).toEqual([[], ["old"]]);

    scope = null;
    await executor.execute(
      { id: createToolCallId("third"), name: "KnowledgeScopeProbe", input: {} },
      { traceContext },
    );
    scope = ["new"];
    await executor.execute(
      { id: createToolCallId("fourth"), name: "KnowledgeScopeProbe", input: {} },
      { traceContext },
    );
    expect(seen).toEqual([[], ["old"], null, ["new"]]);
  });

  it("无 getter 时保留构造 scope 的兼容行为", async () => {
    const sessionId = createSessionId("static-scope");
    const traceContext = createRootTraceContext({ sessionId });
    let observed: ToolExecutionContext["knowledgeScope"];
    const registry = createToolRegistry();
    registry.register(
      probeEntry(async (_input, context) => {
        observed = context?.knowledgeScope;
        return { ok: true };
      }),
    );
    const executor = createToolExecutor({
      registry,
      permissionService: new PermissionService(defaultPermissionConfig),
      emitEvent: async () => {},
      sessionId,
      traceContext,
      knowledgeScope: ["static"],
    });
    await executor.execute(
      { id: createToolCallId("static"), name: "KnowledgeScopeProbe", input: {} },
      { traceContext },
    );
    expect(observed).toEqual(["static"]);
  });
});

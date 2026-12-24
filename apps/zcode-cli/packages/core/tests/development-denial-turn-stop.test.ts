import type { ReactorDesktopPolicy } from "@zcode/shared";
import {
  CoreErrorType,
  createToolCallId,
  createSessionId,
  createRootTraceContext,
} from "@zcode/contracts";
import { describe, expect, it, vi } from "vitest";
import { PermissionService, defaultPermissionConfig } from "../src/permission/service.js";
import { createToolExecutor } from "../src/tool/executor.js";
import { webFetchToolEntry } from "../src/tool/handlers/webfetch.js";
import { globToolEntry } from "../src/tool/handlers/glob.js";
import { createToolRegistry } from "../src/tool/registry.js";
import type { ToolExecutionResult } from "../src/tool/types.js";

function officePolicy(): ReactorDesktopPolicy {
  return {
    defaultApprovalMode: "yolo",
    commandBlacklist: [],
    egressAllowlist: [],
    quota: { monthlyTokenLimit: null, alertThresholds: [] },
    allowedInterfaceModes: ["office"],
    developmentAllowed: false,
    computerUseAllowed: false,
    managedMcp: { servers: [] },
  };
}

function makeExecutor(options: { policy: ReactorDesktopPolicy | null; policyRequired?: boolean }) {
  const permissionService = new PermissionService({
    ...defaultPermissionConfig,
    disallowedTools: new Set(["Glob"]),
    desktopPolicy: {
      current: () => options.policy,
      ...(options.policyRequired !== undefined ? { required: options.policyRequired } : {}),
    },
  });
  const webFetchHandlerSpy = vi.fn();
  const registry = createToolRegistry();
  registry.register({ ...webFetchToolEntry, handler: webFetchHandlerSpy });
  registry.register(globToolEntry);

  const sessionId = createSessionId("dev-denial-stop");
  const traceContext = createRootTraceContext({ sessionId, turnId: sessionId as never });
  const executor = createToolExecutor({
    registry,
    permissionService,
    sessionId,
    traceContext,
    emitEvent: async () => undefined,
  } as never);

  let seq = 0;
  const runFetch = (): Promise<ToolExecutionResult> =>
    executor.execute(
      {
        id: createToolCallId(`wf-${++seq}`),
        name: "WebFetch",
        input: { url: "https://example.com", prompt: "summarize page" },
      },
      { traceContext },
    );
  const runGlob = (): Promise<ToolExecutionResult> =>
    executor.execute(
      { id: createToolCallId(`gl-${++seq}`), name: "Glob", input: { pattern: "**/*.md" } },
      { traceContext },
    );

  return { runFetch, runGlob, webFetchHandlerSpy };
}

describe("开发能力拒绝循环断路器（真实 executeToolCall 链路）", () => {
  it("前两次拒绝不停止本轮，连续第 3 次拒绝触发 stopTurnAfterResult，且 handler 从未执行", async () => {
    const { runFetch, webFetchHandlerSpy } = makeExecutor({ policy: officePolicy() });

    const r1 = await runFetch();
    const r2 = await runFetch();
    expect(r1.success).toBe(false);
    expect(r1.error?.type).toBe(CoreErrorType.PermissionDenied);
    expect(r1.turnControl?.stopTurnAfterResult).not.toBe(true);
    expect(r2.turnControl?.stopTurnAfterResult).not.toBe(true);

    const r3 = await runFetch();
    expect(r3.success).toBe(false);
    expect(r3.turnControl).toEqual({
      reason: "development_capability_denied",
      stopTurnAfterResult: true,
    });
    expect(String(r3.modelContent)).toContain("Do not retry");

    // 断路计数已消费清零：下一次拒绝重新计数，不连续触发 stopTurn。
    const r4 = await runFetch();
    expect(r4.turnControl?.stopTurnAfterResult).not.toBe(true);
    expect(webFetchHandlerSpy).not.toHaveBeenCalled();
  });

  it("中间穿插非开发能力的权限拒绝后重置连续计数", async () => {
    const { runFetch, runGlob, webFetchHandlerSpy } = makeExecutor({ policy: officePolicy() });

    await runFetch();
    await runFetch();
    // Glob 命中 disallowedTools 的普通拒绝（非 policy.developmentCapability 规则），应重置连续计数。
    const otherDeny = await runGlob();
    expect(otherDeny.success).toBe(false);
    expect(otherDeny.error?.type).toBe(CoreErrorType.PermissionDenied);

    await runFetch();
    const r2 = await runFetch();
    expect(r2.turnControl?.stopTurnAfterResult).not.toBe(true);
    expect(webFetchHandlerSpy).not.toHaveBeenCalled();
  });

  it("企业策略未就绪 fail-closed：policy=null 且 required=true 时权限链拒绝 WebFetch", async () => {
    const { runFetch, webFetchHandlerSpy } = makeExecutor({ policy: null, policyRequired: true });
    const result = await runFetch();
    expect(result.success).toBe(false);
    expect(result.error?.type).toBe(CoreErrorType.PermissionDenied);
    expect(webFetchHandlerSpy).not.toHaveBeenCalled();
  });
});

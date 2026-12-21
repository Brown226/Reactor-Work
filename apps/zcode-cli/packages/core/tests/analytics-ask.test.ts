import { describe, expect, it, vi } from "vitest";
import { stageAtLeast } from "@zcode/shared";

import { analyticsAskToolEntry } from "../src/tool/handlers/analytics-ask.js";
import { registerBuiltInTools } from "../src/tool/handlers/index.js";
import { PermissionService } from "../src/permission/service.js";
import { createToolRegistry } from "../src/tool/registry.js";
import type { ToolExecutionContext } from "../src/tool/types.js";

const sampleCard = {
  schemaVersion: "1" as const,
  root: { nodeId: "root", kind: "Stack", children: [] },
};
const sampleResult = {
  queryId: "q-1",
  columns: [
    { name: "区域", type: "text" },
    { name: "销售额", type: "numeric" },
  ],
  rows: [["华东", "150.00"]],
  truncated: false,
  elapsedMs: 12,
  sql: "SELECT region, SUM(amount) FROM orders GROUP BY 1",
  card: sampleCard,
  question: "上个月各区域销售额",
  dataset: { id: "d1", label: "订单", table: "orders" },
};

describe("AnalyticsAsk tool", () => {
  it("is only registered when the host injects analyticsPort", () => {
    const disabled = createToolRegistry();
    registerBuiltInTools(disabled);
    expect(disabled.has("AnalyticsAsk")).toBe(false);
    const enabled = createToolRegistry();
    registerBuiltInTools(enabled, { includeAnalytics: true });
    // 问数工具按 stageAtLeast("1.8") 门控注册，1.5~1.7.5 阶段即使注入端口也不出现。
    expect(enabled.has("AnalyticsAsk")).toBe(stageAtLeast("1.8"));
  });

  it("forwards the trimmed question to the port and returns the card unchanged", async () => {
    const ask = vi.fn(async () => sampleResult);
    const signal = new AbortController().signal;
    const context = {
      sessionId: "session",
      toolCallId: "call",
      traceId: "trace",
      abortSignal: signal,
      traceContext: { traceId: "trace", spanId: "span" },
      analyticsPort: { ask },
    } as unknown as ToolExecutionContext;
    const output = await analyticsAskToolEntry.handler(
      { question: "  上个月各区域销售额  ", datasetId: "d1" },
      context,
    );
    expect(ask).toHaveBeenCalledWith(
      { question: "上个月各区域销售额", datasetId: "d1", sessionId: "session" },
      expect.objectContaining({ signal, trace: context.traceContext }),
    );
    expect((output as { card: unknown }).card).toEqual(sampleCard);
    const content = analyticsAskToolEntry.formatModelContent?.(output);
    expect(String(content)).toContain("queryId=q-1");
    expect(String(content)).toContain("华东");
  });

  it("declares a low-risk read-only permission with no approval", () => {
    const service = new PermissionService();
    const capability = {
      ...analyticsAskToolEntry.metadata,
      permission: analyticsAskToolEntry.permission,
    };
    const decision = service.checkPermission(
      {
        toolName: "AnalyticsAsk",
        input: { question: "上个月销售额" },
        riskLevel: "low",
        mode: "build",
      },
      capability,
    ).decision;
    expect(decision).toBe("allow");
  });

  it("rejects empty questions and fails clearly without a host port", async () => {
    expect(analyticsAskToolEntry.runtimeInputSchema.safeParse({ question: "   " }).success).toBe(
      false,
    );
    const context = {
      sessionId: "session",
      toolCallId: "call",
      traceId: "trace",
      abortSignal: new AbortController().signal,
    } as unknown as ToolExecutionContext;
    await expect(
      analyticsAskToolEntry.handler({ question: "上个月销售额" }, context),
    ).rejects.toThrow();
  });
});

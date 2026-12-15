import type { TraceContext } from "@zcode/contracts";
import { describe, expect, it, vi } from "vitest";
import { zcodeProtocolMessageSchema, zcodeProtocolMethods } from "@zcode/shared";
import { createProtocolAnalyticsPort } from "../src/zcode-protocol/analytics-port.js";
import type { ZCodeProtocolAgentServerContext } from "../src/zcode-protocol/server-types.js";

const result = {
  queryId: "q-1",
  columns: [{ name: "销售额", type: "numeric" }],
  rows: [["150.00"]],
  truncated: false,
  elapsedMs: 8,
  sql: "SELECT SUM(amount) FROM orders",
  card: { schemaVersion: "1", root: { nodeId: "root", kind: "Stack", children: [] } },
  question: "总销售额",
  dataset: { id: "d1", label: "订单", table: "orders" },
};

describe("analytics protocol port", () => {
  it("sends analytics/ask through the host reverse port with trace and respects abort", async () => {
    const requestClient = vi.fn(async (method, params, _schema, options) => {
      expect(
        zcodeProtocolMessageSchema.parse({
          id: "analytics-1",
          method,
          params,
          trace: options.trace,
        }),
      ).toMatchObject({
        method: zcodeProtocolMethods.analyticsAsk,
        trace: { traceId: "trace-analytics" },
      });
      return result;
    });
    const port = createProtocolAnalyticsPort({
      requestClient,
    } as unknown as ZCodeProtocolAgentServerContext);
    const controller = new AbortController();
    const trace = {
      traceId: "trace-analytics",
      spanId: "span-a",
      sessionId: "sess_a",
    } as TraceContext;
    expect(
      await port.ask(
        { question: "总销售额", datasetId: "d1" },
        { signal: controller.signal, trace },
      ),
    ).toEqual(result);
    controller.abort();
    await expect(
      port.ask({ question: "另一个问题" }, { signal: controller.signal }),
    ).rejects.toThrow();
    expect(requestClient).toHaveBeenCalledTimes(1);
  });
});

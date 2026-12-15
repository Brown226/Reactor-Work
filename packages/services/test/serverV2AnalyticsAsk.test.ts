import { describe, expect, it, vi } from "vitest";

import { createServerV2Client } from "../src/reactor-server/serverV2Client.js";

const payload = {
  queryId: "q-1",
  columns: [{ name: "销售额", type: "numeric" }],
  rows: [["150.00"]],
  truncated: false,
  elapsedMs: 9,
  sql: "SELECT SUM(amount) FROM orders",
  plan: { metrics: [{ name: "gmv" }] },
  card: { schemaVersion: "1", root: { nodeId: "root", kind: "Stack", children: [] } },
  question: "上个月销售额",
  dataset: { id: "d1", label: "订单", table: "orders" },
};

describe("serverV2Client analyticsAsk", () => {
  it("posts to /api/v1/analytics/ask with bearer token and sessionId", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = createServerV2Client({
      baseUrl: "http://server.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const result = await client.analyticsAsk("token-1", {
      question: "上个月销售额",
      datasetId: "d1",
      sessionId: "sess-1",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://server.test/api/v1/analytics/ask",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          authorization: "Bearer token-1",
          "content-type": "application/json",
        }),
      }),
    );
    const body = JSON.parse((fetchImpl.mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body).toEqual({ question: "上个月销售额", datasetId: "d1", sessionId: "sess-1" });
    expect(result).toEqual(payload);
  });
});

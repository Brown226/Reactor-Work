import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { startKnowledgeGateway, type KnowledgeGatewayHandle } from "@zcode/server";
import { LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER } from "@zcode/shared";

let handle: KnowledgeGatewayHandle | null = null;
let dataRoot: string | null = null;

async function startGateway(): Promise<KnowledgeGatewayHandle> {
  dataRoot = await mkdtemp(join(tmpdir(), "reactor-kb-gateway-"));
  handle = await startKnowledgeGateway({ dataRoot, token: "test-token" });
  return handle;
}

afterEach(async () => {
  await handle?.close();
  handle = null;
  if (dataRoot) {
    await rm(dataRoot, { recursive: true, force: true });
    dataRoot = null;
  }
});

describe("local knowledge gateway auth", () => {
  it("healthz 不要求 token，便于设置页判断引擎是否启动", async () => {
    const gateway = await startGateway();
    const response = await fetch(`${gateway.baseUrl}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("业务接口缺少 token 返回 401", async () => {
    const gateway = await startGateway();
    const response = await fetch(`${gateway.baseUrl}/api/knowledge/owned/bases`);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("错误 token 返回 401", async () => {
    const gateway = await startGateway();
    const response = await fetch(`${gateway.baseUrl}/api/knowledge/owned/bases`, {
      headers: { [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: "wrong-token" },
    });
    expect(response.status).toBe(401);
  });

  it("CORS 预检允许知识库 token 头", async () => {
    const gateway = await startGateway();
    const response = await fetch(`${gateway.baseUrl}/api/knowledge/owned/bases`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5174",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER,
      },
    });
    expect(response.status).toBeLessThan(400);
    expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:5174");
    expect(response.headers.get("access-control-allow-headers")?.toLowerCase()).toContain(
      LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER,
    );
  });
});

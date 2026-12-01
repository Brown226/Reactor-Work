import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { KnowledgeClient } from "@zcode/services/node";

import { registerKnowledgeExtraRoutes } from "../src/knowledge/routesExtra.js";

let tempDir: string | null = null;

function makeApp(call: KnowledgeClient["call"]): Hono {
  const app = new Hono();
  registerKnowledgeExtraRoutes(app, { call } as unknown as KnowledgeClient);
  return app;
}

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

describe("知识库导出路由", () => {
  it("返回 zip 字节与 UTF-8 文件名，并在读完后删除 sidecar 临时文件", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "kb-export-route-"));
    const zipPath = join(tempDir, "kb.zip");
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    await writeFile(zipPath, bytes);

    const call = vi.fn(async (method: string) => {
      expect(method).toBe("kb.export");
      return { path: zipPath, fileName: "研发 知识库.zip" };
    });
    const response = await makeApp(call).request(
      "/api/knowledge/owned/bases/kb_1/export",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    // 中文与空格必须按 RFC 5987 编码；CORS 已 expose 该头，前端才能取回文件名。
    expect(response.headers.get("content-disposition")).toContain(
      `filename*=UTF-8''${encodeURIComponent("研发 知识库.zip")}`,
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    // 网关读完即删，避免临时 zip 常驻 KB 目录。
    await expect(access(zipPath)).rejects.toThrow();
    expect(call).toHaveBeenCalledWith("kb.export", { kbId: "kb_1" });
  });

  it("sidecar 未返回文件路径时返回 500 EXPORT_FAILED", async () => {
    const response = await makeApp(async () => ({})).request(
      "/api/knowledge/owned/bases/kb_1/export",
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: "EXPORT_FAILED" });
  });
});

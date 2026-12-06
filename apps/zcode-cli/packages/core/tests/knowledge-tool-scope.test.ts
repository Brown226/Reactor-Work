import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { knowledgeToolEntry } from "../src/tool/handlers/knowledge.js";
import type { ToolExecutionContext } from "../src/tool/types.js";

function context(knowledgeScope?: readonly string[]): ToolExecutionContext {
  return { knowledgeScope } as ToolExecutionContext;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function requestUrl(input: RequestInfo | URL): string {
  return String(input);
}

function requestBody(init?: RequestInit): Record<string, unknown> {
  return init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
}

describe("knowledge tool runtime scope", () => {
  beforeEach(() => {
    vi.stubEnv("ZCODE_KNOWLEDGE_GATEWAY_URL", "http://gateway.test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("filters list to the session scope without reading global settings", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.endsWith("/bases")) {
        return jsonResponse({
          bases: [
            { id: "kb_a", name: "A" },
            { id: "kb_b", name: "B" },
          ],
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const output = (await knowledgeToolEntry.handler(
      { action: "list" },
      context(["kb_a"]),
    )) as { bases?: Array<{ id: string }> };

    expect(output.bases?.map((base) => base.id)).toEqual(["kb_a"]);
    expect(fetchMock.mock.calls.some(([url]) => requestUrl(url).includes("/settings"))).toBe(false);
  });

  it("treats an empty session scope as no knowledge access", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const output = (await knowledgeToolEntry.handler(
      { action: "list" },
      context([]),
    )) as { bases?: unknown[]; notice?: string | null };

    expect(output.bases).toEqual([]);
    expect(output.notice).toContain("未勾选任何知识库");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a search for a kbId outside the session scope", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const output = (await knowledgeToolEntry.handler(
      { action: "search", query: "x", kbId: "kb_b" },
      context(["kb_a"]),
    )) as { items?: unknown[]; notice?: string | null };

    expect(output.items).toEqual([]);
    expect(output.notice).toContain("不在本次对话勾选");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes the session scope as kbIds for cross-library search", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.endsWith("/search") && init?.method === "POST") {
        return jsonResponse({ items: [], degraded: false });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await knowledgeToolEntry.handler({ action: "search", query: "x" }, context(["kb_a", "kb_b"]));

    const searchCall = fetchMock.mock.calls.find(([url]) =>
      requestUrl(url as RequestInfo | URL).endsWith("/search"),
    );
    expect(searchCall).toBeDefined();
    expect(requestBody(searchCall?.[1] as RequestInit | undefined).kbIds).toEqual(["kb_a", "kb_b"]);
  });

  it("treats an unbound session as unrestricted without reading global settings", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.endsWith("/bases")) {
        return jsonResponse({
          bases: [
            { id: "kb_a", name: "A" },
            { id: "kb_b", name: "B" },
          ],
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const output = (await knowledgeToolEntry.handler({ action: "list" }, context())) as {
      bases?: Array<{ id: string }>;
    };

    // 2026-12-06：设置页的全局 Agent 范围已删除，未绑定 = 不限制（全部库）。
    expect(output.bases?.map((base) => base.id)).toEqual(["kb_a", "kb_b"]);
    expect(fetchMock.mock.calls.some(([url]) => requestUrl(url).includes("/settings"))).toBe(false);
  });

  it("adds a clickable citation markdown to search hits", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = requestUrl(input);
      if (url.endsWith("/search")) {
        return jsonResponse({
          items: [
            {
              chunkId: "chk_1",
              docId: "doc_1",
              kbId: "kb_a",
              title: "测试文档",
              fileName: "test.md",
              content: "规范原文",
              source: "keyword",
            },
          ],
          degraded: false,
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const output = (await knowledgeToolEntry.handler(
      { action: "search", query: "规范" },
      context(["kb_a"]),
    )) as { items?: Array<{ citationMarkdown: string }> };

    expect(output.items?.[0]?.citationMarkdown).toContain(
      "https://reactor.invalid/knowledge-cite?kb=kb_a&doc=doc_1&chunk=chk_1",
    );
    expect(output.items?.[0]?.citationMarkdown).toContain("测试文档");
  });
});

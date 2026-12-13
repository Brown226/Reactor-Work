/**
 * 知识库 HTTP 网关 —— 文件夹 / Wiki / 图谱 / 同步 / 活动 / 设置 部分。
 *
 * ## 为什么拆成两个文件
 *
 * `routes.ts` 负责「库 + 文档 + 检索」这条主链（也是 P0 最先跑通的部分），
 * 本文件负责其余全部能力。合在一个文件会超过 800 行上限（见根 .oxlintrc.json），
 * 且两块的生命周期不同：主链在 P0 就稳定了，这部分是整包移植 EvoFlow 后
 * 才补上的（spec §18）。
 *
 * ## 契约来源
 *
 * 前端 `packages/ui/src/knowledge/kb-api.ts` 的 23 个桩方法，逐个对应
 * sidecar 的 `owned.owned_api.REGISTRY`。方法名与 EvoFlow 前端原有约定一致，
 * 所以前端调用点一行都不用改。
 */
import { readFile } from "node:fs/promises";
import type { Context } from "hono";
import type { Hono } from "hono";

import { formatLogPrefix } from "@zcode/shared";
import { type KnowledgeClient, KnowledgeRpcCallError, KnowledgeUnavailableError } from "@zcode/services/node";

const logError = (...args: unknown[]) =>
  console.error(formatLogPrefix("zcode-server:knowledge-extra", process.pid), ...args);

function statusForCode(code: string): 400 | 404 | 409 | 501 {
  switch (code) {
    case "KB_NOT_FOUND":
    case "FILE_NOT_FOUND":
    case "DOC_NOT_FOUND":
    case "ASSET_NOT_FOUND":
    case "JOB_NOT_FOUND":
    case "PAGE_NOT_FOUND":
      return 404;
    case "INVALID_MODE":
    case "INVALID_PARAM":
    case "INVALID_PATH":
    case "MISSING_PARAM":
    case "MISSING_KB_ID":
      return 400;
    case "UNKNOWN_METHOD":
    case "NOT_IMPLEMENTED":
      return 501;
    default:
      return 400;
  }
}

function gatewayError(c: Context, error: unknown): Response {
  if (error instanceof KnowledgeRpcCallError) {
    return c.json({ error: error.message, code: error.code }, statusForCode(error.code));
  }
  if (error instanceof KnowledgeUnavailableError) {
    return c.json({ error: error.message, code: "KNOWLEDGE_UNAVAILABLE" }, 503);
  }
  logError("知识库网关未预期错误", error);
  return c.json({ error: "知识库服务内部错误", code: "INTERNAL" }, 500);
}

/** 统一的「解析 JSON body → 调 RPC → 返回结果」包装。 */
async function handle(
  c: Context,
  client: KnowledgeClient,
  method: string,
  buildParams: () => Promise<Record<string, unknown>> | Record<string, unknown>,
): Promise<Response> {
  try {
    const params = await buildParams();
    const result = await client.call(method, params);
    return c.json(result as Record<string, unknown>);
  } catch (error) {
    return gatewayError(c, error);
  }
}

/** 从 query string 收集翻页 / 过滤参数。 */
function queryParams(c: Context, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = c.req.query(key);
    if (value !== undefined && value !== "") {
      out[key] = value;
    }
  }
  return out;
}

export function registerKnowledgeExtraRoutes(app: Hono, client: KnowledgeClient): void {
  // ── 文件夹 ────────────────────────────────────────────────────────────
  app.get("/api/knowledge/owned/bases/:kbId/folders", async (c) =>
    handle(c, client, "kb.folder.list", () => ({ kbId: c.req.param("kbId") })),
  );

  app.post("/api/knowledge/owned/bases/:kbId/folders", async (c) =>
    handle(c, client, "kb.folder.create", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      // 前端的 createOwnedKnowledgeFolder(kbId, { parentPath, path }) 里
      // path 是「名字」，parentPath 是父目录 —— 要拼成完整路径再传给 sidecar。
      const parent = String(body.parentPath ?? "").trim().replace(/^\/+|\/+$/g, "");
      const leaf = String(body.path ?? body.name ?? "").trim();
      const fullPath = parent && leaf ? `${parent}/${leaf}` : leaf;
      return { kbId: c.req.param("kbId"), path: fullPath };
    }),
  );

  app.patch("/api/knowledge/owned/bases/:kbId/folders", async (c) =>
    handle(c, client, "kb.folder.rename", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      return {
        kbId: c.req.param("kbId"),
        path: body.fromPath,
        newPath: body.toPath,
      };
    }),
  );

  app.post("/api/knowledge/owned/bases/:kbId/folders/move", async (c) =>
    handle(c, client, "kb.folder.move", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      return {
        kbId: c.req.param("kbId"),
        fromPath: body.fromPath,
        parentPath: body.parentPath ?? "",
      };
    }),
  );

  app.delete("/api/knowledge/owned/bases/:kbId/folders", async (c) =>
    handle(c, client, "kb.folder.delete", () => ({
      kbId: c.req.param("kbId"),
      path: c.req.query("path") ?? "",
      mode: c.req.query("mode") ?? "move_up",
    })),
  );

  // ── 文档移动 ──────────────────────────────────────────────────────────
  app.post("/api/knowledge/owned/documents/:docId/move", async (c) =>
    handle(c, client, "kb.doc.move", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      return {
        docId: c.req.param("docId"),
        folderPath: body.folderPath ?? "",
        beforeDocId: body.beforeDocId,
        sortOrder: body.sortOrder,
      };
    }),
  );

  // ── 同步 / 导入 ───────────────────────────────────────────────────────
  app.post("/api/knowledge/owned/bases/:kbId/sync/preview", async (c) =>
    handle(c, client, "kb.sync.preview", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      return { kbId: c.req.param("kbId"), root: body.path ?? body.root };
    }),
  );

  app.post("/api/knowledge/owned/bases/:kbId/sync/preview-resync", async (c) =>
    handle(c, client, "kb.sync.previewResync", () => ({ kbId: c.req.param("kbId") })),
  );

  app.post("/api/knowledge/owned/bases/:kbId/sync/import", async (c) =>
    handle(c, client, "kb.sync.import", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      return {
        kbId: c.req.param("kbId"),
        sourcePath: body.path ?? body.sourcePath,
        pruneMissing: body.pruneMissing,
        folderPrefix: body.folderPrefix,
      };
    }),
  );

  app.post("/api/knowledge/owned/bases/:kbId/sync/resync", async (c) =>
    handle(c, client, "kb.sync.resync", async () => {
      const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
      return { kbId: c.req.param("kbId"), pruneMissing: body.pruneMissing };
    }),
  );

  // ── 手动文档 ──────────────────────────────────────────────────────────
  app.post("/api/knowledge/owned/bases/:kbId/manual", async (c) =>
    handle(c, client, "kb.createManual", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      return {
        kbId: c.req.param("kbId"),
        title: body.title,
        content: body.content,
        folderPath: body.folderPath ?? "",
      };
    }),
  );

  // ── Wiki ──────────────────────────────────────────────────────────────
  app.get("/api/knowledge/owned/bases/:kbId/wiki", async (c) =>
    handle(c, client, "kb.wiki.list", () => ({
      kbId: c.req.param("kbId"),
      ...queryParams(c, ["pageType"]),
    })),
  );

  app.get("/api/knowledge/owned/bases/:kbId/wiki/graph", async (c) =>
    handle(c, client, "kb.wiki.graph", () => ({ kbId: c.req.param("kbId") })),
  );

  app.post("/api/knowledge/owned/bases/:kbId/wiki/rebuild", async (c) =>
    handle(c, client, "kb.wiki.rebuild", () => ({ kbId: c.req.param("kbId") })),
  );

  app.get("/api/knowledge/owned/bases/:kbId/wiki/:slug", async (c) =>
    handle(c, client, "kb.wiki.get", () => ({
      kbId: c.req.param("kbId"),
      slug: decodeURIComponent(c.req.param("slug")),
    })),
  );

  app.put("/api/knowledge/owned/bases/:kbId/wiki/:slug", async (c) =>
    handle(c, client, "kb.wiki.update", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      return {
        kbId: c.req.param("kbId"),
        slug: decodeURIComponent(c.req.param("slug")),
        title: body.title,
        bodyMd: body.bodyMd ?? "",
        pageType: body.pageType,
      };
    }),
  );

  // ── Wiki 版本历史（M3）────────────────────────────────────────────────
  app.get("/api/knowledge/owned/bases/:kbId/wiki/:slug/revisions", async (c) =>
    handle(c, client, "kb.wiki.revisions", () => ({
      kbId: c.req.param("kbId"),
      slug: decodeURIComponent(c.req.param("slug")),
      ...queryParams(c, ["limit"]),
    })),
  );

  app.get("/api/knowledge/owned/bases/:kbId/wiki/:slug/revisions/:version", async (c) =>
    handle(c, client, "kb.wiki.revision", () => ({
      kbId: c.req.param("kbId"),
      slug: decodeURIComponent(c.req.param("slug")),
      version: Number(c.req.param("version") || 0),
    })),
  );

  app.post("/api/knowledge/owned/bases/:kbId/wiki/:slug/revert", async (c) =>
    handle(c, client, "kb.wiki.revert", async () => {
      const body = await c.req
        .json<Record<string, unknown>>()
        .catch(() => ({}) as Record<string, unknown>);
      return {
        kbId: c.req.param("kbId"),
        slug: decodeURIComponent(c.req.param("slug")),
        version: Number(body.version || 0),
      };
    }),
  );

  app.post("/api/knowledge/owned/bases/:kbId/wiki/:slug/merge", async (c) =>
    handle(c, client, "kb.wiki.merge", async () => {
      const body = await c.req
        .json<Record<string, unknown>>()
        .catch(() => ({}) as Record<string, unknown>);
      return {
        kbId: c.req.param("kbId"),
        slug: decodeURIComponent(c.req.param("slug")),
        sourceSlugs: Array.isArray(body.sourceSlugs) ? body.sourceSlugs : [],
      };
    }),
  );

  // ── 知识图谱 ──────────────────────────────────────────────────────────
  app.get("/api/knowledge/owned/bases/:kbId/kg", async (c) =>
    handle(c, client, "kb.kg.graph", () => ({
      kbId: c.req.param("kbId"),
      center: c.req.query("center"),
      limit: c.req.query("limit"),
    })),
  );

  app.get("/api/knowledge/owned/bases/:kbId/kg/stats", async (c) =>
    handle(c, client, "kb.kg.stats", () => ({ kbId: c.req.param("kbId") })),
  );

  // 抽取实体关系（图谱 G2）。原先 UI 点「抽取实体」打的是 /reindex，
  // 那只是重建向量索引，实体图永远是空的。
  app.post("/api/knowledge/owned/bases/:kbId/kg/extract", async (c) =>
    handle(c, client, "kb.kg.extract", async () => {
      // catch 的返回值必须显式标注类型：否则推断成 `{}`，与 json<T> 的 T 组成联合，
      // 后续 body.docId 在空对象那一支上不可访问（TS2339）。
      const body = await c.req
        .json<Record<string, unknown>>()
        .catch((): Record<string, unknown> => ({}));
      return {
        kbId: c.req.param("kbId"),
        ...(typeof body.docId === "string" ? { docId: body.docId } : {}),
        ...(body.heuristicOnly === true ? { heuristicOnly: true } : {}),
      };
    }),
  );

  app.get("/api/knowledge/owned/bases/:kbId/kg/nodes", async (c) =>
    handle(c, client, "kb.kg.nodes", () => ({
      kbId: c.req.param("kbId"),
      limit: c.req.query("limit"),
    })),
  );

  app.get("/api/knowledge/owned/bases/:kbId/doc-graph", async (c) =>
    handle(c, client, "kb.docGraph", () => ({
      kbId: c.req.param("kbId"),
      centerDocId: c.req.query("center"),
      depth: c.req.query("depth"),
    })),
  );

  // ── 实体图（GraphRAG，2026-12-13）──────────────────────────────────────
  // 与上面的 kg.* 是两套：kg 只画三元组，graph.* 按归一化实体合并、带类型与
  // 证据分块，前端实体图画布吃这一套。
  app.get("/api/knowledge/owned/bases/:kbId/graph", async (c) =>
    handle(c, client, "kb.graph.view", () => ({
      kbId: c.req.param("kbId"),
      q: c.req.query("q"),
      limit: c.req.query("limit"),
    })),
  );

  app.get("/api/knowledge/owned/bases/:kbId/graph/stats", async (c) =>
    handle(c, client, "kb.graph.stats", () => ({ kbId: c.req.param("kbId") })),
  );

  app.get("/api/knowledge/owned/bases/:kbId/graph/entity", async (c) =>
    handle(c, client, "kb.graph.entity", () => ({
      kbId: c.req.param("kbId"),
      key: c.req.query("key"),
    })),
  );

  app.post("/api/knowledge/owned/bases/:kbId/graph/extract", async (c) =>
    handle(c, client, "kb.graph.extract", async () => {
      const body = await c.req
        .json<Record<string, unknown>>()
        .catch((): Record<string, unknown> => ({}));
      return {
        kbId: c.req.param("kbId"),
        ...(typeof body.docId === "string" ? { docId: body.docId } : {}),
      };
    }),
  );

  app.get("/api/knowledge/owned/documents/:docId/links", async (c) =>
    handle(c, client, "kb.docLinks", () => ({ docId: c.req.param("docId") })),
  );

  // ── 标签 / 活动 / 统计 ────────────────────────────────────────────────
  app.get("/api/knowledge/owned/bases/:kbId/tags", async (c) =>
    handle(c, client, "kb.listTags", () => ({ kbId: c.req.param("kbId") })),
  );

  app.get("/api/knowledge/owned/bases/:kbId/activities", async (c) =>
    handle(c, client, "kb.listActivities", () => ({
      kbId: c.req.param("kbId"),
      ...queryParams(c, ["limit", "before"]),
    })),
  );

  app.get("/api/knowledge/owned/bases/:kbId/stats", async (c) =>
    handle(c, client, "kb.stats", () => ({ kbId: c.req.param("kbId") })),
  );

  app.get("/api/knowledge/owned/bases/:kbId/job-stats", async (c) =>
    handle(c, client, "kb.jobStats", () => ({ kbId: c.req.param("kbId") })),
  );

  // ── 摘要 ──────────────────────────────────────────────────────────────
  app.post("/api/knowledge/owned/documents/:docId/summary", async (c) =>
    handle(c, client, "kb.summary", async () => {
      const body = await c.req
        .json<Record<string, unknown>>()
        .catch(() => ({}) as Record<string, unknown>);
      return { docId: c.req.param("docId"), force: body.force };
    }),
  );

  // ── 模型 ──────────────────────────────────────────────────────────────
  // 知识库可用的模型。数据源是 sidecar：embedding / rerank 来自 Host 下发的
  // 企业服务端目录，chat 另含本地供应商（由渲染层经 PUT 注入）。
  app.get("/api/knowledge/owned/models", async (c) =>
    handle(c, client, "kb.models", () => ({})),
  );

  // 测试一个模型端点是否可用（设置页「测试连接」）。
  // 接受表单当前值而非读注册表：用户要在保存前就知道端点/密钥/维度对不对。
  app.post("/api/knowledge/owned/models/probe", async (c) =>
    handle(c, client, "kb.models.probe", async () => {
      /*
       * 真实探测：早先这里 `return body` 把请求体原样返回，所以设置页的「测试连接」
       * 永远是"成功"——哪怕 Base URL 打不通、模型名写错、Key 无效。
       * 现在按类型各打一发最小请求：embedding 探 /embeddings 取实际维度（顺带校验
       * 用户填的维度对不对），rerank 探 /rerank 看有没有返回打分结果。
       */
      const body = await c.req.json<Record<string, unknown>>();
      const kind = String(body.kind ?? "embedding").trim().toLowerCase();
      const baseUrl = String(body.baseUrl ?? "").trim().replace(/\/+$/, "");
      const apiKey = String(body.apiKey ?? "").trim();
      const model = String(body.model ?? "").trim();
      if (!baseUrl || !model) {
        return { ok: false, detail: "缺少 Base URL 或模型 ID" };
      }
      const startedAt = Date.now();
      const target = kind === "rerank" ? `${baseUrl}/rerank` : `${baseUrl}/embeddings`;
      const requestBody =
        kind === "rerank" ? { model, query: "ping", documents: ["ping"] } : { model, input: "ping" };
      try {
        const response = await fetch(target, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(20_000),
        });
        const latencyMs = Date.now() - startedAt;
        if (!response.ok) {
          const text = await response.text().catch(() => "");
          return { ok: false, latencyMs, detail: `HTTP ${response.status} ${text.slice(0, 200)}` };
        }
        const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        if (kind === "rerank") {
          const results = Array.isArray(payload?.results) ? payload.results : [];
          return { ok: true, latencyMs, resultCount: results.length };
        }
        const data = Array.isArray(payload?.data) ? payload.data : [];
        const first = data[0] as { embedding?: unknown } | undefined;
        const dimension = Array.isArray(first?.embedding) ? first.embedding.length : undefined;
        const declared = typeof body.dimension === "number" ? body.dimension : undefined;
        return {
          ok: true,
          latencyMs,
          ...(dimension ? { dimension } : {}),
          ...(dimension && declared && dimension !== declared
            ? { warning: `实际维度 ${dimension} 与填写的 ${declared} 不一致` }
            : {}),
        };
      } catch (error) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          detail: String((error as Error)?.message ?? error),
        };
      }
    }),
  );

  // 本地供应商的聊天模型注入。渲染层读自己的 provider 配置后送来，
  // sidecar 与 Host 目录分开存放，`kb.models` 合并返回。
  app.put("/api/knowledge/owned/chat-models", async (c) =>
    handle(c, client, "kb.chatModels.set", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      return { models: body.models };
    }),
  );

  // 本地手工配置的向量/重排序模型不走 HTTP：条目含 API Key，存在主进程的
  // 加密凭据库（LOCAL_KNOWLEDGE_MODELS_CREDENTIAL_KEY），由 Host 在投影模型时
  // 随 kb.models.set 一起下发，避免密钥经过本地网关与 sidecar 的明文存储。

  // ── 设置 ──────────────────────────────────────────────────────────────
  // 知识库设置是全局的（不挂在某个 kbId 下）：默认向量模型、对话模型、
  // 新建库是否默认开摘要、以及「自建库 / 内置库」的主次。
  app.get("/api/knowledge/owned/settings", async (c) =>
    handle(c, client, "kb.settings.get", () => ({})),
  );

  app.put("/api/knowledge/owned/settings", async (c) =>
    handle(c, client, "kb.settings.set", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      return body;
    }),
  );

  // ── 分块 ──────────────────────────────────────────────────────────────
  app.get("/api/knowledge/owned/documents/:docId/chunks", async (c) =>
    handle(c, client, "kb.listChunks", () => ({ docId: c.req.param("docId") })),
  );

  // ── 文档标签 ──────────────────────────────────────────────────────────
  // 标签与正文/frontmatter 分开存（tags_json）；这里只替换标签，不重索引正文。
  app.put("/api/knowledge/owned/documents/:docId/tags", async (c) =>
    handle(c, client, "kb.setDocTags", async () => {
      const body = await c.req.json<Record<string, unknown>>();
      return {
        docId: c.req.param("docId"),
        tags: Array.isArray(body.tags) ? body.tags : [],
      };
    }),
  );

  // ── 重建索引 / 重试解析 ───────────────────────────────────────────────
  // EvoFlow 的「重建索引」按钮和文档失败行的「重试」都走这里。
  // 分块参数改完后「重建全部知识库」；必须放在 /bases/:kbId/... 之前注册，
  // 避免被参数路由吃掉。
  app.post("/api/knowledge/owned/bases/reindex-all", async (c) =>
    handle(c, client, "kb.reindexAll", () => ({})),
  );

  app.post("/api/knowledge/owned/bases/:kbId/reindex", async (c) =>
    handle(c, client, "kb.reindex", async () => {
      const body = await c.req
        .json<Record<string, unknown>>()
        .catch(() => ({}) as Record<string, unknown>);
      return {
        kbId: c.req.param("kbId"),
        force: body.force === true,
        ...(typeof body.embeddingModelRef === "string"
          ? { embeddingModelRef: body.embeddingModelRef }
          : {}),
      };
    }),
  );

  app.post("/api/knowledge/owned/bases/:kbId/documents/:docId/retry", async (c) =>
    handle(c, client, "kb.retryDoc", () => ({
      kbId: c.req.param("kbId"),
      docId: c.req.param("docId"),
    })),
  );

  // ── 原件下载（PDF / 图片预览）──────────────────────────────────────────
  // sidecar 只返回解析后的绝对路径与 mediaType；由网关读字节并带上
  // 正确的 Content-Type，前端才能把 PDF 直接塞进 <iframe> / <object>。
  app.get("/api/knowledge/owned/documents/:docId/file", async (c) => {
    try {
      const { file } = (await client.call("kb.docFile", {
        docId: c.req.param("docId"),
      })) as {
        file?: { path?: string; mediaType?: string; fileName?: string };
      };
      if (!file?.path) {
        return c.json({ error: "文档或原始文件不存在", code: "DOC_NOT_FOUND" }, 404);
      }
      const bytes = await readFile(file.path);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "Content-Type": file.mediaType || "application/octet-stream",
          "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.fileName || "file")}`,
          "Cache-Control": "no-store",
        },
      });
    } catch (error) {
      return gatewayError(c, error);
    }
  });

  // ── 知识库图片资产 ────────────────────────────────────────────────────
  // 正文里的图片在入库时被抽到 kb_assets，Markdown 引用
  // `/api/knowledge/owned/assets/<id>`。sidecar 以 base64 回传（单图上限 10MB），
  // 网关解码后按图片 MIME 返回。
  app.get("/api/knowledge/owned/assets/:assetId", async (c) => {
    try {
      const { asset } = (await client.call("kb.asset", {
        assetId: c.req.param("assetId"),
      })) as {
        asset?: { base64?: string; mediaType?: string };
      };
      if (!asset?.base64) {
        return c.json({ error: "资产不存在", code: "ASSET_NOT_FOUND" }, 404);
      }
      return new Response(new Uint8Array(Buffer.from(asset.base64, "base64")), {
        status: 200,
        headers: {
          "Content-Type": asset.mediaType || "application/octet-stream",
          "Cache-Control": "private, max-age=3600",
        },
      });
    } catch (error) {
      return gatewayError(c, error);
    }
  });
}

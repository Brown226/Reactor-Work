/**
 * 知识库前端适配层。
 *
 * ## 为什么有这一层
 *
 * EvoFlow 的知识库 UI（`knowledge-owned.jsx` 等约 11,000 行）原本 import
 * `../lib/tauri-api.js`，用它的 `api.*` 对象访问后端。EvoFlow 的 `tauri-api`
 * 本身是双模式（桌面 Tauri invoke / Web `gatewayProxy` 即普通 HTTP），
 * 我们只实现了 Web 那一半的网关（`packages/server/src/knowledge/routes.ts`）。
 *
 * 所以这里提供一个**同形状的 `api` 对象**，方法名与 EvoFlow 完全一致，
 * 内部走我们的 HTTP 网关。UI 代码的 `import { api } from "../lib/tauri-api.js"`
 * 改成 `import { api } from "./kb-api.js"` 即可，其余不动。
 *
 * ## 纪律
 *
 * - 本文件只做「方法名 → HTTP 请求」的映射，**不放业务逻辑**。
 * - 后端未实现的能力返回明确 rejected promise（UI 已有 try/catch 兜底），
 *   不伪造空成功 —— 那会让 UI 显示「0 个文档」而用户以为传成功了。
 * - 新增后端能力时只改这张表，不碰 UI。
 */
import { LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER } from "@zcode/shared";

import { logger } from "../logger.js";

const log = logger.warn.bind(logger);

/**
 * 网关地址与访问凭据。
 *
 * - **桌面端**：main 进程启动的本地网关只监听 127.0.0.1，并校验每次启动随机
 *   生成的 token（见 `packages/server/src/knowledge/standalone.ts`）。地址与 token
 *   只能在运行时从主进程取，因此由宿主组件（`KnowledgeView.tsx`）注入一个
 *   resolver；首次成功获取后缓存。
 * - **Web**：没有本地引擎，resolver 返回 null，退回同源相对路径。
 *
 * 不再依赖 preload 全局变量：旧实现只在 load 时读一次 URL，无法带 token，
 * 也无法处理「网关比渲染进程晚就绪」。
 */
const API_PREFIX = "/api/knowledge/owned";

type GatewayAuth = { url: string; token: string };
type GatewayAuthResolver = () => Promise<GatewayAuth | null>;

let authResolver: GatewayAuthResolver | null = null;
let cachedAuth: GatewayAuth | null = null;

export function setKnowledgeGatewayAuthResolver(resolver: GatewayAuthResolver | null): void {
  authResolver = resolver;
  cachedAuth = null;
}

async function resolveAuth(): Promise<GatewayAuth | null> {
  if (cachedAuth) return cachedAuth;
  if (!authResolver) return null;
  try {
    const auth = await authResolver();
    if (auth?.url && auth?.token) {
      cachedAuth = auth;
      return auth;
    }
  } catch (error) {
    log("读取本地知识库网关凭据失败", error);
  }
  return null;
}

async function resolveBaseUrl(): Promise<string> {
  const auth = await resolveAuth();
  const origin = auth?.url?.trim().replace(/\/+$/, "") ?? "";
  return `${origin}${API_PREFIX}`;
}

/** 需要认证的请求头；Web 端没有 token，保留同源请求。 */
async function gatewayHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const auth = await resolveAuth();
  return {
    ...extra,
    ...(auth?.token ? { [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token } : {}),
  };
}

/**
 * 宿主能力桥。
 *
 * EvoFlow 页面在 Tauri 下用 `plugin-dialog` 选目录、用 Tauri shell 打开目录。
 * Reactor 把这两件事放在 `IPlatformService`（Electron main 的 IPC）里，但页面
 * 本身拿不到 React 的 platform context，所以由宿主组件（`KnowledgeView.tsx`）
 * 注入两个纯函数。
 */
export interface KnowledgeHostBridge {
  selectDirectory?(): Promise<string | null>;
  revealPath?(path: string): Promise<{ success: boolean; error?: string }>;
}

let hostBridge: KnowledgeHostBridge = {};

export function setKnowledgeHostBridge(bridge: KnowledgeHostBridge | null): void {
  hostBridge = bridge ?? {};
}

export function hasKnowledgeDirectoryPicker(): boolean {
  return typeof hostBridge.selectDirectory === "function";
}

/** 返回选中的绝对路径；用户取消或宿主不支持时返回 null。 */
export async function selectKnowledgeDirectory(): Promise<string | null> {
  const pick = hostBridge.selectDirectory;
  if (!pick) return null;
  const path = await pick();
  return typeof path === "string" && path.trim() ? path.trim() : null;
}

/** 向量模型选项（与 EvoFlow `collectEmbeddingModelOptions` 消费的形状一致）。 */
export interface KnowledgeModelOption {
  name: string;
  display_name?: string;
  model?: string;
  supportsChat?: boolean;
  dimension?: number;
}

/**
 * 补一个可读的展示名。
 *
 * 企业服务端的下发标识是 `模型名@模型ID`（用于区分同名模型），直接展示会露出
 * 一长串 UUID。这里只在缺 display_name 时把 @ 之后的部分去掉，`name` 本身
 * 保持完整——它同时是写回 sidecar 的主键，不能改。
 */
function withReadableDisplayName(option: KnowledgeModelOption): KnowledgeModelOption {
  if (option.display_name?.trim()) return option;
  const at = option.name.lastIndexOf("@");
  const readable = at > 0 ? option.name.slice(0, at).trim() : "";
  return readable ? { ...option, display_name: readable } : option;
}

async function request<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const base = await resolveBaseUrl();
  // 2026-12-13 线上事故：侧车被建图任务占满时 RPC 会长时间不返回，页面就永久停在
  // 「加载中…」。所有知识库请求统一加 25s 超时，超时抛可读错误，让界面能提示并重试，
  // 而不是无声地转圈。
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: await gatewayHeaders(body === undefined ? {} : { "Content-Type": "application/json" }),
      // GET 不能有 body 字段（哪怕 undefined）；只在有 body 时加。
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
  } catch (err) {
    const aborted = (err as { name?: string })?.name === "AbortError";
    throw new Error(
      aborted
        ? "知识库响应超时（25s）：后台可能正在建索引/建图，稍后重试"
        : (err as Error)?.message || "知识库请求失败",
    );
  } finally {
    clearTimeout(timer);
  }
  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: string; code?: string })
    | null;
  if (!response.ok) {
    const message = payload?.error ?? `知识库请求失败：HTTP ${response.status}`;
    const error = new Error(message) as Error & { code?: string; status?: number };
    error.code = payload?.code;
    error.status = response.status;
    throw error;
  }
  return (payload ?? {}) as T;
}

/** multipart 上传（EvoFlow 的契约：file 字段 + 可选 relPath）。 */
async function upload(kbId: string, file: File, options: { relPath?: string } = {}) {
  const base = await resolveBaseUrl();
  const form = new FormData();
  form.append("file", file);
  if (options.relPath) form.append("relPath", options.relPath);
  const response = await fetch(`${base}/bases/${encodeURIComponent(kbId)}/documents`, {
    method: "POST",
    // 不手动设 Content-Type：multipart 的 boundary 由浏览器生成。
    headers: await gatewayHeaders(),
    body: form,
  });
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    throw new Error((payload?.error as string) ?? `上传失败：HTTP ${response.status}`);
  }
  return payload;
}

/** 拉取二进制（原件 / 资产），同样带上网关 token。 */
async function fetchBlob(path: string): Promise<Blob> {
  const base = await resolveBaseUrl();
  const response = await fetch(`${base}${path}`, { headers: await gatewayHeaders() });
  if (!response.ok) {
    throw new Error(`下载失败：HTTP ${response.status}`);
  }
  return response.blob();
}

/**
 * 与 EvoFlow `tauri-api.js` 同名的 api 对象。
 *
 * 只列 UI 实际用到的方法（见 kb-api-audit.txt 的调用点清单）；
 * 未列的不提供，UI 引用到会在运行期明确报错，好过 silently undefined。
 */
export const api = {
  // ── 库 ────────────────────────────────────────────────────────────────
  // 网关返回 `{ bases }`，页面消费 `{ items }`（与文档列表统一）。
  listOwnedKnowledgeBases: async (_options?: { includeHidden?: boolean }) => {
    const res = await request<{ bases?: unknown[] }>("GET", "/bases");
    return { items: res.bases ?? [] };
  },
  createOwnedKnowledgeBase: (data: unknown) => request<{ base: unknown }>("POST", "/bases", data),
  getOwnedKnowledgeBase: (id: string) =>
    request<{ base: unknown }>("GET", `/bases/${encodeURIComponent(id)}`),
  updateOwnedKnowledgeBase: (id: string, data: unknown) =>
    request<{ base: unknown }>("PATCH", `/bases/${encodeURIComponent(id)}`, data),
  deleteOwnedKnowledgeBase: (id: string) =>
    request<{ deleted: boolean }>("DELETE", `/bases/${encodeURIComponent(id)}`),
  reindexOwnedKnowledgeBase: (id: string) =>
    request<unknown>("POST", `/bases/${encodeURIComponent(id)}/reindex`, {}),
  reindexAllOwnedKnowledgeBases: () =>
    request<Record<string, unknown>>("POST", "/bases/reindex-all", {}),

  // ── 文档 ──────────────────────────────────────────────────────────────
  listOwnedKnowledgeDocuments: (id: string) =>
    request<{ items: unknown[]; folders?: unknown[] }>(
      "GET",
      `/bases/${encodeURIComponent(id)}/documents`,
    ),
  uploadOwnedKnowledgeDocument: (kbId: string, file: File, options?: { relPath?: string }) =>
    upload(kbId, file, options),
  deleteOwnedKnowledgeDocument: (docId: string, kbId?: string) =>
    request<{ deleted: boolean }>(
      "DELETE",
      `/documents/${encodeURIComponent(docId)}${kbId ? `?kbId=${encodeURIComponent(kbId)}` : ""}`,
    ),
  retryOwnedDocument: (kbId: string, docId: string) =>
    request<unknown>(
      "POST",
      `/bases/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(docId)}/retry`,
      {},
    ),
  /**
   * 文档元数据（不含正文）。
   *
   * 轮询摘要状态时每 2 秒调一次，不能走 readDoc —— 那会把整篇正文重读一遍。
   */
  getOwnedKnowledgeDocument: (docId: string) =>
    request<{ doc: Record<string, unknown> }>(
      "GET",
      `/documents/${encodeURIComponent(docId)}/meta`,
    ).then((res) => res.doc),
  /**
   * 文档正文。
   *
   * sidecar 的 `kb.readDoc` 把文档对象包在 `{content: {...}}` 里（外层是旧的
   * EvoFlow 契约）；这里拍平成 UI 期望的「文档字段 + content: string」。
   */
  getOwnedKnowledgeDocumentContent: async (docId: string) => {
    const raw = await request<{ content?: unknown }>(
      "GET",
      `/documents/${encodeURIComponent(docId)}/content`,
    );
    const payload = (raw.content && typeof raw.content === "object" ? raw.content : raw) as Record<
      string,
      unknown
    >;
    return {
      ...payload,
      content: typeof payload.content === "string" ? payload.content : "",
    };
  },
  updateOwnedKnowledgeDocumentContent: (docId: string, content: unknown) =>
    request<unknown>("PUT", `/documents/${encodeURIComponent(docId)}/content`, content),
  updateOwnedKnowledgeDocumentTags: (docId: string, tags: string[]) =>
    request<{ doc: Record<string, unknown> }>(
      "PUT",
      `/documents/${encodeURIComponent(docId)}/tags`,
      { tags },
    ).then((res) => res.doc),
  /** 分块面板读的是 `{ items }`；sidecar 返回 `{ chunks }`，在适配层统一。 */
  listOwnedKnowledgeChunks: async (docId: string) => {
    const res = await request<{ chunks?: unknown[] }>(
      "GET",
      `/documents/${encodeURIComponent(docId)}/chunks`,
    );
    return { items: res.chunks ?? [] };
  },
  fetchOwnedKnowledgeDocumentFileBlob: (docId: string) =>
    fetchBlob(`/documents/${encodeURIComponent(docId)}/file`),
  fetchOwnedKnowledgeAssetObjectUrl: async (assetId: string) => {
    // sidecar 的资产端点直接给 bytes；这里包成 objectURL 供 <img src> 用
    const blob = await fetchBlob(`/assets/${encodeURIComponent(assetId)}`);
    return URL.createObjectURL(blob);
  },

  // ── 检索 ──────────────────────────────────────────────────────────────
  searchOwnedKnowledge: (kbId: string, body: unknown) =>
    request<unknown>("POST", `/bases/${encodeURIComponent(kbId)}/search`, body),
  askOwnedKnowledge: (kbId: string, body: unknown) =>
    request<unknown>("POST", `/bases/${encodeURIComponent(kbId)}/ask`, body),

  // ── 任务 ──────────────────────────────────────────────────────────────
  getOwnedKnowledgeJob: (jobId: string) =>
    request<unknown>("GET", `/jobs/${encodeURIComponent(jobId)}`),
  listOwnedKnowledgeJobs: (kbId: string) =>
    request<{ jobs: unknown[] }>("GET", `/bases/${encodeURIComponent(kbId)}/jobs`),

  // ── 文件夹 ────────────────────────────────────────────────────────────
  listOwnedKnowledgeFolders: (kbId: string) =>
    request<{ folders: unknown[] }>("GET", `/bases/${encodeURIComponent(kbId)}/folders`),
  createOwnedKnowledgeFolder: (kbId: string, body: { parentPath?: string; path: string }) =>
    request<{ folder: unknown }>("POST", `/bases/${encodeURIComponent(kbId)}/folders`, body),
  renameOwnedKnowledgeFolder: (kbId: string, body: { fromPath: string; toPath: string }) =>
    request<{ folder: unknown }>("PATCH", `/bases/${encodeURIComponent(kbId)}/folders`, body),
  moveOwnedKnowledgeFolder: (kbId: string, fromPath: string, parentPath = "") =>
    request<{ folder: unknown }>("POST", `/bases/${encodeURIComponent(kbId)}/folders/move`, {
      fromPath,
      parentPath,
    }),
  deleteOwnedKnowledgeFolder: (kbId: string, path: string, mode = "move_up") =>
    request<{ deleted: unknown }>(
      "DELETE",
      `/bases/${encodeURIComponent(kbId)}/folders?path=${encodeURIComponent(path)}&mode=${encodeURIComponent(mode)}`,
    ),
  moveOwnedKnowledgeDocument: (
    docId: string,
    folderPath?: string,
    options: { beforeDocId?: string; sortOrder?: number } = {},
  ) =>
    request<{ doc: unknown }>("POST", `/documents/${encodeURIComponent(docId)}/move`, {
      folderPath: folderPath ?? "",
      ...options,
    }),

  // ── 同步 / 导入 ───────────────────────────────────────────────────────
  importOwnedKnowledgeFolder: (
    kbId: string,
    sourcePath: string,
    options: { pruneMissing?: boolean; folderPrefix?: string } = {},
  ) =>
    request<Record<string, unknown>>("POST", `/bases/${encodeURIComponent(kbId)}/sync/import`, {
      sourcePath,
      ...options,
    }),
  resyncOwnedKnowledgeBase: (kbId: string, options: { pruneMissing?: boolean } = {}) =>
    request<Record<string, unknown>>(
      "POST",
      `/bases/${encodeURIComponent(kbId)}/sync/resync`,
      options,
    ),
  previewOwnedKnowledgeSync: (kbId: string, options: { path?: string; root?: string } = {}) =>
    request<Record<string, unknown>>(
      "POST",
      `/bases/${encodeURIComponent(kbId)}/sync/preview`,
      options,
    ),
  createOwnedKnowledgeManual: (
    kbId: string,
    body: { title: string; content: string; folderPath?: string },
  ) => request<{ doc: unknown }>("POST", `/bases/${encodeURIComponent(kbId)}/manual`, body),

  // ── Wiki ──────────────────────────────────────────────────────────────
  // 前端期望 `{ items }`（见 knowledge-owned.jsx 的 `res.items`），
  // sidecar 返回 `{ pages }` —— 在适配层统一，UI 不用改。
  listOwnedWikiPages: async (kbId: string) => {
    const res = await request<{ pages?: unknown[] }>(
      "GET",
      `/bases/${encodeURIComponent(kbId)}/wiki`,
    );
    return { items: res.pages ?? [] };
  },
  getOwnedWikiPage: (kbId: string, slug: string) =>
    request<Record<string, unknown>>(
      "GET",
      `/bases/${encodeURIComponent(kbId)}/wiki/${encodeURIComponent(slug)}`,
    ).then((res) => (res.page ?? res) as Record<string, unknown>),
  updateOwnedWikiPage: (
    kbId: string,
    slug: string,
    body: { title?: string; bodyMd?: string; pageType?: string },
  ) =>
    request<Record<string, unknown>>(
      "PUT",
      `/bases/${encodeURIComponent(kbId)}/wiki/${encodeURIComponent(slug)}`,
      body,
    ).then((res) => (res.page ?? res) as Record<string, unknown>),
  // 版本历史（M3）：列表只带摘要，点开某个版本再取完整正文。
  listOwnedWikiRevisions: (kbId: string, slug: string, limit = 50) =>
    request<{ revisions?: unknown[] }>(
      "GET",
      `/bases/${encodeURIComponent(kbId)}/wiki/${encodeURIComponent(slug)}/revisions?limit=${limit}`,
    ).then((res) => (res.revisions ?? []) as Record<string, unknown>[]),
  getOwnedWikiRevision: (kbId: string, slug: string, version: number) =>
    request<Record<string, unknown>>(
      "GET",
      `/bases/${encodeURIComponent(kbId)}/wiki/${encodeURIComponent(slug)}/revisions/${version}`,
    ).then((res) => (res.revision ?? res) as Record<string, unknown>),
  revertOwnedWikiPage: (kbId: string, slug: string, version: number) =>
    request<Record<string, unknown>>(
      "POST",
      `/bases/${encodeURIComponent(kbId)}/wiki/${encodeURIComponent(slug)}/revert`,
      { version },
    ).then((res) => (res.page ?? res) as Record<string, unknown>),
  mergeOwnedWikiConcepts: (kbId: string, slug: string, sourceSlugs: string[]) =>
    request<Record<string, unknown>>(
      "POST",
      `/bases/${encodeURIComponent(kbId)}/wiki/${encodeURIComponent(slug)}/merge`,
      { sourceSlugs },
    ).then((res) => (res.page ?? res) as Record<string, unknown>),
  // 修复（2026-12-06）：reindex 只重排向量，不会触发首次 wiki 生成；
  // 走独立端点直接入队 wiki_ingest。
  rebuildOwnedWiki: (kbId: string) =>
    request<Record<string, unknown>>("POST", `/bases/${encodeURIComponent(kbId)}/wiki/rebuild`, {}),
  getOwnedWikiGraph: (kbId: string, _options?: { depth?: number }) =>
    request<Record<string, unknown>>("GET", `/bases/${encodeURIComponent(kbId)}/wiki/graph`),

  // ── 知识图谱 ──────────────────────────────────────────────────────────
  /**
   * 抽取实体关系（图谱 G2）。
   *
   * 修复原因（2026-12-04）：原先这里打的是 `/reindex`——那是重建向量索引，
   * 不会产生任何实体关系，所以「抽取实体」按钮点了图还是空的。
   */
  rebuildOwnedKg: (kbId: string, _force = false) =>
    request<Record<string, unknown>>("POST", `/bases/${encodeURIComponent(kbId)}/kg/extract`, {}),
  getOwnedKgGraph: (kbId: string, options: { center?: string; limit?: number } = {}) =>
    request<Record<string, unknown>>(
      "GET",
      `/bases/${encodeURIComponent(kbId)}/kg?${new URLSearchParams(
        Object.entries(options)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => [k, String(v)]),
      ).toString()}`,
    ),
  getOwnedKnowledgeDocGraph: (kbId: string, options: { center?: string; depth?: number } = {}) =>
    request<Record<string, unknown>>(
      "GET",
      `/bases/${encodeURIComponent(kbId)}/doc-graph?${new URLSearchParams(
        Object.entries(options)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => [k, String(v)]),
      ).toString()}`,
    ),
  /**
   * 实体图（GraphRAG）。与 `getOwnedKgGraph` 的区别：按归一化实体名合并、
   * 每个节点带 `type`（10 类）与 `mentions`，边带累计 `weight`，
   * 前端画布的「类型图例 + 按提及数定大小」靠这几个字段。
   */
  getOwnedEntityGraph: (kbId: string, options: { q?: string; limit?: number } = {}) =>
    request<Record<string, unknown>>(
      "GET",
      `/bases/${encodeURIComponent(kbId)}/graph?${new URLSearchParams(
        Object.entries(options)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => [k, String(v)]),
      ).toString()}`,
    ),
  getOwnedEntityGraphStats: (kbId: string) =>
    request<Record<string, unknown>>("GET", `/bases/${encodeURIComponent(kbId)}/graph/stats`),
  getOwnedEntityGraphEntity: (kbId: string, key: string) =>
    request<Record<string, unknown>>(
      "GET",
      `/bases/${encodeURIComponent(kbId)}/graph/entity?${new URLSearchParams({ key }).toString()}`,
    ),
  extractOwnedEntityGraph: (kbId: string, docId?: string) =>
    request<Record<string, unknown>>(
      "POST",
      `/bases/${encodeURIComponent(kbId)}/graph/extract`,
      docId ? { docId } : {},
    ),
  getOwnedKnowledgeDocumentLinks: (docId: string) =>
    request<Record<string, unknown>>("GET", `/documents/${encodeURIComponent(docId)}/links`).then(
      (res) => (res.links ?? res) as Record<string, unknown>,
    ),

  // ── 标签 / 活动 / 摘要 ────────────────────────────────────────────────
  listOwnedKnowledgeTags: async (kbId: string) => {
    const res = await request<{ tags?: unknown[] }>(
      "GET",
      `/bases/${encodeURIComponent(kbId)}/tags`,
    );
    return { items: res.tags ?? [] };
  },
  // 前端传的是 { limit }，且不指定库 —— 表示「最近的活动」。
  // sidecar 的活动查询按库，所以这里需要 kbId；调用方没有时会退化为空，
  // 不伪造数据（见文件头「纪律」）。
  listOwnedKnowledgeActivities: async (options: { kbId?: string; limit?: number } = {}) => {
    if (!options.kbId) return { items: [] };
    const res = await request<{ activities?: unknown[] }>(
      "GET",
      `/bases/${encodeURIComponent(options.kbId)}/activities?limit=${options.limit ?? 50}`,
    );
    return { items: res.activities ?? [] };
  },
  enqueueOwnedKnowledgeDocumentSummary: (docId: string, body: { force?: boolean } = {}) =>
    request<Record<string, unknown>>(
      "POST",
      `/documents/${encodeURIComponent(docId)}/summary`,
      body,
    ),
  // sidecar 没有「清理孤儿作业」的独立入口 —— worker 每轮会自动 reconcile
  // （见 owned/worker.py 的 _reconcile）。这里如实返回 0，不做假动作。
  purgeOrphanOwnedJobs: () => Promise.resolve({ purged: 0 }),

  // ── 设置 ──────────────────────────────────────────────────────────────
  // 知识库全局设置（默认向量模型 / 对话模型 / 摘要开关）；网关直接转 sidecar。
  getOwnedKnowledgeSettings: () => request<Record<string, unknown>>("GET", "/settings"),
  setOwnedKnowledgeSettings: (body: unknown) =>
    request<Record<string, unknown>>("PUT", "/settings", body),

  /**
   * 可用的向量模型。
   *
   * sidecar 是唯一 owner：它合并环境变量与 Host 下发的服务端模型，只有真正
   * 能执行嵌入的条目才会出现在这里。UI 不再按 provider 名字猜测能力。
   */
  listModels: async (): Promise<{
    models: KnowledgeModelOption[];
    chatModels: KnowledgeModelOption[];
    rerankModels: KnowledgeModelOption[];
  }> => {
    try {
      const res = await request<{
        models?: KnowledgeModelOption[];
        chatModels?: KnowledgeModelOption[];
        rerankModels?: KnowledgeModelOption[];
      }>("GET", "/models");
      return {
        models: (res.models ?? []).map(withReadableDisplayName),
        chatModels: (res.chatModels ?? []).map(withReadableDisplayName),
        rerankModels: (res.rerankModels ?? []).map(withReadableDisplayName),
      };
    } catch (error) {
      log("listModels 从 sidecar 取模型失败，回退空列表", error);
      return { models: [], chatModels: [], rerankModels: [] };
    }
  },

  /**
   * 注入本地供应商的聊天模型。
   *
   * 与 `listModels` 的 chatModels 是同一个池子：sidecar 把它们与 Host 下发的
   * 企业服务端目录合并，库设置里可以一起选。空数组表示清除本地模型。
   *
   * 向量/重排序模型不走这里：它们含 API Key，存在主进程加密凭据库，
   * 由 Host 投影模型时下发（见设置页的 KnowledgeLocalModelsSection）。
   */
  setLocalChatModels: async (models: unknown[]): Promise<void> => {
    await request("PUT", "/chat-models", { models });
  },

  // ── 宿主能力（桌面端「打开所在目录」）─────────────────────────────────
  revealPathInFileManager: async (path: string) => {
    const reveal = hostBridge.revealPath;
    if (!reveal) {
      // 页面 `openKbLocation` 用 try/catch 判断成功与否 —— 这里必须抛错，
      // 否则会误报「已打开」（旧实现返回 ok:false 但不抛错）。
      throw new Error("当前环境不支持在文件管理器中打开");
    }
    const result = await reveal(path);
    if (!result?.success) {
      throw new Error(result?.error || "打开目录失败");
    }
    return { ok: true };
  },
};

export default api;

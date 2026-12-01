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
import {
  LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER,
  type SaveFileRequest,
  type SaveFileResult,
} from "@zcode/shared";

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
  saveFile?(payload: SaveFileRequest): Promise<SaveFileResult>;
}

let hostBridge: KnowledgeHostBridge = {};

export function setKnowledgeHostBridge(bridge: KnowledgeHostBridge | null): void {
  hostBridge = bridge ?? {};
}

export function hasKnowledgeDirectoryPicker(): boolean {
  return typeof hostBridge.selectDirectory === "function";
}

/** 让宿主弹出系统保存对话框；Web / 不支持时抛错。 */
export async function saveKnowledgeExport(payload: SaveFileRequest): Promise<SaveFileResult> {
  const save = hostBridge.saveFile;
  if (!save) throw new Error("当前环境不支持保存文件");
  return await save(payload);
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
}

/**
 * 模型列表注入点。
 *
 * 模型目录的唯一 owner 是 provider 体系（React hook），不是本模块。
 * 宿主在挂载知识库视图前注入一个读取函数即可，避免这里维护第二份模型状态。
 */
let knowledgeModelProvider: (() => Promise<KnowledgeModelOption[]>) | null = null;

export function setKnowledgeModelProvider(
  provider: (() => Promise<KnowledgeModelOption[]>) | null,
): void {
  knowledgeModelProvider = provider;
}

async function request<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const base = await resolveBaseUrl();
  const response = await fetch(`${base}${path}`, {
    method,
    headers: await gatewayHeaders(body === undefined ? {} : { "Content-Type": "application/json" }),
    // GET 不能有 body 字段（哪怕 undefined）；只在有 body 时加。
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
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
  batchOwnedKnowledgeDocuments: (input: {
    action: "delete" | "move" | "tags";
    docIds: string[];
    folderPath?: string;
    tags?: string[];
  }) =>
    request<{ items: Array<{ docId: string; ok: boolean; error?: string }> }>(
      "POST",
      "/documents/batch",
      input,
    ),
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
  // 重建 Wiki 走整库 reindex：sidecar 的 wiki 生成是 pipeline 的一部分，
  // 没有单独的「只重建 wiki」入口，用 reindex 语义等价。
  rebuildOwnedWiki: (kbId: string) =>
    request<Record<string, unknown>>("POST", `/bases/${encodeURIComponent(kbId)}/reindex`, {
      force: false,
    }),
  getOwnedWikiGraph: (kbId: string, _options?: { depth?: number }) =>
    request<Record<string, unknown>>("GET", `/bases/${encodeURIComponent(kbId)}/wiki/graph`),

  // ── 知识图谱 ──────────────────────────────────────────────────────────
  rebuildOwnedKg: (kbId: string, force = false) =>
    request<Record<string, unknown>>("POST", `/bases/${encodeURIComponent(kbId)}/reindex`, {
      force,
    }),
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
   * 可选模型列表（建库时选向量模型用）。
   *
   * EvoFlow 从它自己的 `GET /api/models` 取。我们的模型目录在 provider 体系里，
   * 由 React hook（useModelProviders 等）持有，模块级函数拿不到 ——
   * 所以这里返回空列表，UI 会走「无向量模型时创建按钮不可用」的既有降级，
   * 用户仍可建**纯关键词库**（contentMode: "keyword"，检索照样可用）。
   *
   * 需要完整能力时：由宿主在挂载前调 `setKnowledgeModelProvider()` 注入一个
   * 返回模型列表的函数（见下），不在这里再造一份 provider 状态。
   */
  /**
   * 可用的向量模型。
   *
   * 数据来源优先级：
   * 1. 宿主注入的 provider（若宿主有模型目录，走它）；
   * 2. **sidecar 自己报的模型列表** —— 这才是知识库真正能用的模型，
   *    因为它就是执行嵌入的一方（配置来自 ZCODE_KNOWLEDGE_*）。
   *
   * [踩过的坑] 早期只走 (1)，而 (1) 一直没人注入 → 恒返回空数组，
   * 建库弹窗的「向量模型」下拉是空的，用户只能建纯关键词库。
   * 现在补上 (2) 作为兜底：即使宿主没注入，也能列出 sidecar 实际配置的模型。
   */
  listModels: async (): Promise<{ models: KnowledgeModelOption[] }> => {
    const provider = knowledgeModelProvider;
    if (provider) {
      try {
        const injected = await provider();
        if (injected.length > 0) return { models: injected };
      } catch (error) {
        log("listModels 注入的 provider 失败，继续回退 sidecar 列表", error);
      }
    }
    try {
      const res = await request<{ models?: KnowledgeModelOption[] }>("GET", "/models");
      return { models: res.models ?? [] };
    } catch (error) {
      log("listModels 从 sidecar 取模型失败，回退空列表", error);
      return { models: [] };
    }
  },

  // ── 宿主能力（桌面端「打开所在目录」）─────────────────────────────────
  /**
   * 导出整库 zip。
   *
   * 网关直接回二进制；这里取 blob 与 Content-Disposition 文件名，交给宿主
   * `saveFile` 弹系统保存对话框。
   */
  exportOwnedKnowledgeBase: async (kbId: string) => {
    const [base, auth] = await Promise.all([resolveBaseUrl(), resolveAuth()]);
    const response = await fetch(`${base}/bases/${encodeURIComponent(kbId)}/export`, {
      headers: auth?.token ? { [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token } : {},
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(payload?.error ?? `导出失败：HTTP ${response.status}`);
    }
    const disposition = response.headers.get("content-disposition") ?? "";
    const match = /filename\*=UTF-8''([^;]+)/iu.exec(disposition);
    return {
      blob: await response.blob(),
      fileName: match?.[1] ? decodeURIComponent(match[1]) : `${kbId}.zip`,
    };
  },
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

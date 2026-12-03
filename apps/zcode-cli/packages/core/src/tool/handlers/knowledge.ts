/**
 * Knowledge 工具执行器 —— 文档知识库检索（spec §9.1）。
 *
 * ## 数据来源
 *
 * 走 HTTP 网关 `/api/knowledge/owned/*`（与前端知识库页同一套 REST 契约）。
 * 不自建 RPC、不读 sidecar 的 SQLite —— 保持「网关是唯一入口」，否则
 * agent 与 UI 会看到两份可能不一致的数据。
 *
 * ## 为什么用 HTTP 而不是直接读文件
 *
 * sidecar 的索引是它的私有状态（每库一个 SQLite + FTS + vec0 表）。
 * 直接读会绕过它的并发控制与降级逻辑（embedding 故障时该退化为关键词）。
 * 走网关则复用同一套语义。
 *
 * ## 失败语义
 *
 * - 网关不可达（知识库未启用 / sidecar 起不来）→ 返回 `notice` 说明不可用，
 *   **不抛异常**：agent 应该能继续用 grep / read 等其它手段，而不是整个任务中断。
 * - 检索成功但无结果 → 返回空 items + 提示换关键词。
 * - degraded=true 如实回传，让 agent 知道精度下降。
 */
import {
  KNOWLEDGE_TOOL_NAME,
  KnowledgeInputJsonSchema,
  KnowledgeInputSchema,
  KnowledgeOutputJsonSchema,
  KnowledgeOutputSchema,
  type KnowledgeInput,
  type KnowledgeOutput,
} from "@zcode/contracts";
import {
  LOCAL_KNOWLEDGE_GATEWAY_TOKEN_ENV,
  LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER,
  LOCAL_KNOWLEDGE_GATEWAY_URL_ENV,
} from "@zcode/shared";

import type { ToolEntry, ToolExecutionContext } from "../types.js";

/** 网关 base。与前端 localKnowledgeApi.ts 保持一致。 */
const GATEWAY_BASE = "/api/knowledge/owned";

/** 网关请求超时：检索含一次 embedding 往返，给足 20s。 */
const GATEWAY_TIMEOUT_MS = 20_000;

/** 网关地址解析：优先环境变量（桌面端会注入实际端口），否则相对路径。 */
function resolveGatewayUrl(path: string): string {
  const explicit = process.env[LOCAL_KNOWLEDGE_GATEWAY_URL_ENV]?.trim();
  const base = explicit ? explicit.replace(/\/+$/, "") : "";
  return `${base}${GATEWAY_BASE}${path}`;
}

/**
 * 请求头。
 *
 * 桌面端注入的网关每次启动都有随机 token；没有 token 的请求会被 401。
 * 不在日志里输出 token。
 */
function gatewayHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = process.env[LOCAL_KNOWLEDGE_GATEWAY_TOKEN_ENV]?.trim();
  return {
    ...(extra ?? {}),
    ...(token ? { [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: token } : {}),
  };
}

interface GatewayError {
  code?: string;
  error?: string;
}

async function gatewayGet<T>(path: string): Promise<T> {
  const response = await fetch(resolveGatewayUrl(path), {
    method: "GET",
    headers: gatewayHeaders(),
    signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
  });
  const payload = (await response.json().catch(() => null)) as (T & GatewayError) | null;
  if (!response.ok) {
    const message = payload?.error ?? `知识库请求失败：HTTP ${response.status}`;
    const error = new Error(message) as Error & { code?: string };
    error.code = payload?.code;
    throw error;
  }
  return (payload ?? {}) as T;
}

async function gatewayPost<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(resolveGatewayUrl(path), {
    method: "POST",
    headers: gatewayHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
  });
  const payload = (await response.json().catch(() => null)) as (T & GatewayError) | null;
  if (!response.ok) {
    const message = payload?.error ?? `知识库请求失败：HTTP ${response.status}`;
    const error = new Error(message) as Error & { code?: string };
    error.code = payload?.code;
    throw error;
  }
  return (payload ?? {}) as T;
}

const AGENT_SCOPE_NOTICE = "该知识库不在 Agent 检索范围内（可在 设置 → 知识库 调整）。";
const EMPTY_SCOPE_NOTICE = "当前会话没有可用的知识库（Agent 知识库范围为空白）。";

interface KnowledgeScope {
  /** true 表示有显式范围（会话绑定或全局设置）；false = 不限制。 */
  restricted: boolean;
  ids: string[];
}

/**
 * 会话级范围优先：
 * - runtimeConfig.knowledgeKbIds 存在（哪怕是 []）→ 以它为准，[] 明确禁止；
 * - 未绑定时回退设置 → 知识库 的全局 agentKbIds；空数组表示不限制。
 */
async function resolveKnowledgeScope(
  context?: ToolExecutionContext,
): Promise<KnowledgeScope> {
  const runtimeIds = context?.knowledgeScope;
  if (runtimeIds !== undefined) {
    return {
      restricted: true,
      ids: runtimeIds.map((id) => String(id)).filter(Boolean),
    };
  }
  const globalIds = await fetchAgentKbIds();
  return { restricted: globalIds.length > 0, ids: globalIds };
}

/**
 * Agent 检索范围：设置 → 知识库 里勾选的库。
 * 空数组表示不限制；读取失败时按不限制处理，避免网关小故障把知识库整个关死。
 */
async function fetchAgentKbIds(): Promise<string[]> {
  try {
    const res = await gatewayGet<{ agentKbIds?: unknown }>("/settings");
    return Array.isArray(res.agentKbIds) ? res.agentKbIds.map((id) => String(id)) : [];
  } catch {
    return [];
  }
}

function isKbAllowed(scope: KnowledgeScope, kbId: string): boolean {
  return !scope.restricted || scope.ids.includes(kbId);
}

/** 检索来源。只允许契约里声明的四种，其余一律 null。 */
type SearchSource = "keyword" | "vector" | "hybrid" | "title";

function normalizeSource(raw: unknown): SearchSource | null {
  return raw === "keyword" || raw === "vector" || raw === "hybrid" || raw === "title" ? raw : null;
}

/** sidecar 的命中项 → 工具输出项。字段名在网关层已是 camelCase。 */
function toSearchItem(raw: Record<string, unknown>): NonNullable<KnowledgeOutput["items"]>[number] {
  // 优先级：重排分 > RRF 融合分 > 单路分。展示给模型的 score 只用于
  // 「谁更相关」的粗略判断，不同来源的分值不可直接比较。
  const score =
    (raw["rerankScore"] as number | undefined) ??
    (raw["rrfScore"] as number | undefined) ??
    (raw["vectorScore"] as number | undefined) ??
    (raw["keywordScore"] as number | undefined) ??
    null;
  const kbId = String(raw["kbId"] ?? "");
  const docId = String(raw["docId"] ?? "");
  const chunkId = String(raw["chunkId"] ?? "");
  const title = String(raw["title"] ?? raw["fileName"] ?? "");
  const content = String(raw["content"] ?? "");
  // 引用兜底指纹：文档重新解析会换掉 chunk id，历史引用随即失效。
  // 把被引用正文的前 80 个字符一起带进链接，弹窗在找不到 chunk 时按文本重定位。
  const quote = content.replace(/\s+/gu, " ").trim().slice(0, 80);
  const citationMarkdown =
    kbId && docId && chunkId
      ? `[${(title || "知识库引用").replace(/[[\]]/gu, "")}](https://reactor.invalid/knowledge-cite?kb=${encodeURIComponent(kbId)}&doc=${encodeURIComponent(docId)}&chunk=${encodeURIComponent(chunkId)}&title=${encodeURIComponent(title)}${quote ? `&q=${encodeURIComponent(quote)}` : ""})`
      : "";
  return {
    chunkId,
    docId,
    title,
    fileName: (raw["fileName"] as string | undefined) ?? null,
    folderPath: (raw["folderPath"] as string | undefined) ?? null,
    contextHeader: (raw["contextHeader"] as string | undefined) ?? null,
    content,
    score: typeof score === "number" ? score : null,
    source: normalizeSource(raw["source"]),
    citationMarkdown,
  };
}

async function knowledgeHandler(
  input: KnowledgeInput,
  context?: ToolExecutionContext,
): Promise<KnowledgeOutput> {
  try {
    switch (input.action) {
      case "list": {
        const scope = await resolveKnowledgeScope(context);
        if (scope.restricted && scope.ids.length === 0) {
          return { action: "list", bases: [], notice: EMPTY_SCOPE_NOTICE };
        }
        const res = await gatewayGet<{ bases?: Record<string, unknown>[] }>("/bases");
        const bases = (res.bases ?? [])
          .filter((base) => {
            const id = String(base["id"] ?? "");
            return !scope.restricted || scope.ids.includes(id);
          })
          .map((base) => ({
            id: String(base["id"] ?? ""),
            name: String(base["name"] ?? ""),
            description: (base["description"] as string | undefined) ?? null,
            documentCount: (base["documentCount"] as number | undefined) ?? null,
            embeddingModel: (base["embeddingModel"] as string | undefined) ?? null,
            embeddingDim: (base["embeddingDim"] as number | undefined) ?? null,
          }));
        return {
          action: "list",
          bases,
          notice:
            bases.length === 0
              ? scope.restricted
                ? "Agent 检索范围内没有可用知识库（可在 设置 → 知识库 调整）。"
                : "还没有知识库。请先在「知识库」页新建一个并上传文档。"
              : null,
        };
      }

      case "docs": {
        if (!input.kbId) {
          return { action: "docs", documents: [], notice: "docs 需要提供 kbId（可先用 action=list 查看）" };
        }
        const scope = await resolveKnowledgeScope(context);
        if (!isKbAllowed(scope, input.kbId)) {
          return { action: "docs", documents: [], notice: AGENT_SCOPE_NOTICE };
        }
        // 网关文档列表返回 { items, folders }；保留 docs 兼容旧契约。
        const res = await gatewayGet<{
          items?: Record<string, unknown>[];
          docs?: Record<string, unknown>[];
        }>(`/bases/${encodeURIComponent(input.kbId)}/documents`);
        const documents = (res.items ?? res.docs ?? []).map((doc) => ({
          docId: String(doc["id"] ?? doc["docId"] ?? ""),
          title: String(doc["title"] ?? ""),
          fileName: String(doc["fileName"] ?? ""),
          folderPath: (doc["folderPath"] as string | undefined) ?? null,
          parseStatus: String(doc["parseStatus"] ?? "unknown"),
          chunkCount: (doc["chunkCount"] as number | undefined) ?? null,
        }));
        return {
          action: "docs",
          documents,
          notice: documents.length === 0 ? "该知识库还没有文档。" : null,
        };
      }

      case "read": {
        if (!input.docId) {
          return { action: "read", content: null, notice: "read 需要提供 docId（可先用 action=docs 查看）" };
        }
        const scope = await resolveKnowledgeScope(context);
        if (scope.restricted) {
          if (scope.ids.length === 0) {
            return { action: "read", content: null, notice: EMPTY_SCOPE_NOTICE };
          }
          const meta = await gatewayGet<{ doc?: { kbId?: string } }>(
            `/documents/${encodeURIComponent(input.docId)}/meta`,
          );
          const kbId = String(meta.doc?.kbId ?? "");
          if (!kbId || !isKbAllowed(scope, kbId)) {
            return { action: "read", content: null, notice: AGENT_SCOPE_NOTICE };
          }
        }
        const maxChars = input.maxChars ?? 12_000;
        const res = await gatewayGet<{ content?: Record<string, unknown> }>(
          `/documents/${encodeURIComponent(input.docId)}/content?maxChars=${maxChars}`,
        );
        const content = res.content ?? {};
        const text = String(content["text"] ?? content["content"] ?? "");
        return {
          action: "read",
          content: {
            docId: String(content["docId"] ?? input.docId),
            title: String(content["title"] ?? ""),
            text,
            truncated: Boolean(content["truncated"]) || text.length >= maxChars,
          },
          notice: text.length === 0 ? "该文档没有可读正文（可能仍在解析或解析失败）。" : null,
        };
      }

      case "search":
      default: {
        if (!input.query) {
          return { action: "search", items: [], notice: "search 需要提供 query" };
        }
        const scope = await resolveKnowledgeScope(context);
        if (scope.restricted && scope.ids.length === 0) {
          return { action: "search", items: [], notice: EMPTY_SCOPE_NOTICE };
        }
        if (input.kbId && !isKbAllowed(scope, input.kbId)) {
          return { action: "search", items: [], notice: AGENT_SCOPE_NOTICE };
        }
        const body = {
          query: input.query,
          topK: input.topK ?? 8,
          mode: input.mode ?? "hybrid",
          // 没指定单库时，把会话/全局范围传给跨库检索。
          ...(input.kbId || !scope.restricted ? {} : { kbIds: scope.ids }),
        };
        // kbId 省略 → 搜全部库
        const path = input.kbId
          ? `/bases/${encodeURIComponent(input.kbId)}/search`
          : "/search";
        const res = await gatewayPost<{
          items?: Record<string, unknown>[];
          degraded?: boolean;
        }>(path, body);
        const items = (res.items ?? []).map(toSearchItem);
        return {
          action: "search",
          items,
          degraded: Boolean(res.degraded),
          notice:
            items.length === 0
              ? "没有检索到相关内容。可以试试换同义词、减少关键词，或先用 action=docs 确认库里有哪些文档。"
              : res.degraded
                ? "向量/重排服务不可用，本次为关键词降级检索，召回可能不全。"
                : null,
        };
      }
    }
  } catch (error) {
    // 网关不可达不是「检索无结果」——必须区分，否则 agent 会以为库里没内容。
    const message = error instanceof Error ? error.message : String(error);
    const code = (error as Error & { code?: string }).code;
    const unavailable =
      code === "KNOWLEDGE_UNAVAILABLE" ||
      message.includes("ECONNREFUSED") ||
      message.includes("fetch failed") ||
      message.includes("Failed to fetch");
    return {
      action: input.action,
      notice: unavailable
        ? `知识库服务当前不可用（${message}）。可以改用 grep / read 直接在文件里查找。`
        : `知识库查询失败：${message}`,
      ...(input.action === "search" ? { items: [] } : {}),
      ...(input.action === "list" ? { bases: [] } : {}),
      ...(input.action === "docs" ? { documents: [] } : {}),
      ...(input.action === "read" ? { content: null } : {}),
    };
  }
}

const KNOWLEDGE_DESCRIPTION = [
  "检索用户上传的文档知识库（PDF / Word / Excel / PPT / Markdown）：",
  "action=search 做混合检索（关键词 + 向量 + 重排），返回最相关的文本片段和出处；",
  "action=read 读某篇文档的正文；",
  "action=docs 列出库里的文档；",
  "action=list 列出所有知识库。",
  "适合「资料里怎么规定的」「这个标准第几条写的什么」这类问题；查代码用 grep，查具体文件用 read。",
  // 引用位置与粒度：用户要的是「第一句结论引用哪条、第二句引用哪条」的句内来源，
  // 不是文末堆一张清单。这里把要求写死，避免模型图省事把多个引用塞到段尾。
  "引用规则（必须遵守）：",
  "1. 每当你写下一个来自检索结果的结论，就紧跟在该句句末（标点之后）放上对应的 citationMarkdown，一句一引。",
  "2. 同一句话由多条片段支撑时，按顺序连续放多个 citationMarkdown，不要合并成一个。",
  "3. 绝对不要把所有引用集中放到段落末尾或回答末尾；也不要单开「参考来源」「参考资料」章节。",
  "4. citationMarkdown 必须原样输出（包括链接里的 kb/doc/chunk/title 参数），不要改写、缩短或编造。",
  "5. 没有任何检索结果支撑的句子不要加引用；检索不到时如实说明，不要臆造。",
].join("\n");

export const knowledgeToolEntry: ToolEntry = {
  capability:
    "Search the user's uploaded document knowledge base with hybrid retrieval (keyword + vector + rerank) and read back matching passages with citations",
  metadata: {
    name: KNOWLEDGE_TOOL_NAME,
    description: KNOWLEDGE_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 30_000,
    maxOutputBytes: 512 * 1024,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: (input: unknown, context: ToolExecutionContext) =>
    knowledgeHandler(input as KnowledgeInput, context),
  inputSchema: KnowledgeInputJsonSchema,
  outputSchema: KnowledgeOutputJsonSchema,
  runtimeInputSchema: KnowledgeInputSchema,
  runtimeOutputSchema: KnowledgeOutputSchema,
  // 只读检索：不写任何状态，权限档位与 Read 一致（read + 低风险 + 无需审批）。
  permission: {
    permission: "read",
    reason: "Knowledge only retrieves passages from the local knowledge base; it never modifies documents or indexes",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    patternSources: [],
    alwaysAllowPatternSources: [],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: 512 * 1024,
    maxModelBytes: 512 * 1024,
    strategy: "truncate",
    preview: {
      maxBytes: 512 * 1024,
      direction: "head",
    },
  },
  timeout: {
    defaultMs: 30_000,
    maxMs: 120_000,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "required",
    userVisibleMessage: "Knowledge search was cancelled before results were returned",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
  formatModelContent: (output: unknown): string => {
    const result = output as KnowledgeOutput;
    if (result.notice && !result.items?.length && !result.content && !result.documents?.length && !result.bases?.length) {
      return result.notice;
    }

    if (result.action === "list") {
      const lines = [`知识库（${result.bases?.length ?? 0} 个）：`];
      for (const base of result.bases ?? []) {
        lines.push(
          `- ${base.name} (${base.id}) — ${base.documentCount ?? 0} 篇文档，向量模型 ${base.embeddingModel ?? "未配置"}`,
        );
      }
      if (result.notice) lines.push(result.notice);
      return lines.join("\n");
    }

    if (result.action === "docs") {
      const lines = [`文档（${result.documents?.length ?? 0} 篇）：`];
      for (const doc of result.documents ?? []) {
        lines.push(
          `- ${doc.title || doc.fileName} (${doc.docId}) — ${doc.parseStatus}，${doc.chunkCount ?? 0} 块${doc.folderPath ? `，目录 ${doc.folderPath}` : ""}`,
        );
      }
      if (result.notice) lines.push(result.notice);
      return lines.join("\n");
    }

    if (result.action === "read") {
      if (!result.content) return result.notice ?? "未读到文档正文";
      const lines = [`# ${result.content.title || result.content.docId}`, ""];
      lines.push(result.content.text);
      if (result.content.truncated) lines.push("\n（正文已截断，需要更多内容请提高 maxChars）");
      return lines.join("\n");
    }

    // search
    const items = result.items ?? [];
    if (items.length === 0) return result.notice ?? "没有检索到相关内容";
    const lines = [
      `检索到 ${items.length} 条相关内容${result.degraded ? "（向量服务不可用，已降级为关键词检索）" : ""}：`,
      "",
    ];
    items.forEach((item, index) => {
      const where = [item.title, item.contextHeader, item.folderPath].filter(Boolean).join(" › ");
      lines.push(`[${index + 1}] ${where}`);
      // 修复原因（2026-12-03）：原先只把正文拼进文本，citationMarkdown 被丢弃，
      // 导致模型拿不到可点击链接（回答里只能写「出处：文档名」），渲染层也无从还原来源。
      // 这里把引用链接显式附在每条片段后面：模型可直接复制到回答里，
      // 渲染层的来源解析也能从文本里反解出 kb/doc/chunk。
      if (item.citationMarkdown) lines.push(`来源链接：${item.citationMarkdown}`);
      lines.push(item.content.trim());
      lines.push("");
    });
    return lines.join("\n").trimEnd();
  },
};

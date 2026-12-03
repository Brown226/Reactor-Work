/**
 * `Knowledge` 工具结果的来源提取与渲染（兜底方案）。
 *
 * ## 为什么需要它
 *
 * 引用弹窗组件（`knowledge/KnowledgeCitationLink.tsx`）只在模型**主动输出**
 * `citationMarkdown` 时才会出现。实测（2026-12-03）模型经常不照做：工具返回里
 * 明明有完整的 citationMarkdown（一条回复里 362 处），模型输出里却是 0 处，
 * 于是用户在回答里看不到任何可点的来源。
 *
 * 这个模块不依赖模型：直接从工具结果里读出命中项，在工具卡片下方渲染一排
 * 「来源」按钮。点开后走同一个引用浮层，展示原文片段并高亮被引用的 chunk。
 *
 * ## 为什么单独成文件
 *
 * 解析要容忍多种承载位置（`output` / `raw` / JSON 字符串），并要能从
 * `citationMarkdown` 反解出 kb/doc/chunk —— 这些纯逻辑便于单测，不掺 React。
 */
import { parseKnowledgeCitationHref, type KnowledgeCitationRef } from "@/knowledge/KnowledgeCitationLink.js";

export interface KnowledgeSourceItem extends KnowledgeCitationRef {
  /** chunk 正文，用于列表里的一行摘要。 */
  preview: string;
  /** 所属文件夹/上下文标题，辅助辨识。 */
  contextHeader: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 归一工具名：抹掉大小写与分隔符，兼容 Knowledge / knowledge / knowledge_search 等写法。 */
export function normalizeKnowledgeToolToken(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9]/gu, "") : "";
}

/** 是否是知识库检索工具（不是 `KnowledgeCheck` 标准自检）。 */
export function isKnowledgeSearchToolCall(source: {
  toolName?: string | null;
  kind?: string | null;
  title?: string | null;
  raw?: unknown;
}): boolean {
  const rawNames = isPlainRecord(source.raw)
    ? [source.raw.toolName, source.raw.tool_name, source.raw.name]
    : [];
  return [source.toolName, source.kind, source.title, ...rawNames].some((value) => {
    const token = normalizeKnowledgeToolToken(value);
    // 排除 knowledgecheck / reportreviewissues 这类同前缀但不同语义的工具。
    return token === "knowledge" || token === "knowledgesearch";
  });
}

/** 依次尝试把候选值解析成对象（可能是对象，也可能是 JSON 字符串）。 */
function coerceRecord(value: unknown): Record<string, unknown> | null {
  if (isPlainRecord(value)) return value;
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 从工具输出的**纯文本**里提取引用链接。
 *
 * 背景（2026-12-03 实测）：工具结果经 CLI → Host → Renderer 后只剩格式化文本，
 * 结构化字段（kbId/docId/chunkId/citationMarkdown）不随行传输。文本里保留了
 * `来源链接：<citationMarkdown>`，这里按行扫出所有链接并反解成引用引用。
 */
function extractSourcesFromText(text: string): KnowledgeSourceItem[] {
  if (!text) return [];
  const out: KnowledgeSourceItem[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!line.includes("reactor.invalid/knowledge-cite")) continue;
    // 一行里可能有多个链接（同一片段被多条支撑时）。
    const matches = line.match(/\[[^\]]*\]\(https:\/\/reactor\.invalid\/knowledge-cite[^)]*\)/gu);
    if (!matches) continue;
    // 摘要取链接**后面**那行正文的首行，便于在列表里辨识。
    const nextLine = (lines[index + 1] ?? "").trim();
    for (const markdown of matches) {
      const ref = parseKnowledgeCitationHref(markdown.slice(markdown.indexOf("(") + 1, -1));
      if (!ref) continue;
      const key = `${ref.docId}:${ref.chunkId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        ...ref,
        preview: nextLine.replace(/\s+/gu, " ").slice(0, 96),
        contextHeader: "",
      });
    }
  }
  return out;
}

/**
 * 从工具调用里读出来源列表。
 *
 * 两条路径都试：
 * 1. 结构化字段（`items[].citationMarkdown`）——CLI 直连渲染或未来链路保留结构时；
 * 2. 纯文本里的 `来源链接：…`——当前实际链路（见 `extractSourcesFromText`）。
 * 任一命中即返回，都失败返回空数组（调用方据此不渲染来源区）。
 */
export function readKnowledgeSources(source: {
  output?: unknown;
  raw?: unknown;
}): KnowledgeSourceItem[] {
  const candidates = [source.output, source.raw];
  for (const candidate of candidates) {
    // 纯字符串输出（当前链路的 `output` 就是格式化文本）先扫一遍。
    if (typeof candidate === "string") {
      const textSources = extractSourcesFromText(candidate);
      if (textSources.length > 0) return textSources;
      continue;
    }
    const record = coerceRecord(candidate);
    if (!record) continue;
    // 承载位置逐层尝试：
    // - `rawOutput`：UI 侧快照的实际落点（实测 2026-12-03，raw 里是
    //   { rawOutput, outputPreview, status, toolName, ... }）
    // - `result` / `output` / `raw`：其它链路的再包一层
    const inner =
      coerceRecord(record.rawOutput) ??
      coerceRecord(record.result) ??
      coerceRecord(record.output) ??
      coerceRecord(record.raw) ??
      record;
    const items = inner.items;
    if (!Array.isArray(items)) continue;
    const parsed: KnowledgeSourceItem[] = [];
    for (const item of items) {
      if (!isPlainRecord(item)) continue;
      // 优先用 citationMarkdown 反解（那是唯一权威的 kb/doc/chunk 组合）。
      const fromMarkdown =
        typeof item.citationMarkdown === "string"
          ? parseKnowledgeCitationHref(item.citationMarkdown)
          : null;
      const ref: KnowledgeCitationRef | null =
        fromMarkdown ??
        (typeof item.docId === "string" && typeof item.chunkId === "string"
          ? {
              kbId: typeof item.kbId === "string" ? item.kbId : "",
              docId: item.docId,
              chunkId: item.chunkId,
              title: typeof item.title === "string" ? item.title : "",
            }
          : null);
      if (!ref) continue;
      const content = typeof item.content === "string" ? item.content : "";
      parsed.push({
        ...ref,
        preview: content.replace(/\s+/gu, " ").trim().slice(0, 96),
        contextHeader:
          typeof item.contextHeader === "string"
            ? item.contextHeader
            : typeof item.folderPath === "string"
              ? item.folderPath
              : "",
      });
    }
    if (parsed.length > 0) return parsed;
    // 结构化字段没命中，退到纯文本扫描（当前链路的实际形态）。
    const textSources = extractSourcesFromText(
      typeof record.rawOutput === "string"
        ? record.rawOutput
        : typeof record.outputPreview === "string"
          ? record.outputPreview
          : "",
    );
    if (textSources.length > 0) return textSources;
  }
  return [];
}

/**
 * 知识库引用弹窗。
 *
 * Agent 回答里的 `[标题](zcode-knowledge://cite?...)` 会被聊天 markdown 渲染器
 * 交给本组件：点击后按 docId 拉正文与分块，找到被引用的 chunk，在原文上下文里
 * 高亮展示。数据仍走本地网关（带本次启动的 token），不绕过 sidecar。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, BookOpen, LoaderCircle, X } from "lucide-react";

import {
  LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER,
  type LocalKnowledgeGatewayAuth,
} from "@zcode/shared";

import { cn } from "../components/lib/utils.js";
import { useOptionalPlatform } from "../hooks/usePlatform.js";
import { requestKnowledgeNavigation } from "../lib/knowledgeNavigation.js";
import { logger } from "../logger.js";
import { KnowledgeV4Markdown } from "./knowledge-v4-preview.jsx";

export interface KnowledgeCitationRef {
  kbId: string;
  docId: string;
  chunkId: string;
  title: string;
  /** 被引用正文的前 80 字符；chunk id 失效时用它重定位（见 parse 与 loadSource）。 */
  quote?: string;
}

/** 解析应用内引用链接；非法链接返回 null。 */
export function parseKnowledgeCitationHref(href: string | undefined): KnowledgeCitationRef | null {
  if (typeof href !== "string" || !href) return null;
  try {
    const url = new URL(href);
    const legacy = url.protocol === "zcode-knowledge:" && url.host === "cite";
    // https://reactor.invalid 是保留域名，永远不会真的联网；只作为应用内协议使用。
    // 用 https 形状是为了穿过 Markdown sanitize/harden 的协议白名单。
    const internal = url.host === "reactor.invalid" && url.pathname === "/knowledge-cite";
    if (!legacy && !internal) return null;
    const docId = url.searchParams.get("doc") ?? "";
    const chunkId = url.searchParams.get("chunk") ?? "";
    if (!docId || !chunkId) return null;
    return {
      kbId: url.searchParams.get("kb") ?? "",
      docId,
      chunkId,
      title: url.searchParams.get("title") ?? "",
      quote: url.searchParams.get("q") ?? "",
    };
  } catch {
    return null;
  }
}

interface CitationSource {
  title: string;
  fileName: string;
  text: string;
  chunkText: string;
  contextHeader: string;
  /** 分块已随重建索引换新 id，查不到原 chunk（引用是旧回答里的）。 */
  stale: boolean;
}

function readContentPayload(raw: unknown): { text: string; title: string; fileName: string } {
  if (!raw || typeof raw !== "object") return { text: "", title: "", fileName: "" };
  const outer = raw as { content?: unknown };
  const payload =
    outer.content && typeof outer.content === "object"
      ? (outer.content as Record<string, unknown>)
      : (raw as Record<string, unknown>);
  return {
    text: typeof payload.content === "string" ? payload.content : "",
    title: typeof payload.title === "string" ? payload.title : "",
    fileName: typeof payload.fileName === "string" ? payload.fileName : "",
  };
}

function buildExcerpt(docText: string, chunkText: string) {
  if (!chunkText) return null;
  const index = docText.indexOf(chunkText);
  if (index < 0) return { before: "", mark: chunkText, after: "" };
  const start = Math.max(0, index - 240);
  const end = Math.min(docText.length, index + chunkText.length + 240);
  return {
    before: `${start > 0 ? "…" : ""}${docText.slice(start, index)}`,
    mark: chunkText,
    after: `${docText.slice(index + chunkText.length, end)}${end < docText.length ? "…" : ""}`,
  };
}

export function KnowledgeCitationLink({
  citation,
  className,
  children,
  index,
}: {
  citation: KnowledgeCitationRef;
  className?: string;
  children?: ReactNode;
  /**
   * 句内引用的顺序编号（从 1 开始）。传入后渲染成紧凑角标 `[1]`，
   * 同一 chunk 在同一回复里复用同一编号；不传则退回原来的文字形态。
   */
  index?: number;
}) {
  const platform = useOptionalPlatform();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [source, setSource] = useState<CitationSource | null>(null);

  const loadSource = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const getAuth = platform?.getLocalKnowledgeGatewayAuth;
      const auth: LocalKnowledgeGatewayAuth | null = getAuth ? await getAuth() : null;
      if (!auth?.url) throw new Error("本地知识库引擎未启动");
      const headers = { [LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER]: auth.token };
      const base = `${auth.url}/api/knowledge/owned/documents/${encodeURIComponent(citation.docId)}`;
      const [contentResponse, chunksResponse] = await Promise.all([
        fetch(`${base}/content?maxChars=200000`, {
          headers,
          signal: AbortSignal.timeout(10_000),
        }),
        fetch(`${base}/chunks`, { headers, signal: AbortSignal.timeout(10_000) }),
      ]);
      if (!contentResponse.ok || !chunksResponse.ok) {
        throw new Error(`HTTP ${contentResponse.status}/${chunksResponse.status}`);
      }
      const content = readContentPayload(await contentResponse.json());
      const chunksPayload = (await chunksResponse.json()) as {
        chunks?: Array<Record<string, unknown>>;
      };
      const chunk = (chunksPayload.chunks ?? []).find(
        (item) => String(item["id"] ?? "") === citation.chunkId,
      );
      // chunk id 失效（文档重新解析后换新）时，用引用自带的正文指纹在现有分块里重定位：
      // 先找完整包含，再退到前 40 字符包含。命中后仍按新 chunk 渲染高亮。
      let relocated = chunk;
      if (!relocated && citation.quote) {
        const needle = citation.quote.replace(/\s+/gu, " ").trim();
        const pool = chunksPayload.chunks ?? [];
        const norm = (v: unknown) => String(v ?? "").replace(/\s+/gu, " ");
        relocated = pool.find((item) => norm(item["content"]).includes(needle));
        if (!relocated && needle.length > 40) {
          const short = needle.slice(0, 40);
          relocated = pool.find((item) => norm(item["content"]).includes(short));
        }
      }
      setSource({
        title: content.title || citation.title || "知识库引用",
        fileName: content.fileName,
        text: content.text,
        chunkText: String(relocated?.["content"] ?? ""),
        contextHeader: String(relocated?.["contextHeader"] ?? ""),
        // 修复原因（2026-12-03）：文档每次重新解析都会生成新的 chunk id，历史回答里的
        // 引用随之失效，弹窗只剩「没有找到引用片段」。带指纹（q）的引用可按正文重定位，
        // 重定位成功照常高亮；两者都失败才退回展示整篇原文开头并提示片段已过期。
        stale: !relocated,
      });
    } catch (loadError) {
      logger.warn("[knowledge-citation] 加载引用原文失败", loadError);
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, [citation.chunkId, citation.docId, citation.quote, citation.title, platform]);

  useEffect(() => {
    if (!open) return;
    void loadSource();
  }, [loadSource, open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const excerpt = useMemo(
    () => (source ? buildExcerpt(source.text, source.chunkText) : null),
    [source],
  );

  // 高亮块排在 240 字前文之后，弹窗默认停在顶部时它常在可视区外。
  // 修复原因（2026-12-06）：引用片段渲染完成后把滚动容器直接定位到高亮块，
  // 用户点引用即可看到标黄内容，不必再手动下滑。
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const markRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const mark = markRef.current;
    if (!open || !body || !mark) return;
    // 用 rect 差值而不是 offsetTop：不受 markdown 包装层 offsetParent 影响。
    const delta = mark.getBoundingClientRect().top - body.getBoundingClientRect().top;
    body.scrollTop += delta - 12; // 12px 约等于容器 py-3，保留一点上边距
  }, [excerpt, open]);

  /**
   * 浮层位置：贴着引用标记弹出，而不是居中遮住整屏。
   *
   * 用户要的是「点一下在旁边看原文」，所以按锚点计算坐标：优先放右侧，空间不够翻到左侧；
   * 垂直方向以锚点为中心，超出视口时夹紧。滚动/窗口变化时重算，避免浮层飘走。
   */
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);

  const updateAnchor = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const POPOVER_W = 420;
    const POPOVER_H = 320;
    const GAP = 8;
    const margin = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // 右侧放不下就翻到左侧；两侧都不够时贴右边。
    const rightSpace = vw - rect.right;
    const left = rightSpace >= POPOVER_W + GAP
      ? rect.right + GAP
      : rect.left - POPOVER_W - GAP >= margin
        ? rect.left - POPOVER_W - GAP
        : Math.max(margin, vw - POPOVER_W - margin);
    // 垂直方向以锚点顶部对齐，再夹到视口内。
    const top = Math.min(
      Math.max(margin, rect.top - 8),
      Math.max(margin, vh - POPOVER_H - margin),
    );
    setAnchor({ top, left });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    updateAnchor();
    window.addEventListener("resize", updateAnchor);
    window.addEventListener("scroll", updateAnchor, true);
    return () => {
      window.removeEventListener("resize", updateAnchor);
      window.removeEventListener("scroll", updateAnchor, true);
    };
  }, [open, updateAnchor]);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-expanded={open}
        className={cn(
          // 有编号时是紧凑角标：小圆角方块 + 上标基线，紧跟句末标点，不打断阅读。
          // 无编号时保留原来的虚线文字形态（兼容旧链接与单独使用场景）。
          index !== undefined
            ? "mx-0.5 inline-flex h-4 min-w-4 cursor-pointer items-center justify-center rounded-[3px] border border-foreground/25 bg-foreground/10 px-1 align-super text-[10px] font-semibold leading-none text-foreground shadow-sm transition-colors hover:border-foreground/40 hover:bg-foreground/20"
            : "cursor-pointer underline decoration-dotted underline-offset-2 hover:text-foreground",
          className,
        )}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        title={citation.title ? `查看引用原文：${citation.title}` : "查看引用原文"}
      >
        {index !== undefined ? index : (children ?? citation.title ?? "知识库引用")}
      </button>
      {open && anchor
        ? createPortal(
            <>
              {/* 透明遮罩：只负责「点外面关闭」，不压暗页面，保持上下文可读。 */}
              <div
                className="fixed inset-0 z-[99]"
                onMouseDown={(event) => {
                  event.preventDefault();
                  setOpen(false);
                }}
                role="presentation"
              />
              <div
                className="fixed z-[100] flex w-[420px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-lg border border-border bg-popover text-foreground shadow-xl"
                style={{ top: anchor.top, left: anchor.left }}
                role="dialog"
                aria-label={citation.title || "知识库引用"}
              >
                <header className="flex items-start gap-3 border-b border-border px-4 py-3">
                  <BookOpen className="mt-0.5 size-4 shrink-0 text-foreground-subtle" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-ui-sm font-medium">
                      {source?.title || citation.title || "知识库引用"}
                    </h2>
                    <p className="mt-0.5 truncate text-ui-xs text-foreground-subtle">
                      {source?.contextHeader || source?.fileName || "引用原文"}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      aria-label="在知识库中打开"
                      className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-ui-xs text-foreground-subtle transition-colors hover:bg-surface-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                      disabled={!citation.kbId}
                      onClick={() => {
                        setOpen(false);
                        const kb = encodeURIComponent(citation.kbId);
                        const doc = encodeURIComponent(citation.docId);
                        requestKnowledgeNavigation(`/knowledge/owned/${kb}?doc=${doc}`);
                      }}
                      title={citation.kbId ? "在知识库中打开原文" : "引用缺少知识库 ID，无法跳转"}
                      type="button"
                    >
                      <ArrowUpRight className="size-3.5" aria-hidden />
                      原文
                    </button>
                    <button
                      aria-label="关闭"
                      className="rounded-md p-1 text-foreground-subtle hover:bg-surface-hover hover:text-foreground"
                      onClick={() => setOpen(false)}
                      type="button"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </div>
                </header>
                <div
                  ref={bodyRef}
                  className="max-h-[260px] min-h-32 flex-1 overflow-auto px-4 py-3"
                >
                  {loading ? (
                    <div className="flex items-center gap-2 text-ui-sm text-foreground-subtle">
                      <LoaderCircle className="size-4 animate-spin" aria-hidden />
                      正在加载引用原文…
                    </div>
                  ) : error ? (
                    <p className="text-ui-sm text-destructive">加载引用失败：{error}</p>
                  ) : source?.stale && source.text ? (
                    <>
                      <p className="mb-2 text-ui-xs text-foreground-subtle">
                        引用片段已随文档重新解析失效，以下为原文开头。
                      </p>
                      <KnowledgeV4Markdown
                        className="ko-citation-md"
                        content={source.text.slice(0, 1600)}
                      />
                    </>
                  ) : excerpt ? (
                    // 修复原因（2026-12-03）：此前直接把原文当纯文本贴出来，`#`、`**`、`>`
                    // 等 Markdown 语法原样露出，看起来像「没渲染的源码」；改用阅读器同一套
                    // 渲染器后又要保住「被引用的那段要高亮」——所以三段分别渲染，
                    // 中间那段套一层高亮容器，而不是把整块降级成纯文本。
                    <div className="ko-citation-md">
                      {excerpt.before ? (
                        <KnowledgeV4Markdown content={excerpt.before} />
                      ) : null}
                      <div ref={markRef} className="ko-citation-md__mark">
                        <KnowledgeV4Markdown content={excerpt.mark} />
                      </div>
                      {excerpt.after ? (
                        <KnowledgeV4Markdown content={excerpt.after} />
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-ui-sm text-foreground-subtle">没有找到引用片段。</p>
                  )}
                </div>
              </div>
            </>,
            document.body,
          )
        : null}
    </>
  );
}

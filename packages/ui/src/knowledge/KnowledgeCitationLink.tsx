/**
 * 知识库引用弹窗。
 *
 * Agent 回答里的 `[标题](zcode-knowledge://cite?...)` 会被聊天 markdown 渲染器
 * 交给本组件：点击后按 docId 拉正文与分块，找到被引用的 chunk，在原文上下文里
 * 高亮展示。数据仍走本地网关（带本次启动的 token），不绕过 sidecar。
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BookOpen, LoaderCircle, X } from "lucide-react";

import {
  LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER,
  type LocalKnowledgeGatewayAuth,
} from "@zcode/shared";

import { cn } from "../components/lib/utils.js";
import { useOptionalPlatform } from "../hooks/usePlatform.js";
import { logger } from "../logger.js";

export interface KnowledgeCitationRef {
  kbId: string;
  docId: string;
  chunkId: string;
  title: string;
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
}: {
  citation: KnowledgeCitationRef;
  className?: string;
  children?: ReactNode;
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
      setSource({
        title: content.title || citation.title || "知识库引用",
        fileName: content.fileName,
        text: content.text,
        chunkText: String(chunk?.["content"] ?? ""),
        contextHeader: String(chunk?.["contextHeader"] ?? ""),
      });
    } catch (loadError) {
      logger.warn("[knowledge-citation] 加载引用原文失败", loadError);
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, [citation.chunkId, citation.docId, citation.title, platform]);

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

  return (
    <>
      <button
        type="button"
        className={cn(
          "cursor-pointer underline decoration-dotted underline-offset-2 hover:text-foreground",
          className,
        )}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
        title="查看引用原文"
      >
        {children ?? citation.title ?? "知识库引用"}
      </button>
      {open
        ? createPortal(
            <div
              className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setOpen(false);
              }}
              role="presentation"
            >
              <div
                aria-modal="true"
                className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-popover text-foreground shadow-2xl"
                role="dialog"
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
                  <button
                    aria-label="关闭"
                    className="rounded-md p-1 text-foreground-subtle hover:bg-surface-hover hover:text-foreground"
                    onClick={() => setOpen(false)}
                    type="button"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </header>
                <div className="min-h-32 flex-1 overflow-auto px-4 py-3">
                  {loading ? (
                    <div className="flex items-center gap-2 text-ui-sm text-foreground-subtle">
                      <LoaderCircle className="size-4 animate-spin" aria-hidden />
                      正在加载引用原文…
                    </div>
                  ) : error ? (
                    <p className="text-ui-sm text-destructive">加载引用失败：{error}</p>
                  ) : excerpt ? (
                    <p className="whitespace-pre-wrap break-words text-ui-sm leading-7 text-foreground">
                      {excerpt.before}
                      <mark className="rounded bg-warning-surface px-0.5 text-warning-surface-foreground">
                        {excerpt.mark}
                      </mark>
                      {excerpt.after}
                    </p>
                  ) : (
                    <p className="text-ui-sm text-foreground-subtle">没有找到引用片段。</p>
                  )}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

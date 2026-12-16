import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, hasKnowledgeDirectoryPicker, selectKnowledgeDirectory } from "./kb-api.js";
import { showConfirm, showPrompt } from "./kb-modal.js";
import KnowledgeForceGraph from "./knowledge-force-graph.jsx";
import KnowledgeGraphCanvas from "./knowledge-graph-canvas.jsx";
import KnowledgeGlobalSettings from "./knowledge-global-settings.jsx";
import {
  folderPathFromRelative,
  shouldSkipKnowledgeDir,
  shouldSkipKnowledgeRelPath,
} from "./knowledge-file-filter.js";
import { collectEmbeddingModelOptions } from "./model-classification.js";
import { setPendingSettingsSection } from "@/lib/settingsNavigation.js";
import {
  isDefaultOpenBase,
  onDefaultOpenBasesChange,
  toggleDefaultOpenBase,
} from "./defaultOpenKnowledgeBases.js";
import { FileTypeIcon, fileExtLabel } from "./fileIcons.jsx";
import { KnowledgeHubLayout } from "./knowledge-owned-hub.jsx";
import {
  DocumentChunksPanel,
  DocumentToc,
  KnowledgeRailCards,
  parseMarkdownHeadings,
  scrollToHeading,
  useReaderMarkdownEnhance,
} from "./knowledge-owned-reader.jsx";
import { locateTextInContainer } from "./knowledge-chunk-locate.js";
import {
  collectDocMatches,
  focusDocMatch,
} from "./knowledge-doc-find.js";
import {
  findOwnedDocByWorkspacePath,
  isKnowledgeBinaryOriginal,
  KnowledgeOriginalFilePreview,
  KnowledgeV4FileTree,
  KnowledgeV4Markdown,
} from "./knowledge-v4-preview.jsx";
import { syncKnowledgeAsideForDetail } from "./knowledge-owned-aside.js";
// [本地定制] 知识库主样式表。EvoFlow 原工程靠全局 CSS 入口聚合，
// 本仓按模块 import —— 早期只搬了 knowledge-source-tabs.css，
// 这份 121KB 的 knowledge-owned.css 漏掉后，整个知识库页面**没有任何样式**，
// 界面上是一堆无排版纯文本。
// 主题桥接必须在主样式之前：它定义 knowledge-owned.css 依赖的 --bg-* / --text-* token。
import "./knowledge-theme-bridge.css";
import "./knowledge-owned.css";
import "./knowledge-source-tabs.css";

/**
 * 逐行 diff（M3 版本对比）：返回 [{type:"same"|"add"|"del", text}]。
 * LCS 动态规划，行数上限 400；超过就退化成「整段删除 + 整段新增」，
 * 避免在浏览器里 O(n²) 卡死。
 */
function diffWikiLines(oldText, newText) {
  const oldLines = String(oldText || "").split("\n");
  const newLines = String(newText || "").split("\n");
  if (oldLines.length > 400 || newLines.length > 400) {
    return [
      ...oldLines.map((text) => ({ type: "del", text })),
      ...newLines.map((text) => ({ type: "add", text })),
    ];
  }
  const n = oldLines.length;
  const m = newLines.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] =
        oldLines[i] === newLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      out.push({ type: "same", text: oldLines[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: "del", text: oldLines[i] });
      i += 1;
    } else {
      out.push({ type: "add", text: newLines[j] });
      j += 1;
    }
  }
  while (i < n) {
    out.push({ type: "del", text: oldLines[i] });
    i += 1;
  }
  while (j < m) {
    out.push({ type: "add", text: newLines[j] });
    j += 1;
  }
  return out;
}

/** 把 [[slug|label]] 转成 hash 链接，交给完整 Markdown 渲染器处理。 */
function wikiLinksToMarkdown(bodyMd) {
  return String(bodyMd || "").replace(
    /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
    (_match, rawSlug, rawLabel) => {
      const slug = String(rawSlug || "").trim();
      const label = String(rawLabel || slug).trim();
      return `[${label}](#wiki-${encodeURIComponent(slug)})`;
    },
  );
}

/**
 * Wiki 正文预览：复用 KnowledgeV4Markdown，保留表格/粗体/代码块等完整格式；
 * 只拦截 #wiki- 链接，转成内部页面跳转。
 */
function WikiBodyPreview({ bodyMd, onOpen }) {
  const content = useMemo(() => wikiLinksToMarkdown(bodyMd), [bodyMd]);
  const handleClick = useCallback(
    (event) => {
      // MessageResponse 把内部链接渲染成带 title 的 span，而不是 a[href]；两种都兼容。
      const target = event.target?.closest?.('[title^="#wiki-"], a[href^="#wiki-"]');
      if (!target) return;
      event.preventDefault();
      const raw = target.getAttribute("title") || target.getAttribute("href") || "";
      onOpen(decodeURIComponent(raw.slice("#wiki-".length)));
    },
    [onOpen],
  );
  return (
    <div className="ko-wiki-preview" onClick={handleClick}>
      <KnowledgeV4Markdown content={content} />
    </div>
  );
}

/**
 * 知识图谱（G1/G2）UI 总开关。
 *
 * [Reactor 适配] EvoFlow 原版依赖 react-force-graph-2d + graph-layout 模块，
 * 本次没有搬那套重型依赖；改用第一方 `knowledge-force-graph.jsx` 的
 * 确定性力导向 SVG（Wiki 链接图 / 文档链接图 / 实体图都兼容）。
 */
const KB_GRAPH_UI_ENABLED = true;

/**
 * 进库时自动比对磁盘与索引的文档数上限。
 *
 * `kb.sync.preview` 会 rglob 整个同步源目录；几千文件的目录有明显耗时，
 * 超过这个数量就不自动比对，改由用户点「再同步」时按需计算。
 */
const SYNC_DIFF_MAX_DOCS = 800;

// 图组件本身很轻（纯 SVG，无额外依赖），直接静态挂载；保留 Lazy 名字，
// 避免改动下方已有的渲染分支与 Suspense 结构。
const LazyKnowledgeForceGraph = KnowledgeForceGraph;

function openModelsEmbeddingSettings() {
  setPendingSettingsSection("knowledge");
  window.location.hash = "#/settings";
}

/**
 * 文档的索引状态（2026-12-03）。
 *
 * 库里每个文档有三个独立状态：parseStatus（解析）、indexStatus（索引）、
 * vectorStatus（向量）。之前界面上只在打开后的小圆点里体现一部分，
 * 文件树里完全看不到——用户无法判断「哪个能搜、哪个还没建好」。
 *
 * 这里归并成一个三态：
 * - `ready`：解析完成 + 索引就绪（关键词可搜）
 * - `partial`：关键词可搜但向量降级（语义检索不可用，仍能搜到）
 * - `busy`：排队或处理中
 * - `failed`：解析或索引失败
 */
function docIndexState(doc) {
  const parse = String(doc?.parseStatus || "");
  const index = String(doc?.indexStatus || "");
  const vector = String(doc?.vectorStatus || "");
  const chunks = Number(doc?.chunkCount || 0);
  const detail =
    `解析：${parse || "—"} · 索引：${index || "—"} · 向量：${vector || "—"}` +
    (chunks ? ` · ${chunks} 块` : "");
  if (parse === "failed" || index === "failed") return { kind: "failed", detail };
  if (parse === "pending" || parse === "processing" || index === "processing") {
    return { kind: "busy", detail };
  }
  if (parse === "completed" && index === "ready") {
    // 向量降级不影响关键词检索，单独标出来提醒语义检索不可用。
    return { kind: vector === "ready" ? "ready" : "partial", detail };
  }
  return { kind: "pending", detail };
}

/** Prefer fileName in trees/headers — folder path already lives in the left rail. */
function docDisplayName(doc) {
  const fileName = String(doc?.fileName || "").trim();
  if (fileName) return fileName;
  const title = String(doc?.title || "").trim();
  if (title) return title;
  return String(doc?.id || "文档");
}

function IconPencil() {
  return (
    <svg fill="none" height="14" viewBox="0 0 16 16" width="14" aria-hidden="true">
      <path
        d="M11.3 1.7a1.5 1.5 0 0 1 2.12 0l.88.88a1.5 1.5 0 0 1 0 2.12L6.2 12.8 2 14l1.2-4.2z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.4"
      />
    </svg>
  );
}

function IconTrash() {
  return (
    <svg fill="none" height="14" viewBox="0 0 16 16" width="14" aria-hidden="true">
      <path
        d="M3.5 4.5h9M6 4.5V3.2A1.2 1.2 0 0 1 7.2 2h1.6A1.2 1.2 0 0 1 10 3.2v1.3M4.5 4.5l.6 8.2A1.2 1.2 0 0 0 6.3 14h3.4a1.2 1.2 0 0 0 1.2-1.1l.6-8.2"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.4"
      />
    </svg>
  );
}

function IconChunks() {
  return (
    <svg fill="none" height="14" viewBox="0 0 16 16" width="14" aria-hidden="true">
      <path
        d="M2.5 3.5h11M2.5 8h11M2.5 12.5h7"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.4"
      />
    </svg>
  );
}

function formatSyncBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}

function SyncPreviewModal({
  open,
  loading,
  plan,
  path,
  mode,
  pruneMissing,
  onPruneChange,
  busy,
  error,
  onClose,
  onConfirm,
  onRetry,
}) {
  if (!open) return null;
  const createTotal = Number(plan?.createTotal || 0);
  const updateTotal = Number(plan?.updateTotal || 0);
  const pruneTotal = Number(plan?.pruneTotal || 0);
  const unchanged = Number(plan?.unchanged || 0);
  const skipped = Number(plan?.skipped || 0);
  const hasChanges = Boolean(plan?.hasChanges);
  const title = mode === "import" ? "核对导入清单" : "核对同步清单";
  const confirmLabel = mode === "import" ? "确认导入" : "确认同步";
  const canClose = !busy && !loading;

  const Section = ({ kind, label, total, items }) => {
    if (!total) return null;
    const sample = Array.isArray(items) ? items : [];
    const more = Math.max(0, total - sample.length);
    return (
      <section className={`ko-sync-preview__section is-${kind}`}>
        <header>
          <strong>{label}</strong>
          <span>{total}</span>
        </header>
        <ul>
          {sample.map((item) => (
            <li key={`${kind}:${item.relPath || item.fileName}`}>
              <code title={item.relPath}>{item.relPath || item.fileName}</code>
              {item.sizeBytes != null ? (
                <span className="ko-sync-preview__size">{formatSyncBytes(item.sizeBytes)}</span>
              ) : null}
            </li>
          ))}
        </ul>
        {more > 0 ? <p className="ko-sync-preview__more">…还有 {more} 项未列出</p> : null}
      </section>
    );
  };

  return (
    <div
      className="ko-modal-backdrop"
      onMouseDown={(e) => {
        // Only the dimmed backdrop closes; ignore dialog clicks and opening click-through.
        if (e.target !== e.currentTarget || !canClose) return;
        onClose?.();
      }}
      role="presentation"
    >
      <div
        className="ko-modal ko-sync-preview"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ko-sync-preview-title"
      >
        <h2 id="ko-sync-preview-title">{title}</h2>
        <p className="ko-modal__hint ko-sync-preview__path" title={path || plan?.sourcePath || ""}>
          源目录：{path || plan?.sourcePath || "—"}
        </p>
        {loading ? (
          <p className="ko-modal__hint">正在扫描本地文件夹与知识库差异…</p>
        ) : error ? (
          <div className="ko-sync-preview__error">
            <p className="ko-modal__hint is-warn">{error}</p>
            <button className="ko-btn" disabled={busy} onClick={onRetry} type="button">
              重试扫描
            </button>
          </div>
        ) : plan ? (
          <>
            <div className="ko-sync-preview__stats" aria-label="同步差异摘要">
              <div>
                <strong>{createTotal}</strong>
                <span>新增</span>
              </div>
              <div>
                <strong>{updateTotal}</strong>
                <span>更新</span>
              </div>
              <div>
                <strong>{unchanged}</strong>
                <span>未变</span>
              </div>
              <div>
                <strong>{pruneTotal}</strong>
                <span>将清理</span>
              </div>
              <div>
                <strong>{skipped}</strong>
                <span>已跳过</span>
              </div>
            </div>
            {!hasChanges ? (
              <p className="ko-modal__hint">没有需要同步的变更。仍可确认以刷新记住的源路径。</p>
            ) : null}
            <div className="ko-sync-preview__lists">
              <Section kind="create" label="将新增" total={createTotal} items={plan.create} />
              <Section kind="update" label="将更新" total={updateTotal} items={plan.update} />
              <Section
                kind="prune"
                label="源中已删除（可选清理）"
                total={pruneTotal}
                items={plan.prune}
              />
            </div>
            <label className="ko-modal__toggle">
              <input
                checked={Boolean(pruneMissing)}
                disabled={busy || pruneTotal === 0}
                onChange={(e) => onPruneChange?.(e.target.checked)}
                type="checkbox"
              />
              <span>
                同步后清理知识库中源目录已不存在的文档{pruneTotal ? `（${pruneTotal}）` : ""}
              </span>
            </label>
          </>
        ) : (
          <p className="ko-modal__hint is-warn">未能生成同步清单</p>
        )}
        <div className="ko-modal__actions">
          <button className="ko-btn" disabled={!canClose} onClick={onClose} type="button">
            取消
          </button>
          <button
            className="ko-btn primary"
            disabled={busy || loading || !plan || Boolean(error)}
            onClick={onConfirm}
            type="button"
          >
            {busy ? "同步中…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Human label for kb_jobs.type — index vs summary must stay distinct. */
function jobTypeLabel(type) {
  const t = String(type || "").trim();
  if (t === "parse_index" || t === "reindex") return "索引";
  if (t === "summary_doc") return "摘要";
  if (t === "wiki_ingest" || t === "wiki_finalize") return "Wiki";
  if (t === "kg_extract") return "图谱";
  return t || "任务";
}

function jobTypeClass(type) {
  const t = String(type || "").trim();
  if (t === "parse_index" || t === "reindex") return "index";
  if (t === "summary_doc") return "summary";
  if (t === "wiki_ingest" || t === "wiki_finalize") return "wiki";
  if (t === "kg_extract") return "kg";
  return "other";
}

function jobProgressText(job) {
  const p = job?.progress && typeof job.progress === "object" ? job.progress : {};
  const msg = String(p.message || "").trim();
  const pct = Number(p.percent);
  if (msg && Number.isFinite(pct) && pct > 0) return `${msg} · ${Math.round(pct)}%`;
  if (msg) return msg;
  if (Number.isFinite(pct) && pct > 0) return `${Math.round(pct)}%`;
  if (String(job?.state || "") === "running") return "处理中…";
  return "等待中";
}

function jobDocLabel(job, docsById) {
  const title = String(job?.docTitle || "").trim();
  if (title) return title;
  const did = String(job?.docId || job?.doc_id || "").trim();
  if (did && docsById?.[did]) {
    const d = docsById[did];
    return String(d.title || d.fileName || did).trim() || did;
  }
  return did ? `文档 ${did.slice(0, 10)}…` : "库级任务";
}

/** Map legacy English reclaim errors (and new Chinese ones) to a clear UI line. */
function jobErrorHeadline(raw) {
  const s = String(raw || "").trim();
  if (!s) return "任务失败，但服务端没有返回详细原因。";
  if (/retry budget exhausted|多次超时.*停止重试|多次超时.*用尽重试/i.test(s)) {
    return "处理失败：任务多次超时，已停止重试（可点下方「重试」再跑）";
  }
  if (/reclaimed stale running job|任务超时.*重新排队/i.test(s)) {
    return "任务超时未完成，已重新排队";
  }
  if (/task timed out repeatedly/i.test(s)) {
    return "处理失败：任务多次超时，已停止重试";
  }
  return s.split("\n[traceback] ")[0] || s;
}

function HitAssets({ assets }) {
  const list = Array.isArray(assets) ? assets : [];
  const [urls, setUrls] = useState({});
  useEffect(() => {
    let cancelled = false;
    const created = [];
    (async () => {
      const next = {};
      for (const a of list.slice(0, 4)) {
        try {
          const u = await api.fetchOwnedKnowledgeAssetObjectUrl(a.id);
          created.push(u);
          if (!cancelled) next[a.id] = u;
        } catch {
          /* ignore */
        }
      }
      if (!cancelled) setUrls(next);
    })();
    return () => {
      cancelled = true;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [list.map((a) => a.id).join("|")]);
  if (!list.length) return null;
  return (
    <div className="ko-hit-assets">
      {list.slice(0, 4).map((a) =>
        urls[a.id] ? (
          <img alt={a.alt || "图片"} key={a.id} src={urls[a.id]} title={a.alt || a.id} />
        ) : (
          <span className="ko-badge" key={a.id}>
            {a.alt || "图片"}
          </span>
        ),
      )}
    </div>
  );
}

function parseOwnedRoute() {
  const raw = String(window.location.hash || "").replace(/^#/, "") || "/knowledge/owned";
  const queryStart = raw.indexOf("?");
  const path = queryStart >= 0 ? raw.slice(0, queryStart) : raw;
  const query = new URLSearchParams(queryStart >= 0 ? raw.slice(queryStart + 1) : "");
  const docId = query.get("doc") || "";
  if (
    path === "/knowledge" ||
    path === "/knowledge/" ||
    path === "/knowledge/owned" ||
    path === "/knowledge/owned/"
  ) {
    return { view: "list", kbId: "", docId };
  }
  const m = path.match(/^\/knowledge\/owned\/([^/]+)$/);
  if (m && m[1]) {
    return { view: "detail", kbId: decodeURIComponent(m[1]), docId };
  }
  // Legacy: /knowledge/:id (when not vaults) → treat as owned detail
  const legacy = path.match(/^\/knowledge\/([^/]+)$/);
  if (legacy && legacy[1] && legacy[1] !== "vaults" && legacy[1] !== "owned") {
    return { view: "detail", kbId: decodeURIComponent(legacy[1]), docId };
  }
  return { view: "list", kbId: "", docId };
}

function goOwnedList() {
  window.location.hash = "/knowledge/owned";
}

function goOwnedDetail(kbId) {
  if (!kbId) {
    goOwnedList();
    return;
  }
  window.location.hash = `/knowledge/owned/${encodeURIComponent(kbId)}`;
}

/** Keep one doc per folderPath+fileName (newest updatedAt wins). */
function dedupeDocsByRelPath(docs) {
  const best = new Map();
  for (const doc of docs || []) {
    const folder = String(doc.folderPath || "")
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "");
    const name = String(doc.fileName || doc.title || doc.id || "").trim();
    const key = `${folder}\0${name}`;
    const prev = best.get(key);
    if (!prev) {
      best.set(key, doc);
      continue;
    }
    const prevTs = String(prev.updatedAt || prev.createdAt || "");
    const nextTs = String(doc.updatedAt || doc.createdAt || "");
    if (nextTs >= prevTs) best.set(key, doc);
  }
  return Array.from(best.values());
}

/** Build Lexiang-like folder tree from documents' folderPath + explicit folders. */
function buildDocTree(docs, folders) {
  const root = { type: "folder", name: "", path: "", children: [], docs: [] };
  const pathHasSkippedDir = (rawPath) => {
    const parts = String(rawPath || "")
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean);
    return parts.some((part) => shouldSkipKnowledgeDir(part));
  };
  const ensureFolder = (rawPath) => {
    const raw = String(rawPath || "")
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "");
    if (!raw) return root;
    if (pathHasSkippedDir(raw)) return null;
    const parts = raw.split("/").filter(Boolean);
    let node = root;
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      let child = node.children.find((c) => c.type === "folder" && c.name === part);
      if (!child) {
        child = { type: "folder", name: part, path: acc, children: [], docs: [] };
        node.children.push(child);
      }
      node = child;
    }
    return node;
  };
  for (const f of folders || []) {
    const node = ensureFolder(f.path || f);
    // 显式创建的文件夹即使还没有文档也要保留：否则「新建文件夹」成功后
    // 树里什么都不出现，用户会以为操作失败（pruneEmpty 会把空节点剪掉）。
    if (node && (f.explicit ?? true)) node.explicit = true;
  }
  for (const doc of docs || []) {
    const node = ensureFolder(doc.folderPath);
    if (node) node.docs.push(doc);
  }
  // Drop empty folders unless the user explicitly created them.
  const pruneEmpty = (n) => {
    n.children = n.children
      .map(pruneEmpty)
      .filter((c) => c.children.length > 0 || c.docs.length > 0 || c.explicit === true);
    return n;
  };
  pruneEmpty(root);
  const sortNode = (n) => {
    n.children.sort((a, b) => a.name.localeCompare(b.name, "zh"));
    n.docs.sort((a, b) => {
      const so = Number(a.sortOrder || 0) - Number(b.sortOrder || 0);
      if (so !== 0) return so;
      return String(a.title || a.fileName || "").localeCompare(
        String(b.title || b.fileName || ""),
        "zh",
      );
    });
    n.children.forEach(sortNode);
  };
  sortNode(root);
  return root;
}

function IconFolder() {
  return (
    <svg fill="currentColor" height="16" viewBox="0 0 16 16" width="16" aria-hidden="true">
      <path d="M7 2c.325 0 .64.105.9.3l1.2.9c.26.195.575.3.9.3h3a2 2 0 0 1 2 2V12l-.01.204a2 2 0 0 1-1.786 1.785L13 14H3l-.204-.01A2 2 0 0 1 1 12V4a2 2 0 0 1 2-2z" />
    </svg>
  );
}

function IconFile({ active }) {
  return (
    <svg fill="none" height="16" viewBox="0 0 16 16" width="16" aria-hidden="true">
      <path
        d="M2 3a2 2 0 0 1 2-2h4.757a3 3 0 0 1 2.122.879L13.12 4.12A3 3 0 0 1 14 6.243V13a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z"
        fill={active ? "#0064DB" : "currentColor"}
        opacity={active ? 0.08 : 0}
      />
      <path
        d="M9.054 1.015a3 3 0 0 1 1.825.864L13.12 4.12A3 3 0 0 1 14 6.242V13a2 2 0 0 1-1.796 1.99L12 15H4a2 2 0 0 1-1.99-1.796L2 13V3a2 2 0 0 1 2-2h4.758zM4 2.2a.8.8 0 0 0-.8.8v10a.8.8 0 0 0 .8.8h8a.8.8 0 0 0 .8-.8V6.242a1.8 1.8 0 0 0-.527-1.272L10.03 2.728A1.8 1.8 0 0 0 8.758 2.2z"
        fill={active ? "#0064DB" : "currentColor"}
      />
    </svg>
  );
}

function IconChevron({ open }) {
  return open ? (
    <svg fill="currentColor" height="14" viewBox="0 0 12 12" width="14" aria-hidden="true">
      <path d="M9.924 3.958a.6.6 0 0 1 0 .847L7.299 7.43a1.836 1.836 0 0 1-2.598 0L2.076 4.805a.599.599 0 1 1 .848-.847l2.625 2.625a.64.64 0 0 0 .902 0l2.625-2.625a.6.6 0 0 1 .848 0" />
    </svg>
  ) : (
    <svg fill="currentColor" height="14" viewBox="0 0 12 12" width="14" aria-hidden="true">
      <path d="M7.761 7.052a1.425 1.425 0 0 0 0-2.015L4.844 2.12a.599.599 0 1 0-.847.847l2.916 2.917a.225.225 0 0 1 0 .319L3.997 9.12a.599.599 0 1 0 .847.847z" />
    </svg>
  );
}

function CatalogTreeNodes({
  node,
  level,
  expanded,
  onToggle,
  selectedDocId,
  onSelectDoc,
  onRenameFolder,
  onDeleteFolder,
  onMoveDoc,
  onCreateSubfolder,
  onDropDoc,
  onDropFolder,
  dragDocId,
  setDragDocId,
  dragFolderPath,
  setDragFolderPath,
}) {
  return (
    <>
      {node.children.map((folder) => {
        const open = expanded.has(folder.path);
        const hasKids = folder.children.length > 0 || folder.docs.length > 0;
        const dragging = dragFolderPath === folder.path;
        return (
          <div key={`f:${folder.path}`}>
            <div
              className={`ko-tree-item${dragging ? " is-dragging" : ""}`}
              draggable
              style={{ "--level": level }}
              title={`${folder.name}（可拖拽到其他文件夹）`}
              onDragStart={(e) => {
                e.dataTransfer.setData("text/ko-folder-path", folder.path);
                e.dataTransfer.effectAllowed = "move";
                setDragFolderPath?.(folder.path);
                setDragDocId?.("");
              }}
              onDragEnd={() => setDragFolderPath?.("")}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                e.currentTarget.classList.add("is-drop");
              }}
              onDragLeave={(e) => e.currentTarget.classList.remove("is-drop")}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.classList.remove("is-drop");
                const folderFrom = e.dataTransfer.getData("text/ko-folder-path") || dragFolderPath;
                const docId = e.dataTransfer.getData("text/ko-doc-id") || dragDocId;
                if (folderFrom) {
                  if (folderFrom !== folder.path) {
                    onDropFolder?.({ fromPath: folderFrom, parentPath: folder.path });
                  }
                  return;
                }
                if (docId) onDropDoc?.({ docId, folderPath: folder.path });
              }}
            >
              <button
                className="ko-tree-chevron"
                disabled={!hasKids}
                onClick={() => onToggle(folder.path)}
                type="button"
                title={open ? "收起" : "展开"}
              >
                {hasKids ? (
                  <IconChevron open={open} />
                ) : (
                  <span className="ko-tree-chevron-spacer" />
                )}
              </button>
              <button
                className="ko-tree-label"
                onClick={() => onToggle(folder.path)}
                title={folder.name}
                type="button"
              >
                <span className="ko-tree-type-icon">
                  <IconFolder />
                </span>
                <span className="ko-tree-title">{folder.name}</span>
              </button>
              <div className="ko-tree-ops">
                <button
                  className="ko-tree-op"
                  onClick={() => onCreateSubfolder?.(folder.path)}
                  title="新建子文件夹"
                  type="button"
                >
                  +
                </button>
                <button
                  className="ko-tree-op"
                  onClick={() => onRenameFolder?.(folder.path, folder.name)}
                  title="重命名"
                  type="button"
                >
                  改
                </button>
                <button
                  className="ko-tree-op"
                  onClick={() => onDeleteFolder?.(folder.path)}
                  title="删除文件夹"
                  type="button"
                >
                  删
                </button>
              </div>
            </div>
            {open ? (
              <CatalogTreeNodes
                dragDocId={dragDocId}
                dragFolderPath={dragFolderPath}
                expanded={expanded}
                level={level + 1}
                node={folder}
                onCreateSubfolder={onCreateSubfolder}
                onDeleteFolder={onDeleteFolder}
                onDropDoc={onDropDoc}
                onDropFolder={onDropFolder}
                onMoveDoc={onMoveDoc}
                onRenameFolder={onRenameFolder}
                onSelectDoc={onSelectDoc}
                onToggle={onToggle}
                selectedDocId={selectedDocId}
                setDragDocId={setDragDocId}
                setDragFolderPath={setDragFolderPath}
              />
            ) : null}
          </div>
        );
      })}
      {node.docs.map((doc) => {
        const active = doc.id === selectedDocId;
        const title = docDisplayName(doc);
        const extIdx = title.lastIndexOf(".");
        const stem = extIdx > 0 ? title.slice(0, extIdx) : title;
        const ext = extIdx > 0 ? title.slice(extIdx) : "";
        return (
          <div
            className={`ko-tree-item${active ? " is-active" : ""}${dragDocId === doc.id ? " is-dragging" : ""}`}
            draggable
            key={doc.id}
            style={{ "--level": level }}
            onDragStart={(e) => {
              e.dataTransfer.setData("text/ko-doc-id", doc.id);
              e.dataTransfer.effectAllowed = "move";
              setDragDocId?.(doc.id);
              setDragFolderPath?.("");
            }}
            onDragEnd={() => setDragDocId?.("")}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              e.currentTarget.classList.add("is-drop");
            }}
            onDragLeave={(e) => e.currentTarget.classList.remove("is-drop")}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              e.currentTarget.classList.remove("is-drop");
              const folderFrom = e.dataTransfer.getData("text/ko-folder-path") || dragFolderPath;
              if (folderFrom) {
                // Drop folder onto a doc → move folder to that doc's parent folder
                const parent = String(doc.folderPath || "");
                onDropFolder?.({ fromPath: folderFrom, parentPath: parent });
                return;
              }
              const id = e.dataTransfer.getData("text/ko-doc-id") || dragDocId;
              if (id && id !== doc.id) onDropDoc?.({ docId: id, beforeDocId: doc.id });
            }}
          >
            <span className="ko-tree-chevron-spacer" />
            <button
              className={`ko-tree-label${active ? " is-active" : ""}`}
              onClick={() => onSelectDoc(doc.id)}
              title={`${title}（可拖拽排序/移入文件夹）`}
              type="button"
            >
              <span className="ko-tree-type-icon">
                <IconFile active={active} />
              </span>
              <span className="ko-tree-title">
                <span className="ko-tree-title__stem">{stem}</span>
                {ext ? <span className="ko-tree-title__ext">{ext}</span> : null}
              </span>
            </button>
            <div className="ko-tree-ops">
              <button
                className="ko-tree-op"
                onClick={() => onMoveDoc?.(doc)}
                title="移动到文件夹"
                type="button"
              >
                移
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}

function ManualNoteModal({
  title,
  onTitleChange,
  body,
  onBodyChange,
  onSubmit,
  onClose,
  busy,
  heading = "手写 Markdown",
  titleReadOnly = false,
}) {
  // ESC closes; backdrop click closes. Body scroll is locked while open.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return (
    <div
      aria-modal="true"
      className="ko-manual-modal"
      data-testid="ko-manual-modal"
      onMouseDown={(e) => {
        // Click on the backdrop (not the panel) closes.
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
    >
      <div className="ko-manual-modal__panel">
        <header className="ko-manual-modal__head">
          <h2>{heading}</h2>
          <button
            aria-label="关闭"
            className="ko-manual-modal__close"
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </header>
        <div className="ko-manual-modal__body">
          <input
            autoFocus={!titleReadOnly}
            className="ko-manual-modal__title"
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder="标题"
            readOnly={titleReadOnly}
            type="text"
            value={title}
          />
          <textarea
            className="ko-manual-modal__textarea"
            onChange={(e) => onBodyChange(e.target.value)}
            placeholder="正文 Markdown…（⌘/Ctrl+Enter 保存，Esc 取消）"
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                if (!busy && String(title || "").trim() && String(body || "").trim()) {
                  onSubmit();
                }
              }
            }}
            rows={18}
            value={body}
          />
        </div>
        <footer className="ko-manual-modal__foot">
          <span className="ko-manual-modal__hint">保存后会自动进入索引</span>
          <div className="ko-manual-modal__actions">
            <button className="ko-btn" onClick={onClose} type="button">
              取消
            </button>
            <button
              className="ko-btn primary"
              disabled={busy || !String(title || "").trim() || !String(body || "").trim()}
              onClick={onSubmit}
              type="button"
            >
              保存并索引
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

function SearchPanel({
  query,
  onQuery,
  onSearch,
  busy,
  hits,
  tagFilter,
  onTagFilter,
  kbTags,
  searchMode,
  onSearchMode,
  onOpenDoc,
  onOpenWikiPage,
  rerankStatus,
  kbId,
  docTitles = [],
  onSearchWith,
}) {
  // 检索历史（2026-12-13）：这一页原来只有输入框，进来不知道搜什么。
  // 用 localStorage 按库存最近 6 条，空态直接给「最近搜过的」和「用文档标题试」。
  const historyKey = `ko.search.history.${kbId || "default"}`;
  const [history, setHistory] = useState([]);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(historyKey);
      setHistory(raw ? JSON.parse(raw).slice(0, 6) : []);
    } catch {
      setHistory([]);
    }
  }, [historyKey]);

  const remember = useCallback(
    (text) => {
      const value = String(text || "").trim();
      if (!value) return;
      setHistory((prev) => {
        const next = [value, ...prev.filter((item) => item !== value)].slice(0, 6);
        try {
          window.localStorage.setItem(historyKey, JSON.stringify(next));
        } catch {
          /* 隐私模式写不进去就算了 */
        }
        return next;
      });
    },
    [historyKey],
  );

  useEffect(() => {
    if (!busy && hits?.length) remember(query);
  }, [busy, hits, query, remember]);

  const runQuery = (text) => {
    const value = String(text || "").trim();
    if (!value) return;
    onQuery(value);
    if (onSearchWith) onSearchWith(value);
    else onSearch();
  };

  const suggestions = [
    ...history.map((item) => ({ key: `h:${item}`, label: item, kind: "最近" })),
    ...docTitles
      .filter((title) => title && !history.includes(title))
      .slice(0, 3)
      .map((title) => ({ key: `d:${title}`, label: title, kind: "试试" })),
  ].slice(0, 8);

  return (
    <div className="ko-search" data-testid="ko-search-panel">
      <div className="ko-search__bar">
        <div className="ko-search__modes" role="group" aria-label="检索模式">
          {[
            { id: "hybrid", label: "混合" },
            { id: "keyword", label: "关键词" },
            { id: "semantic", label: "语义" },
          ].map((m) => (
            <button
              className={`ko-search__mode${searchMode === m.id ? " is-active" : ""}`}
              key={m.id}
              onClick={() => onSearchMode(m.id)}
              type="button"
            >
              {m.label}
            </button>
          ))}
        </div>
        <div className="ko-search__input-row">
          <input
            autoFocus
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onSearch();
            }}
            placeholder="检索知识库分块…"
            type="search"
            value={query}
          />
          <button
            className="ko-btn primary"
            disabled={busy || !String(query || "").trim()}
            onClick={onSearch}
            type="button"
          >
            {busy ? "检索中…" : "检索"}
          </button>
        </div>
        {(kbTags || []).length ? (
          <div className="ko-tags ko-tags--filter">
            {(kbTags || []).slice(0, 20).map((t) => (
              <button
                className={`ko-tag${tagFilter === t.tag ? " is-active" : ""}`}
                key={t.tag}
                onClick={() => onTagFilter?.(tagFilter === t.tag ? "" : t.tag)}
                type="button"
              >
                #{t.tag}
                <span className="ko-meta"> {t.count}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="ko-search__results" data-testid="ko-search-hits">
        {!hits?.length ? (
          <div className="ko-search__empty">
            <p className="ko-search__empty-title">
              {busy ? "正在检索…" : query.trim() ? "没有匹配结果" : "检索知识库"}
            </p>
            <p className="ko-search__empty-desc">
              {busy
                ? "正在按当前模式检索分块，稍等片刻。"
                : query.trim()
                  ? "换个关键词，或切换混合 / 关键词 / 语义模式。"
                  : "混合检索同时使用关键词与向量，命中后点卡片打开原文。"}
            </p>
            {!query.trim() && suggestions.length ? (
              <div className="ko-search__suggest">
                {suggestions.map((item) => (
                  <button
                    className="ko-search__suggest-chip"
                    key={item.key}
                    onClick={() => runQuery(item.label)}
                    type="button"
                  >
                    <span className="ko-search__suggest-kind">{item.kind}</span>
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
            {query.trim() && history.length ? (
              <div className="ko-search__suggest">
                {history.slice(0, 4).map((item) => (
                  <button
                    className="ko-search__suggest-chip"
                    key={`r:${item}`}
                    onClick={() => runQuery(item)}
                    type="button"
                  >
                    <span className="ko-search__suggest-kind">最近</span>
                    {item}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <>
            <div className="ko-search__count">
              <span>{hits.length} 条结果</span>
              {rerankStatus ? (
                <span
                  className={`ko-search__rerank${rerankStatus.applied ? " is-applied" : " is-fallback"}`}
                  title={
                    rerankStatus.applied
                      ? `已用重排序模型对 ${rerankStatus.candidates} 条候选精排`
                      : rerankStatus.error === "no_rerank_model"
                        ? "未配置重排序模型，当前按关键词相关度排序"
                        : rerankStatus.error === "mode_not_reranked"
                          ? "当前检索模式不做重排序"
                          : `重排序失败（${rerankStatus.error || "未知原因"}），已回退词面排序`
                  }
                >
                  {rerankStatus.applied ? "已重排" : "未重排"}
                </span>
              ) : null}
            </div>
            <div className="ko-search__list">
              {hits.map((h, index) => (
                <article className="ko-search__hit" key={h.chunkId}>
                  <button
                    className="ko-search__hit-head"
                    onClick={() =>
                      h.wikiPageId
                        ? onOpenWikiPage?.(h.wikiSlug || "")
                        : onOpenDoc?.(h.docId)
                    }
                    type="button"
                  >
                    <span className="ko-search__hit-rank" aria-hidden="true">
                      {index + 1}
                    </span>
                    <strong>{h.title || h.fileName || "文档"}</strong>
                    <span className={`ko-search__hit-kind${h.wikiPageId ? " is-wiki" : ""}`}>
                      {h.wikiPageId ? "知识页" : h.chunkKind || "text"}
                    </span>
                  </button>
                  {h.tags?.length ? (
                    <div className="ko-search__hit-tags">
                      {h.tags.slice(0, 6).map((t) => (
                        <span className="ko-search__hit-tag" key={t}>
                          {t}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <p className="ko-search__hit-body">{h.content}</p>
                  <HitAssets assets={h.assets} />
                  <button
                    className="ko-link ko-search__hit-open"
                    onClick={() =>
                      h.wikiPageId
                        ? onOpenWikiPage?.(h.wikiSlug || "")
                        : onOpenDoc?.(h.docId)
                    }
                    type="button"
                  >
                    {h.wikiPageId ? "打开知识页" : "打开原文"}
                  </button>
                </article>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** 文档表格视图（2026-12-13）：对标 Octop 的文档列表。
 *
 * 文件树只能表达层级，看不出「哪篇失败了、卡在几分块、什么时候更新的」。
 * 表格把状态放到列上，失败红色、处理中黄色，这一点比树直观得多。
 */
const DOC_STATUS_LABEL = {
  ready: { text: "就绪", tone: "ok" },
  indexed: { text: "就绪", tone: "ok" },
  done: { text: "就绪", tone: "ok" },
  processing: { text: "处理中", tone: "warn" },
  parsing: { text: "解析中", tone: "warn" },
  indexing: { text: "索引中", tone: "warn" },
  pending: { text: "等待", tone: "idle" },
  failed: { text: "失败", tone: "error" },
  error: { text: "失败", tone: "error" },
};

function docTableStatus(doc) {
  const raw = String(doc?.status || doc?.parseStatus || doc?.indexStatus || "").toLowerCase();
  if (DOC_STATUS_LABEL[raw]) return DOC_STATUS_LABEL[raw];
  if (doc?.error) return DOC_STATUS_LABEL.failed;
  if (Number(doc?.chunkCount || 0) > 0) return DOC_STATUS_LABEL.ready;
  return DOC_STATUS_LABEL.pending;
}

function docTypeOf(doc) {
  const name = String(doc?.fileName || doc?.title || "");
  const ext = name.includes(".") ? name.split(".").pop() : "";
  return (ext || "md").toUpperCase().slice(0, 6);
}

/**
 * 「类型」列的取值：按 Octop 的口径写「文件 / 文件夹」。
 *
 * 扩展名不再占用这一列 —— 它已经变成文件名旁的彩色图标 + 小徽章，
 * 这里再重复一次「类型 = XLSX」语义上是错的（XLSX 是格式，不是类型）。
 */
function docKindOf(doc) {
  return doc?.isDir ? "文件夹" : "文件";
}

/**
 * 哪些文档能在表格里直接「编辑」。
 *
 * 只有正文以纯文本入库的格式才允许改：PDF / DOCX / XLSX 的原文件是二进制，
 * `updateOwnedKnowledgeDocumentContent` 往里写字符串会把原文件弄坏，
 * 所以按扩展名 + contentType 双重判断，而不是给所有行都挂「编辑」。
 */
const EDITABLE_DOC_EXTS = new Set([
  "md",
  "markdown",
  "txt",
  "text",
  "log",
  "csv",
  "json",
  "jsonl",
  "yml",
  "yaml",
  "html",
  "htm",
  "xml",
  "tsv",
]);

function isEditableDoc(doc) {
  if (doc?.isDir) return false;
  const name = String(doc?.fileName || doc?.title || "");
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  if (EDITABLE_DOC_EXTS.has(ext)) return true;
  return String(doc?.contentType || "").startsWith("text/");
}

function KnowledgeDocTable({
  docs,
  onOpenDoc,
  onPreviewDoc,
  onEditDoc,
  onDownloadDoc,
  onDeleteDoc,
  onRetryDoc,
  retryingDocs,
}) {
  const rows = Array.isArray(docs) ? docs : [];
  if (!rows.length) {
    return <p className="ko-meta ko-doc-table__empty">这个知识库还没有文档。</p>;
  }
  return (
    <div className="ko-doc-table" data-testid="ko-doc-table" role="table" aria-label="文档列表">
      <div className="ko-doc-table__head" role="row">
        <span role="columnheader">文件名</span>
        <span role="columnheader">类型</span>
        <span role="columnheader">状态</span>
        <span role="columnheader">分块</span>
        <span role="columnheader">更新时间</span>
        <span role="columnheader">操作</span>
      </div>
      {rows.map((doc) => {
        const status = docTableStatus(doc);
        const updated = String(doc.updatedAt || doc.createdAt || "").slice(0, 16).replace("T", " ");
        return (
          <div className="ko-doc-table__row" key={doc.id} role="row">
            <button
              className="ko-doc-table__name"
              onClick={() => onOpenDoc?.(doc.id)}
              role="cell"
              title={doc.title || doc.fileName || ""}
              type="button"
            >
              <FileTypeIcon filename={doc.fileName || doc.title || ""} />
              <span className="ko-doc-table__name-text">
                {doc.title || doc.fileName || "未命名文档"}
                {fileExtLabel(doc.fileName || doc.title || "") ? (
                  <em className="ko-doc-table__ext">
                    {fileExtLabel(doc.fileName || doc.title || "")}
                  </em>
                ) : null}
                {doc.folderPath ? <small>{doc.folderPath}</small> : null}
              </span>
            </button>
            <span className="ko-doc-table__type" role="cell">
              {docKindOf(doc)}
            </span>
            <span className={`ko-doc-table__status is-${status.tone}`} role="cell">
              {status.text}
            </span>
            <span className="ko-doc-table__num" role="cell">
              {Number(doc.chunkCount || 0)}
            </span>
            <span className="ko-doc-table__num" role="cell">
              {updated || "—"}
            </span>
            <span className="ko-doc-table__ops" role="cell">
              {/*
                失败文档的重试入口（2026-12-14）。
                原先只有打开「作业」浮层、在里面翻失败清单才能重试，表格里
                明明标着「失败 · 0 块」却点不动，必须绕一圈才能修。这里把
                retry 直接挂到失败行，和浮层里的那条走同一个接口。
              */}
              {onRetryDoc && status.tone === "error" ? (
                <button
                  className="ko-link"
                  disabled={retryingDocs?.has?.(doc.id)}
                  onClick={() => onRetryDoc(doc.id)}
                  title="对该文档重新触发索引任务"
                  type="button"
                >
                  {retryingDocs?.has?.(doc.id) ? "重试中…" : "重试"}
                </button>
              ) : null}
              <button className="ko-link" onClick={() => onOpenDoc?.(doc.id)} type="button">
                打开
              </button>
              {onPreviewDoc ? (
                <button className="ko-link" onClick={() => onPreviewDoc(doc.id)} type="button">
                  预览
                </button>
              ) : null}
              {onDownloadDoc ? (
                <button className="ko-link" onClick={() => onDownloadDoc(doc)} type="button">
                  下载
                </button>
              ) : null}
              {/*
                可编辑的只有文本类文档（md/txt/log 等）。二进制文档改了也存不回去，
                所以按扩展名判断，不能一刀切给所有行都挂「编辑」。
              */}
              {onEditDoc && isEditableDoc(doc) ? (
                <button className="ko-link" onClick={() => onEditDoc(doc)} type="button">
                  编辑
                </button>
              ) : null}
              {onDeleteDoc ? (
                <button
                  className="ko-link is-danger"
                  onClick={() => onDeleteDoc(doc.id)}
                  type="button"
                >
                  删除
                </button>
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function KnowledgeHome({
  base,
  docs,
  recentDocs,
  onOpenDoc,
  onSearch,
  onSyncFolder,
  onWrite,
  onDeleteDoc,
  onOpenSettings,
  onPreviewDoc,
  onEditDoc,
  onDownloadDoc,
  onRetryDoc,
  retryingDocs,
  globalSettings,
}) {
  // 视图切换（2026-12-13）：默认仍是概览（新用户先看怎么开始），
  // 但要能一键切到表格核对状态——失败文档只有表格里一眼看得出来。
  const [homeView, setHomeView] = useState("overview");
  const baseName = String(base?.name || "知识库");
  const description = String(base?.description || "集中阅读、检索和维护团队知识");
  return (
    <div className="ko-reader-home" data-testid="ko-reader-home">
      <div className="ko-reader-home__intro">
        {/*
          库设置按钮提到右上角。
          原先藏在文件列标题旁的「⋯」菜单里（那一整块已移除），设置类入口
          在树里根本找不到，而且「⋯」同时装着返回、同步、手写笔记等无关动作，
          角色混乱。这里只留一个明确的「库设置」。
        */}
        {onOpenSettings ? (
          <button
            className="ko-reader-home__settings"
            onClick={onOpenSettings}
            title="知识库设置"
            type="button"
          >
            <svg aria-hidden="true" fill="none" height="14" viewBox="0 0 16 16" width="14">
              <circle cx="8" cy="8" r="2.4" stroke="currentColor" strokeWidth="1.3" />
              <path
                d="M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth="1.3"
              />
            </svg>
            库设置
          </button>
        ) : null}
        <span className="ko-reader-home__eyebrow">KNOWLEDGE BASE</span>
        <h1>{baseName}</h1>
        <p>{description}</p>
        <div
          className="ko-reader-home__search"
          role="button"
          tabIndex={0}
          onClick={onSearch}
          onKeyDown={(e) => e.key === "Enter" && onSearch()}
        >
          <span aria-hidden="true">⌕</span>
          <span>搜索文档、主题和关键词</span>
          <kbd>⌘ K</kbd>
        </div>
      </div>
      <KnowledgeDocTable
        docs={docs}
        onDeleteDoc={onDeleteDoc}
        onDownloadDoc={onDownloadDoc}
        onEditDoc={onEditDoc}
        onOpenDoc={onOpenDoc}
        onPreviewDoc={onPreviewDoc}
        onRetryDoc={onRetryDoc}
        retryingDocs={retryingDocs}
      />
    </div>
  );
}

export default function KnowledgeOwnedPage() {
  const [route, setRoute] = useState(() => parseOwnedRoute());
  const [bases, setBases] = useState([]);
  const selectedId = route.view === "detail" ? route.kbId : "";
  const [docs, setDocs] = useState([]);
  const [folders, setFolders] = useState([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [retryingDocs, setRetryingDocs] = useState(() => new Set());
  /**
   * 默认挂载是本地偏好，不走 React state 的真相源；这里只用一个自增数
   * 触发重渲染，让库设置面板里的勾选框及时反映（勾一下就变）。
   */
  const [, setDefaultOpenEpoch] = useState(0);
  useEffect(
    () => onDefaultOpenBasesChange(() => setDefaultOpenEpoch((n) => n + 1)),
    [],
  );
  const [reindexingAll, setReindexingAll] = useState(false);
  const [toast, setToast] = useState("");
  const [listFilter, setListFilter] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  // 有值代表「编辑已有文档」，空代表「新建手写笔记」。同一个模态复用。
  const [editingDocId, setEditingDocId] = useState("");
  const [manualTitle, setManualTitle] = useState("");
  const [manualBody, setManualBody] = useState("");
  const [tab, setTab] = useState("docs"); // docs | ask | search | wiki | graph
  const [searchMode, setSearchMode] = useState("hybrid"); // hybrid | keyword | semantic
  const [wikiPages, setWikiPages] = useState([]);
  /** Wiki 列表加载失败的原因；空串表示没失败（空列表才是「还没有 Wiki」）。 */
  const [wikiError, setWikiError] = useState("");
  const [wikiLoading, setWikiLoading] = useState(false);
  const [wikiSlug, setWikiSlug] = useState("");
  const [wikiPage, setWikiPage] = useState(null);
  const [wikiDraft, setWikiDraft] = useState("");
  const [wikiPreview, setWikiPreview] = useState(true);
  const [wikiRevisions, setWikiRevisions] = useState([]);
  const [wikiHistoryOpen, setWikiHistoryOpen] = useState(false);
  const [wikiRevisionView, setWikiRevisionView] = useState(null);
  const [wikiDiff, setWikiDiff] = useState(null);
  const [wikiMergeOpen, setWikiMergeOpen] = useState(false);
  const [wikiMergeTarget, setWikiMergeTarget] = useState("");
  const [globalSettingsOpen, setGlobalSettingsOpen] = useState(false);
  const [wikiBuilding, setWikiBuilding] = useState("");
  const [graphData, setGraphData] = useState({ nodes: [], edges: [] });
  const [graphKind, setGraphKind] = useState("entity"); // 2026-12-13 只保留实体图（Wiki/文档链接图已删）
  // 实体详情：点画布上的节点后拉 `graph.entity`，看关系与证据段落。
  const [entityDetail, setEntityDetail] = useState(null);
  // 实体图搜索（2026-12-13）：图一多就只能靠肉眼找点。后端 `graph.view` 早就支持
  // `q`（按实体名 LIKE 收敛子图），这里补输入框 + 统计条。
  const [graphQuery, setGraphQuery] = useState("");
  const [graphStats, setGraphStats] = useState(null);
  /** 图谱加载失败原因；与「真的没有实体」分开，避免显示成空白。 */
  const [graphError, setGraphError] = useState("");
  const [graphLoading, setGraphLoading] = useState(false);
  // 存量库补建（2026-12-13）：后端在「有分块但图是空」时会自动排一次整库抽取，
  // 这里把排队结果拿下来，空画布上才能说「已经在补了」，而不是让用户以为坏了。
  const [graphBackfill, setGraphBackfill] = useState(null);
  // 2026-12-13：建图是后台任务，几十分钟也可能。点完按钮后按 6s 轮询一次
  // documentsPending，用户不必盯着页面；pending 归零自动停。
  const graphPollRef = useRef(null);
  const [docLinks, setDocLinks] = useState(null);
  const [tagFilter, setTagFilter] = useState("");
  const [kbTags, setKbTags] = useState([]);
  const [jobStats, setJobStats] = useState(null);
  const [jobItems, setJobItems] = useState([]);
  // Default dismissed: processing shows a corner chip; user opens the full ledger on demand.
  const [syncPopupDismissed, setSyncPopupDismissed] = useState(true);
  const [docCounts, setDocCounts] = useState({});
  const [selectedDocId, setSelectedDocId] = useState("");
  const [expandedFolders, setExpandedFolders] = useState(() => new Set());
  const [docContent, setDocContent] = useState(null);
  const [docContentLoading, setDocContentLoading] = useState(false);
  const [docContentEpoch, setDocContentEpoch] = useState(0);
  /** 树点击命中磁盘文件但未入库时，右侧提示（不只 toast） */
  const [treeMissPath, setTreeMissPath] = useState("");
  /**
   * 阅读格式：
   * - 二进制：original（原件预览）| md（解析 MD）
   * - 文本/MD：preview（渲染预览）| original（源码/原文件）
   */
  const [readerFormat, setReaderFormat] = useState("preview");
  const [relatedDocs, setRelatedDocs] = useState([]);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [editDraft, setEditDraft] = useState("");
  const [editDirty, setEditDirty] = useState(false);
  const [bodyEditing, setBodyEditing] = useState(false);
  const [savingDoc, setSavingDoc] = useState(false);
  const [dragDocId, setDragDocId] = useState("");
  const [dragFolderPath, setDragFolderPath] = useState("");
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  /*
   * 左侧文件树在桌面端默认展开，但长文件名一多就把主区挤得很窄。
   * 这里给一个独立的「收起」开关：收起后整列宽度归零，主区（文档表 / 阅读器）
   * 铺满，随时用页签栏左侧的文件夹按钮再展开。
   */
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [detailMoreOpen, setDetailMoreOpen] = useState(false);
  const [detailMorePos, setDetailMorePos] = useState({ top: 0, left: 0 });
  const detailMoreRef = useRef(null);
  const detailMoreBtnRef = useRef(null);
  const [tocFloatOpen, setTocFloatOpen] = useState(false);
  const [activeHeading, setActiveHeading] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [createName, setCreateName] = useState("我的知识库");
  const [createEmbRef, setCreateEmbRef] = useState("");
  const [embOptions, setEmbOptions] = useState([]);
  const [defaultEmbRef, setDefaultEmbRef] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsKbId, setSettingsKbId] = useState("");
  const [settingsName, setSettingsName] = useState("");
  const [settingsDesc, setSettingsDesc] = useState("");
  const [settingsChatModel, setSettingsChatModel] = useState("");
  const [settingsEmbRef, setSettingsEmbRef] = useState("");
  const [settingsRebind, setSettingsRebind] = useState(false);
  const [settingsSummary, setSettingsSummary] = useState(false);
  const [settingsVectorEnabled, setSettingsVectorEnabled] = useState(true);
  // 图谱 / Wiki 开关（2026-12-04）：原先建库写死关闭且 UI 无入口，
  // 用户点「抽取实体」才能被动打开图谱，Wiki 同理。
  const [settingsWiki, setSettingsWiki] = useState(false);
  const [settingsGraph, setSettingsGraph] = useState(false);
  // 分块参数（2026-12-13）：后端一直支持 chunkSize/chunkOverlap/chunkStrategy，
  // 但 UI 从未传过，库只能吃固定 2048 字符——超出向量模型窗口的部分静默丢失。
  const [settingsChunkSize, setSettingsChunkSize] = useState("");
  const [settingsChunkOverlap, setSettingsChunkOverlap] = useState("");
  const [settingsChunkStrategy, setSettingsChunkStrategy] = useState("auto");
  // 检索参数（2026-12-13）：一次回答取几个片段、上下文预算多少字。
  // 后端 ask() 原先写死 6 条 / 12000 字，长文档问答容易只看到开头几段。
  const [settingsRetrievalK, setSettingsRetrievalK] = useState("6");
  const [settingsContextBudget, setSettingsContextBudget] = useState("12000");
  // 设置分 tab：常用项一屏看完，分块/检索这类"改完要重建索引"的放到高级。
  const [settingsTab, setSettingsTab] = useState("general");
  const [syncPreviewOpen, setSyncPreviewOpen] = useState(false);
  const [syncPreviewLoading, setSyncPreviewLoading] = useState(false);
  const [syncPreview, setSyncPreview] = useState(null);
  const [syncPreviewPath, setSyncPreviewPath] = useState("");
  const [syncPreviewMode, setSyncPreviewMode] = useState("resync"); // resync | import
  const [syncPruneMissing, setSyncPruneMissing] = useState(true);
  const [syncPreviewError, setSyncPreviewError] = useState("");
  const [chunksPanelOpen, setChunksPanelOpen] = useState(false);
  /**
   * 图谱全屏（2026-12-14）。
   *
   * 页签里的画布只有 460px 高，两三百个实体挤在里面看不清关系。Octop 是独立
   * 的全屏图谱弹窗，这里用「同一棵子树铺满视口」实现：不复制画布、不新建窗口，
   * 只加一个 class 让容器撑开，ResizeObserver 会把布局重排到新尺寸。
   */
  const [graphFullscreen, setGraphFullscreen] = useState(false);
  /**
   * 从资源管理器拖文件进库的落点状态（2026-12-14）。
   *
   * 只在 `dataTransfer.types` 含 `Files` 时置位：文件树内部的「拖文档到文件夹」
   * 用的也是 drag 事件，但 types 里没有 Files，靠这一点区分，不能只看 dragover。
   */
  const [dropActive, setDropActive] = useState(false);
  /**
   * 文档内查找（Ctrl+F）。命中的 Range 缓存在 state 里，切换上一个/下一个
   * 只挪下标、不重新遍历树；正文重新渲染时由下面的 effect 重建。
   */
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findRanges, setFindRanges] = useState([]);
  const [findIndex, setFindIndex] = useState(0);
  useEffect(() => {
    if (!graphFullscreen) return undefined;
    const onKey = (event) => {
      if (event.key === "Escape") setGraphFullscreen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [graphFullscreen]);
  const syncPreviewGuardRef = useRef(0);
  const folderRef = useRef(null);
  const prevParseStatusRef = useRef("");
  const readerBodyRef = useRef(null);

  const notify = useCallback((msg) => {
    setToast(String(msg || ""));
    window.clearTimeout(notify._t);
    notify._t = window.setTimeout(() => setToast(""), 2800);
  }, []);

  useEffect(() => {
    const sync = () => setRoute(parseOwnedRoute());
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  // Detail keeps the global left nav (no setKnowledgeDetailShellMode immersion).
  // 仅从列表进详情时默认收成图标栏；菜单进「知识库」列表不折叠。
  useEffect(() => {
    syncKnowledgeAsideForDetail(route.view === "detail");
  }, [route.view]);

  useEffect(() => {
    if (!detailMoreOpen) return undefined;
    const place = () => {
      const btn = detailMoreBtnRef.current;
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const menuW = 200;
      const left = Math.min(
        Math.max(8, r.right - menuW),
        Math.max(8, window.innerWidth - menuW - 8),
      );
      setDetailMorePos({ top: Math.round(r.bottom + 6), left: Math.round(left) });
    };
    place();
    const onPointer = (e) => {
      if (detailMoreRef.current && !detailMoreRef.current.contains(e.target)) {
        setDetailMoreOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === "Escape") setDetailMoreOpen(false);
    };
    window.addEventListener("resize", place);
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [detailMoreOpen]);

  // 解析摘要模型的候选。
  // 解析摘要模型候选：直接用 sidecar `/models` 的 chatModels。
  // 该列表由 Host 下发（服务端 kind=text 的模型映射为 chat），
  // 与「设置 → 模型设置」里配置的模型是同一份来源。
  const [chatModels, setChatModels] = useState([]);
  /**
   * 全部可用模型名（含向量/重排序）。
   *
   * 用来判断「库绑定的模型还在不在」：sidecar 的 `/models` 是 Host 下发 + 本地
   * 配置合并后的**实际可选项**，如果某个库的 `embeddingModelRef` 不在这份名单里，
   * 就说明它指向的供应商或模型已经不存在了（Octop 里对应 `provider_not_found`）。
   * 这种情况检索会静默退回关键词，用户却看不出原因，所以值得显式告警。
   */
  const [allModelNames, setAllModelNames] = useState(() => new Set());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { chatModels: chats = [], models = [], rerankModels = [] } = await api.listModels();
        if (!cancelled) {
          setChatModels(chats);
          setAllModelNames(
            new Set(
              [...models, ...chats, ...rerankModels]
                .map((m) => String((m && (m.name || m.id)) || "").trim())
                .filter(Boolean),
            ),
          );
        }
      } catch {
        if (!cancelled) {
          setChatModels([]);
          setAllModelNames(new Set());
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Knowledge-scope settings (chat model + summary default) drive every
  // "which model actually runs" hint in this page.
  const [kbGlobalSettings, setKbGlobalSettings] = useState(null);
  const reloadKbGlobalSettings = useCallback(async () => {    try {
      const data = (await api.getOwnedKnowledgeSettings()) || null;
      setKbGlobalSettings(data);
      return data;
    } catch {
      setKbGlobalSettings(null);
      return null;
    }
  }, []);

  const loadBases = useCallback(
    async (opts = {}) => {
      setLoading(true);
      try {
        const includeHidden = !!opts?.includeHidden;
        const { takeNavWarm } = await import("./nav-panel-prefetch.js");
        // Hover-warm cache holds the default (non-hidden) list, so only use it for
        // the default view; the "显示已停用" view always refetches.
        let res = includeHidden ? null : takeNavWarm("knowledge:bases");
        if (!res) {
          res = await api.listOwnedKnowledgeBases({ includeHidden });
        }
        const items = res.items || [];
        setBases(items);
        // Prefer server-side documentCount (single query); fall back only if missing.
        const counts = {};
        const needFetch = [];
        for (const b of items.slice(0, 24)) {
          const n = b.documentCount ?? b.document_count;
          if (typeof n === "number" && Number.isFinite(n)) {
            counts[b.id] = n;
          } else {
            needFetch.push(b);
          }
        }
        if (needFetch.length) {
          await Promise.all(
            needFetch.map(async (b) => {
              try {
                const d = await api.listOwnedKnowledgeDocuments(b.id);
                counts[b.id] = (d.items || []).length;
              } catch {
                counts[b.id] = 0;
              }
            }),
          );
        }
        setDocCounts(counts);
      } catch (e) {
        notify(e?.message || "加载知识库失败");
      } finally {
        setLoading(false);
      }
    },
    [notify],
  );

  const loadDocs = useCallback(
    async (kbId) => {
      if (!kbId) {
        setDocs([]);
        setFolders([]);
        setKbTags([]);
        setJobStats(null);
        setJobItems([]);
        return;
      }
      try {
        const [res, tagsRes, jobsRes] = await Promise.all([
          api.listOwnedKnowledgeDocuments(kbId),
          api.listOwnedKnowledgeTags(kbId).catch(() => ({ items: [] })),
          // activeOnly: ledger of queued/running; stats still includes error counts + error rows
          api.listOwnedKnowledgeJobs(kbId, { limit: 80, activeOnly: true }).catch(() => ({
            stats: null,
            items: [],
          })),
        ]);
        setDocs(dedupeDocsByRelPath(res.items || []));
        setFolders(res.folders || []);
        setKbTags(tagsRes.items || []);
        setJobStats(jobsRes.stats || null);
        setJobItems(Array.isArray(jobsRes.items) ? jobsRes.items : []);
        // list_documents soft-deletes path duplicates; refresh hub counts.
        void loadBases({ includeHidden: showHidden });
      } catch (e) {
        notify(e?.message || "加载文档失败");
      }
    },
    [notify, loadBases, showHidden],
  );

  useEffect(() => {
    loadBases({ includeHidden: showHidden });
  }, [loadBases, showHidden]);

  useEffect(() => {
    reloadKbGlobalSettings();
  }, [reloadKbGlobalSettings]);

  /** 停用/忽略内置库：隐藏后不在默认列表展示（仍随版本同步，可随时恢复）。 */
  async function setBaseHidden(base, nextHidden) {
    const kbId = typeof base === "string" ? base : base?.id;
    if (!kbId) return;
    const name = typeof base === "string" ? "" : base?.name || "";
    if (
      nextHidden &&
      !(await showConfirm(
        `停用「${name || kbId}」？停用后不在列表中显示，可随时在「显示已停用」中恢复。`,
      ))
    ) {
      return;
    }
    setBusy(true);
    try {
      await api.updateOwnedKnowledgeBase(kbId, { hidden: !!nextHidden });
      await loadBases({ includeHidden: showHidden });
      if (nextHidden && selectedId === kbId) goOwnedList();
      notify(nextHidden ? "已停用，可在「显示已停用」中恢复" : "已恢复显示");
    } catch (e) {
      notify(e?.message || (nextHidden ? "停用失败" : "恢复失败"));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    loadDocs(selectedId);
    setHits([]);
    setQuery("");
    setRelatedDocs([]);
    setWikiPages([]);
    setWikiPage(null);
    setWikiSlug("");
    setGraphData({ nodes: [], edges: [] });
    setSyncDiff(null);
    setTab("docs");
    setChunksPanelOpen(false);
    if (!selectedId) return;
    // Detail payload includes syncSourcePath; list rows can lag after import.
    void api
      .getOwnedKnowledgeBase(selectedId)
      .then((base) => {
        if (!base?.id) return;
        setBases((prev) => {
          const i = prev.findIndex((b) => b.id === base.id);
          if (i < 0) return [...prev, base];
          const next = prev.slice();
          next[i] = { ...next[i], ...base };
          return next;
        });
      })
      .catch(() => {});
  }, [selectedId, loadDocs]);

  // 从 Agent 回答的引用浮层跳进来时，URL 带 ?doc=<docId>；等文档列表加载完成后
  // 直接打开阅读器。这里不修改 hash，避免打开后 effect 再次触发形成循环。
  useEffect(() => {
    if (route.view !== "detail" || !route.docId) return;
    if (!docs.some((d) => d.id === route.docId)) return;
    setSelectedDocId(route.docId);
    setTab("docs");
  }, [route.view, route.docId, docs]);

  /**
   * 关掉阅读器时把 `?doc=` 从地址里去掉，避免「回到列表后刷新又跳回文档」。
   *
   * 用 ref 记「这一次确实打开过文档」才清：从外部带 `?doc=` 进来时，
   * 上面那个 effect 是异步设 state 的，本 effect 第一次跑时 still 空，
   * 若无条件清会把自己刚收到的深链接抹掉。
   */
  const docHashActiveRef = useRef(false);
  useEffect(() => {
    if (selectedDocId) {
      docHashActiveRef.current = true;
      return;
    }
    if (!docHashActiveRef.current) return;
    if (route.view !== "detail" || !selectedId) return;
    docHashActiveRef.current = false;
    const base = `/knowledge/owned/${encodeURIComponent(selectedId)}`;
    const current = String(window.location.hash || "").replace(/^#/, "");
    if (current.startsWith(`${base}?`)) window.location.hash = base;
  }, [selectedDocId, selectedId, route.view]);

  const loadWiki = useCallback(
    async (kbId) => {
      if (!kbId) return;
      setWikiLoading(true);
      setWikiError("");
      try {
        const res = await api.listOwnedWikiPages(kbId);
        // 2026-12-14：原先失败只 notify 一下，列表留空，界面渲染成「还没有 Wiki」，
        // 用户会以为数据没保存 / 要重新生成。现在把失败与「确实没有页面」分开。
        setWikiPages(res.items || []);
      } catch (e) {
        const message = e?.message || "加载 Wiki 失败";
        setWikiError(message);
        setWikiPages([]);
        notify(message);
      } finally {
        setWikiLoading(false);
      }
    },
    [notify],
  );

  // 重建 Wiki 是后台任务：轮询该 job 的进度，完成后自动刷新列表。
  // 修复（2026-12-06）：此前固定 1.5s 后刷新，大库重建时页面仍是空的。
  const buildWiki = useCallback(async () => {
    if (!selectedId) return;
    setBusy(true);
    setWikiBuilding("已排队…");
    try {
      const res = await api.rebuildOwnedWiki(selectedId);
      const jobId = res?.job?.id;
      if (jobId) {
        for (let i = 0; i < 600; i += 1) {
          const payload = await api.getOwnedKnowledgeJob(jobId).catch(() => null);
          const job = payload?.job || payload;
          if (!job) break;
          const state = job?.state;
          const message = job?.progress?.message || "生成中";
          const percent = job?.progress?.percent;
          setWikiBuilding(percent != null ? `${message} · ${percent}%` : message);
          if (state && state !== "queued" && state !== "running") {
            if (state === "error") {
              notify(job?.error_message || job?.errorMessage || "Wiki 生成失败");
            }
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      } else {
        notify("已排队生成 Wiki…");
      }
      await loadWiki(selectedId);
    } catch (e) {
      notify(e?.message || "Wiki 生成失败");
    } finally {
      setWikiBuilding("");
      setBusy(false);
    }
  }, [selectedId, notify, loadWiki]);

  const openWikiPage = useCallback(
    async (kbId, slug) => {
      if (!kbId || !slug) return;
      try {
        const page = await api.getOwnedWikiPage(kbId, slug);
        setWikiSlug(slug);
        setWikiPage(page);
        setWikiDraft(page.bodyMd || "");
        // 换页时收起上一个页面的历史，避免版本列表串页。
        setWikiHistoryOpen(false);
        setWikiRevisionView(null);
        setWikiDiff(null);
        setWikiMergeOpen(false);
        setWikiMergeTarget("");
        setWikiRevisions([]);
      } catch (e) {
        notify(e?.message || "打开 Wiki 页失败");
      }
    },
    [notify],
  );

  // ── 版本历史（M3）──────────────────────────────────────────────────
  const loadWikiHistory = useCallback(
    async (slug = wikiSlug) => {
      if (!selectedId || !slug) return [];
      try {
        const list = await api.listOwnedWikiRevisions(selectedId, slug);
        setWikiRevisions(list);
        return list;
      } catch (e) {
        notify(e?.message || "读取版本历史失败");
        return [];
      }
    },
    [notify, selectedId, wikiSlug],
  );

  const toggleWikiHistory = useCallback(async () => {
    if (wikiHistoryOpen) {
      setWikiHistoryOpen(false);
      setWikiRevisionView(null);
      return;
    }
    setWikiRevisionView(null);
    setWikiHistoryOpen(true);
    await loadWikiHistory();
  }, [loadWikiHistory, wikiHistoryOpen]);

  const openWikiRevision = useCallback(
    async (version) => {
      if (!selectedId || !wikiSlug) return;
      try {
        const rev = await api.getOwnedWikiRevision(selectedId, wikiSlug, version);
        setWikiDiff(null);
        setWikiRevisionView(rev);
      } catch (e) {
        notify(e?.message || "读取该版本失败");
      }
    },
    [notify, selectedId, wikiSlug],
  );

  const revertWikiTo = useCallback(
    async (version) => {
      if (!selectedId || !wikiSlug) return;
      try {
        const page = await api.revertOwnedWikiPage(selectedId, wikiSlug, version);
        setWikiPage(page);
        setWikiDraft(page.bodyMd || "");
        setWikiRevisionView(null);
        setWikiDiff(null);
        await loadWikiHistory(wikiSlug);
        loadWiki(selectedId);
        notify(`已回滚到 v${version}`);
      } catch (e) {
        notify(e?.message || "回滚失败");
      }
    },
    [loadWiki, loadWikiHistory, notify, selectedId, wikiSlug],
  );

  const openWikiDiff = useCallback(
    async (version) => {
      if (!selectedId || !wikiSlug) return;
      try {
        const rev = await api.getOwnedWikiRevision(selectedId, wikiSlug, version);
        setWikiRevisionView(null);
        setWikiDiff({ version, lines: diffWikiLines(rev.bodyMd, wikiDraft) });
      } catch (e) {
        notify(e?.message || "读取该版本失败");
      }
    },
    [notify, selectedId, wikiDraft, wikiSlug],
  );

  const mergeWikiConcepts = useCallback(async () => {
    if (!selectedId || !wikiSlug || !wikiMergeTarget) return;
    setBusy(true);
    try {
      const page = await api.mergeOwnedWikiConcepts(selectedId, wikiSlug, [
        wikiMergeTarget,
      ]);
      setWikiPage(page);
      setWikiDraft(page.bodyMd || "");
      setWikiMergeOpen(false);
      setWikiMergeTarget("");
      await loadWiki(selectedId);
      notify("已合并到当前概念页");
    } catch (e) {
      notify(e?.message || "合并失败");
    } finally {
      setBusy(false);
    }
  }, [loadWiki, notify, selectedId, wikiMergeTarget, wikiSlug]);

  useEffect(
    () => () => {
      if (graphPollRef.current) window.clearTimeout(graphPollRef.current);
    },
    [],
  );

  const loadGraph = useCallback(
    async (kbId, kind = graphKind, opts = {}) => {
      if (!kbId) return;
      setEntityDetail(null);
      const q = String(opts.q ?? graphQuery ?? "").trim();
      // 2026-12-14：失败必须与「真的没有实体」区分开。原先 catch 只 notify 一下、
      // 图留空，界面显示「暂无实体图」，用户会以为要重新抽取。
      setGraphLoading(true);
      setGraphError("");
      try {
        let g;
        if (kind === "entity") {
          // 实体图优先吃 GraphRAG 的 `graph.view`（带 type / mentions / weight），
          // 画布的类型图例与节点大小才有数据；接口不可用时退回旧的 kg 三元组，
          // 至少还有图可看，不会空白。
          try {
            // 2026-12-13：侧车刚重启时首个 graph.view 可能空返回（warmup 未完成）。
            // 重试一次再判空，避免把"有数据"显示成"暂无实体图"。
            const fetchGraph = () =>
              api.getOwnedEntityGraph(kbId, { limit: 400, ...(q ? { q } : {}) });
            let res = await fetchGraph();
            if (!(res?.graph?.nodes?.length || res?.nodes?.length)) {
              await new Promise((r) => window.setTimeout(r, 1500));
              res = await fetchGraph();
            }
            // `kb.graph.view` 把 graph 与全库 stats 一起返回，能省一次请求。
            const graph = res?.graph ?? res;
            setGraphBackfill(res?.backfill ?? null);
            if (res?.stats) setGraphStats(res.stats);
            else {
              api
                .getOwnedEntityGraphStats(kbId)
                .then((stats) => setGraphStats(stats))
                .catch(() => setGraphStats(null));
            }
            if (!graph?.nodes?.length) {
              // 搜索没命中是正常结果，不能拿全量图盖掉，否则用户以为"搜不到但满屏都是点"。
              g = q ? { nodes: [], edges: [] } : await api.getOwnedKgGraph(kbId);
            } else {
              g = graph;
            }
          } catch {
            if (q) throw new Error("实体图搜索失败");
            g = await api.getOwnedKgGraph(kbId);
          }
        } else if (kind === "documents") {
          g = await api.getOwnedKnowledgeDocGraph(kbId, {
            center: selectedDocId || undefined,
            depth: 2,
          });
        } else {
          g = await api.getOwnedWikiGraph(kbId, { depth: 2 });
        }
        setGraphData({ nodes: g.nodes || [], edges: g.edges || [], kind: g.kind || kind });
      } catch (e) {
        const message = e?.message || "加载图谱失败";
        setGraphError(message);
        setGraphData({ nodes: [], edges: [], kind });
        notify(message);
      } finally {
        setGraphLoading(false);
      }
    },
    [notify, graphKind, selectedDocId, graphQuery],
  );

  useEffect(() => {
    if (!selectedId) return undefined;
    if (tab === "wiki") loadWiki(selectedId);
    // 实体图交给下面的防抖 effect：loadGraph 的依赖里有 graphQuery，
    // 放在这里会变成"每敲一个字立刻重排整张图"。
    if (KB_GRAPH_UI_ENABLED && tab === "graph" && graphKind !== "entity") {
      loadGraph(selectedId);
    }
    return undefined;
  }, [tab, selectedId, loadWiki, loadGraph, graphKind]);

  // 实体图搜索防抖：停 300ms 再打接口，输入过程中不重排。
  useEffect(() => {
    if (!KB_GRAPH_UI_ENABLED || tab !== "graph" || graphKind !== "entity") return undefined;
    if (!selectedId) return undefined;
    const timer = window.setTimeout(() => {
      loadGraph(selectedId, "entity", { q: graphQuery });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [graphQuery, graphKind, tab, selectedId, loadGraph]);

  // 图谱 UI 关闭时，避免残留 hash/状态停在 graph 空页。
  useEffect(() => {
    if (!KB_GRAPH_UI_ENABLED && tab === "graph") setTab("docs");
  }, [tab]);

  // When jobs finish (or KB changes), keep the ledger closed — corner chip reappears next run.
  useEffect(() => {
    setSyncPopupDismissed(true);
  }, [selectedId]);

  // Poll while any doc is pending/processing
  useEffect(() => {
    const need =
      docs.some((d) => d.parseStatus === "pending" || d.parseStatus === "processing") ||
      (jobStats && (jobStats.active > 0 || jobStats.pendingDocs > 0));
    if (!need || !selectedId) return undefined;
    const id = window.setInterval(() => loadDocs(selectedId), 2000);
    return () => window.clearInterval(id);
  }, [docs, selectedId, loadDocs, jobStats]);

  async function openKbLocation() {
    if (!selectedId) return;
    const sourcePath = String(selected?.syncSourcePath || "").trim();
    const storageDir = String(selected?.resolvedStorageDir || selected?.storageDir || "").trim();
    if (!sourcePath && !storageDir) {
      notify("该知识库还没有可打开的目录");
      return;
    }
    // Prefer the user's source folder; fall back to the KB data dir when the
    // source is missing (e.g. the imported folder was moved or deleted).
    const candidates = [sourcePath, storageDir].filter((p, i, a) => p && a.indexOf(p) === i);
    let lastErr = "";
    for (const target of candidates) {
      try {
        await api.revealPathInFileManager(target);
        notify(
          target === sourcePath
            ? `已在文件管理器中打开源目录：${sourcePath}`
            : `已在文件管理器中打开库目录：${storageDir}`,
        );
        return;
      } catch (e) {
        lastErr = e?.message || String(e || "");
      }
    }
    notify(lastErr || "打开目录失败（仅桌面端可用）");
  }

  async function openSyncPreview({ mode = "resync", path = "" } = {}) {
    if (!selectedId) return;
    let sourcePath = String(path || selected?.syncSourcePath || "").trim();
    let sourceType = String(selected?.syncSourceType || "").trim();
    // List rows can lag; refresh detail so remembered sync source is reliable.
    if (mode === "resync" && (!sourcePath || !sourceType)) {
      try {
        const fresh = await api.getOwnedKnowledgeBase(selectedId);
        if (fresh?.id) {
          sourcePath = String(fresh.syncSourcePath || sourcePath || "").trim();
          sourceType = String(fresh.syncSourceType || sourceType || "").trim();
          setBases((prev) => {
            const i = prev.findIndex((b) => b.id === fresh.id);
            if (i < 0) return [...prev, fresh];
            const next = prev.slice();
            next[i] = { ...next[i], ...fresh };
            return next;
          });
        }
      } catch {
        /* keep whatever we already have */
      }
    }
    if (mode === "resync" && !sourceType && !sourcePath) {
      notify("还没有记住的同步源，请先「选择本地文件夹」");
      return;
    }
    setSyncPreviewMode(mode);
    setSyncPreviewPath(sourcePath);
    setSyncPruneMissing(true);
    setSyncPreview(null);
    setSyncPreviewError("");
    syncPreviewGuardRef.current = Date.now();
    setSyncPreviewOpen(true);
    setSyncPreviewLoading(true);
    try {
      const plan = await api.previewOwnedKnowledgeSync(selectedId, {
        path: sourcePath || undefined,
      });
      setSyncPreview(plan);
      setSyncPreviewError("");
      if (plan?.sourcePath) setSyncPreviewPath(String(plan.sourcePath));
    } catch (e) {
      // Keep the modal open so the failure is visible (closing looked like a flash).
      setSyncPreview(null);
      setSyncPreviewError(e?.message || "无法生成同步清单");
      notify(e?.message || "无法生成同步清单");
    } finally {
      setSyncPreviewLoading(false);
    }
  }

  async function confirmSyncPreview() {
    if (!selectedId || !syncPreview) return;
    setBusy(true);
    try {
      let res;
      if (syncPreviewMode === "import") {
        const path = String(syncPreviewPath || syncPreview.sourcePath || "").trim();
        if (!path) throw new Error("缺少本地文件夹路径");
        res = await api.importOwnedKnowledgeFolder(selectedId, path, {
          pruneMissing: Boolean(syncPruneMissing),
        });
      } else {
        res = await api.resyncOwnedKnowledgeBase(selectedId, {
          pruneMissing: Boolean(syncPruneMissing),
        });
      }
      const fresh = await api.getOwnedKnowledgeBase(selectedId).catch(() => null);
      if (fresh?.id) {
        setBases((prev) => {
          const i = prev.findIndex((b) => b.id === fresh.id);
          if (i < 0) return [...prev, fresh];
          const next = prev.slice();
          next[i] = { ...next[i], ...fresh };
          return next;
        });
      }
      await loadDocs(selectedId);
      await loadBases();
      setSyncPreviewOpen(false);
      setSyncPreview(null);
      notify(
        `${syncPreviewMode === "import" ? "导入" : "再同步"}：新增 ${res.created || 0} · 更新 ${res.updated || 0} · 未变 ${res.unchanged || 0}` +
          `${res.pruned ? ` · 清理 ${res.pruned}` : ""}` +
          `${res.skipped ? ` · 跳过 ${res.skipped}` : ""}`,
      );
    } catch (e) {
      notify(e?.message || "同步失败");
    } finally {
      setBusy(false);
    }
  }

  function resyncRemembered() {
    void openSyncPreview({ mode: "resync" });
  }
  const selected = useMemo(
    () => bases.find((b) => b.id === selectedId) || null,
    [bases, selectedId],
  );

  /**
   * 库绑定的向量模型是否已经不在可用名单里。
   *
   * 只在「确实绑了模型、且模型列表已经拿到」时才判断 —— 列表为空时说明
   * `/models` 还没回来或整体不可用，这时候报「失效」是误判，会吓到用户。
   * 兼容两种写法：`siliconflow/BAAI/bge-m3` 与裸 `BAAI/bge-m3`。
   */
  const modelMissing = useMemo(() => {
    if (!selected) return "";
    if (selected.vectorEnabled === false) return "";
    const ref = String(selected.embeddingModelRef || selected.embeddingModel || "").trim();
    if (!ref) return "";
    if (allModelNames.size === 0) return "";
    if (allModelNames.has(ref)) return "";
    const bare = ref.replace(/^[^/]+\//, "");
    if (allModelNames.has(bare)) return "";
    return ref;
  }, [allModelNames, selected]);

  /**
   * 进库时主动比对磁盘与索引（2026-12-04）。
   *
   * 复用后端 `kb.sync.preview` 的干跑结果，只取 create/update/prune 三个总数。
   * 只在库绑定了本地文件夹时才有意义；未绑定（手写笔记 / 单文件上传）直接跳过。
   *
   * 上限保护：文档数超过 `SYNC_DIFF_MAX_DOCS` 时不做自动比对——rglob 整个大目录
   * 会有明显耗时，宁可让用户点「再同步」时再算。
   */
  useEffect(() => {
    if (!selectedId) return undefined;
    const sourcePath = String(selected?.syncSourcePath || "").trim();
    if (!sourcePath) {
      setSyncDiff(null);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          // 文档数过多时跳过自动比对，避免大目录扫描拖慢打开速度。
          if (docs.length > SYNC_DIFF_MAX_DOCS) return;
          const plan = await api.previewOwnedKnowledgeSync(selectedId, { path: sourcePath });
          if (cancelled) return;
          const create = Number(plan?.createTotal || 0);
          const update = Number(plan?.updateTotal || 0);
          const prune = Number(plan?.pruneTotal || 0);
          setSyncDiff(create + update + prune > 0 ? { create, update, prune } : null);
        } catch {
          // 差异检测是辅助信息，失败不该打扰用户。
          if (!cancelled) setSyncDiff(null);
        }
      })();
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [selectedId, selected?.syncSourcePath, docs.length]);

  // 库名挂到客户端全局顶栏（#tauri-main-chrome），不占页面内顶区。
  useEffect(() => {
    if (route.view !== "detail") return undefined;
    const chrome = document.getElementById("tauri-main-chrome");
    const drag = chrome?.querySelector(".tauri-main-chrome-drag");
    if (!chrome || !drag) return undefined;

    let el = document.getElementById("ko-chrome-title");
    if (!el) {
      el = document.createElement("div");
      el.id = "ko-chrome-title";
      el.className = "tauri-main-chrome-kb-title";
      el.setAttribute("data-testid", "ko-page-title");
      drag.appendChild(el);
    }
    el.textContent = selected?.name || "…";
    el.title = selected?.name || "";
    chrome.classList.add("tauri-main-chrome--kb-detail");

    return () => {
      el?.remove();
      chrome.classList.remove("tauri-main-chrome--kb-detail");
    };
  }, [route.view, selected?.name]);

  const settingsBase = useMemo(
    () => bases.find((b) => b.id === settingsKbId) || selected,
    [bases, settingsKbId, selected],
  );

  const docsById = useMemo(() => {
    const map = {};
    for (const d of docs || []) {
      if (d?.id) map[d.id] = d;
    }
    return map;
  }, [docs]);

  const jobLedger = useMemo(() => {
    const running = [];
    const queued = [];
    for (const job of jobItems || []) {
      const st = String(job?.state || "");
      if (st === "running") running.push(job);
      else if (st === "queued") queued.push(job);
    }
    const activeDocIds = new Set(
      [...running, ...queued].map((j) => String(j.docId || j.doc_id || "").trim()).filter(Boolean),
    );
    // Docs waiting on parse without an active job yet (orphan pending).
    const pendingDocs = (docs || [])
      .filter((d) => {
        const ps = String(d.parseStatus || "");
        return (ps === "pending" || ps === "processing") && !activeDocIds.has(String(d.id || ""));
      })
      .slice(0, 30);
    return { running, queued, pendingDocs };
  }, [jobItems, docs]);

  const showJobLedger =
    !!jobStats && (jobStats.active > 0 || jobStats.pendingDocs > 0 || jobStats.error > 0);

  const jobChipBusy = !!(jobStats && (jobStats.active > 0 || jobStats.pendingDocs > 0));
  const jobChipLabel = useMemo(() => {
    if (!jobStats) return "";
    if (jobChipBusy) {
      const running = jobLedger.running[0];
      const pct = Number(running?.progress?.percent);
      const pctText = Number.isFinite(pct) && pct > 0 ? ` · ${Math.round(pct)}%` : "";
      const name = running ? jobDocLabel(running, docsById) : "";
      if (name && pctText) return `索引中 ${name}${pctText}`;
      return `索引中 · 排队 ${jobStats.queued || 0} · 进行 ${jobStats.running || 0}`;
    }
    if (jobStats.error) return `索引失败 ${jobStats.error} 项 · 点开查看`;
    return "处理进度";
  }, [jobStats, jobChipBusy, jobLedger.running, docsById]);

  // Current embedding binding of the base being edited (ref prefers model name).
  const settingsCurrentRef = String(
    settingsBase?.embeddingModelRef || settingsBase?.embeddingModel || "",
  ).trim();

  // Dropdown options；全局默认作为真实选项列出。
  // 修复原因：旧绑定已不在模型目录时，原先会插入一条「text-embedding-3-small
  // （当前旧绑定 · 不在模型列表中）」的占位项，用户既选不了也删不掉，看起来像
  // 假模型。现在只列 sidecar 真实可用的模型；旧绑定在下方提示里说明。
  const settingsEmbOptions = useMemo(() => {
    const opts = Array.isArray(embOptions) ? [...embOptions] : [];
    return opts.map((o) =>
      String(o.value) === defaultEmbRef ? { ...o, label: `${o.label}（全局默认）` } : o,
    );
  }, [embOptions, defaultEmbRef]);

  const settingsEmbChanged = useMemo(() => {
    const next = String(settingsEmbRef || "").trim();
    return !!(next && next !== settingsCurrentRef);
  }, [settingsEmbRef, settingsCurrentRef]);

  const settingsChatChanged = useMemo(() => {
    const next = String(settingsChatModel || "").trim();
    const prev = String(kbGlobalSettings?.chatModel || "").trim();
    return next !== prev;
  }, [settingsChatModel, kbGlobalSettings?.chatModel]);

  const settingsVectorChanged = useMemo(() => {
    if (!settingsBase) return false;
    return settingsVectorEnabled !== Boolean(settingsBase.vectorEnabled !== false);
  }, [settingsBase, settingsVectorEnabled]);

  const settingsDirty = useMemo(() => {
    if (!settingsBase) return false;
    const name = String(settingsName || "").trim();
    const desc = String(settingsDesc || "").trim();
    return (
      name !== String(settingsBase.name || "").trim() ||
      desc !== String(settingsBase.description || "").trim() ||
      settingsEmbChanged ||
      settingsChatChanged ||
      settingsSummary !== Boolean(settingsBase.summaryEnabled) ||
      settingsWiki !== Boolean(settingsBase.wikiEnabled) ||
      settingsGraph !== Boolean(settingsBase.graphEnabled) ||
      String(settingsChunkSize) !== String(settingsBase.chunkSize ?? "") ||
      String(settingsChunkOverlap) !== String(settingsBase.chunkOverlap ?? "") ||
      String(settingsChunkStrategy || "auto") !==
        String(settingsBase.chunkStrategy || "auto") ||
      Number(settingsRetrievalK) !== Number(settingsBase.retrievalK ?? 6) ||
      Number(settingsContextBudget) !== Number(settingsBase.contextCharBudget ?? 12000) ||
      settingsVectorChanged
    );
  }, [
    settingsBase,
    settingsName,
    settingsDesc,
    settingsEmbChanged,
    settingsChatChanged,
    settingsSummary,
    settingsWiki,
    settingsGraph,
    settingsChunkSize,
    settingsChunkOverlap,
    settingsChunkStrategy,
    settingsRetrievalK,
    settingsContextBudget,
    settingsVectorChanged,
  ]);

  const filteredBases = useMemo(() => {
    const q = listFilter.trim().toLowerCase();
    if (!q) return bases;
    return bases.filter(
      (b) =>
        String(b.name || "")
          .toLowerCase()
          .includes(q) ||
        String(b.description || "")
          .toLowerCase()
          .includes(q),
    );
  }, [bases, listFilter]);

  const docTree = useMemo(() => buildDocTree(docs, folders), [docs, folders]);

  const recentDocs = useMemo(
    () =>
      [...docs]
        .sort((a, b) =>
          String(b.updatedAt || b.createdAt || "").localeCompare(
            String(a.updatedAt || a.createdAt || ""),
          ),
        )
        .slice(0, 4),
    [docs],
  );

  const selectedDoc = useMemo(
    () => docs.find((d) => d.id === selectedDocId) || null,
    [docs, selectedDocId],
  );

  /**
   * Bound local folder → V4 WorkspaceFileTree (same as chat workspace-browse).
   * No sync source → CatalogTreeNodes from KB folderPath/fileName (imported / hand-written docs).
   */
  const localTreeRoot = useMemo(
    () => String(selected?.syncSourcePath || "").trim(),
    [selected?.syncSourcePath],
  );

  // Only force-reveal in the tree for non-tree opens (search / citation).
  // Binding every selectedDoc → activePreviewPath re-runs ancestor loadDirectory
  // (and empty-dir deep scans) on every click, which feels like a multi-second stall.
  const [treeRevealPath, setTreeRevealPath] = useState(null);

  function absPathForDoc(doc) {
    if (!localTreeRoot || !doc) return null;
    const folder = String(doc.folderPath || "")
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "");
    const name = String(doc.fileName || "").trim();
    if (!name) return null;
    const rel = folder ? `${folder}/${name}` : name;
    return `${localTreeRoot.replace(/[/\\]+$/, "")}/${rel}`.replace(/\\/g, "/");
  }

  function openDocFromTreePath(absPath) {
    const hit = findOwnedDocByWorkspacePath(docs, localTreeRoot, absPath);
    if (hit?.id) {
      // Tree already highlighted the row — skip activePreviewPath expand/scan.
      setTreeRevealPath(null);
      setTreeMissPath("");
      setTab("docs");
      if (hit.id === selectedDocId) {
        // 同一文档再点：给反馈并强制刷新正文
        setDocContentEpoch((n) => n + 1);
        return;
      }
      // 立刻清旧正文，避免 PDF↔MD 切换时用上一份 fileName 误开原件预览
      setDocContent(null);
      setDocContentLoading(true);
      setSelectedDocId(hit.id);
      applyDocHash(hit.id);
      return;
    }
    const miss = String(absPath || "").replace(/\\/g, "/");
    setTreeMissPath(miss);
    setSelectedDocId("");
    setDocContent(null);
    setTab("docs");
    // 区分两种「点不开」，给的下一步动作不同：
    // - 同目录下有同名但不同扩展名的文档 → 多半是格式不支持或被改名
    // - 完全找不到 → 磁盘上有、库里没有，需要同步
    const leaf = miss.split("/").pop() || "";
    const stem = leaf.replace(/\.[^.]+$/, "");
    const sameStem = docs.find((d) => {
      const other = String(d.fileName || "");
      return other && other !== leaf && other.replace(/\.[^.]+$/, "") === stem;
    });
    notify(
      sameStem
        ? `库里只有同名文件的其它格式（${sameStem.fileName}）；该扩展名可能不支持或已被改名`
        : "该文件尚未入库索引；可在上方「再同步」后重试",
    );
  }

  /**
   * 磁盘与索引的差异（2026-12-04）。
   *
   * 文件树显示磁盘内容、索引只覆盖入库文件，两者不一致时用户点开才知道打不开。
   * 这里复用后端已有的 `kb.sync.preview`（干跑，不写库）在进库时主动比对一次，
   * 只取总数用于提示条；详细清单仍走原有的「同步预览」弹窗。
   *
   * 大目录（几千文件）扫描有成本，所以设了上限：文件数超过阈值时不自动扫，
   * 只在用户主动点「再同步」时才算。
   */
  const [syncDiff, setSyncDiff] = useState(null); // { create, update, prune } | null
  /**
   * 上一次检索的重排序状态（2026-12-04）。
   *
   * 后端返回 rerankApplied / rerankError / rerankCandidates；用户需要知道
   * 「这次结果到底有没有经过模型精排」，否则重排序悄悄降级了也没人发现。
   */
  const [rerankStatus, setRerankStatus] = useState(null);

  useEffect(() => {
    const paths = new Set();
    const walk = (n) => {
      n.children.forEach((c) => {
        paths.add(c.path);
        walk(c);
      });
    };
    walk(docTree);
    setExpandedFolders(paths);
  }, [selectedId, docs.map((d) => d.id).join("|")]);

  useEffect(() => {
    if (selectedDocId && !docs.some((d) => d.id === selectedDocId)) {
      setSelectedDocId("");
      setDocContent(null);
    }
  }, [docs, selectedDocId]);

  useEffect(() => {
    if (!selectedDocId) {
      setDocContent(null);
      setDocContentLoading(false);
      setRelatedDocs([]);
      setDocLinks(null);
      setBodyEditing(false);
      setEditDirty(false);
      return undefined;
    }
    setTreeMissPath("");
    setBodyEditing(false);
    setEditDirty(false);
    setDocLinks(null);
    setDocContent(null);
    let cancelled = false;
    setDocContentLoading(true);
    (async () => {
      try {
        // Content first — don't block the reader on links / related graph.
        const payload = await api.getOwnedKnowledgeDocumentContent(selectedDocId);
        if (cancelled) return;
        setDocContent(payload);
        setEditDraft(payload?.content || "");
        setEditDirty(false);
        setDocContentLoading(false);
        const links = await api.getOwnedKnowledgeDocumentLinks(selectedDocId).catch(() => null);
        if (!cancelled) setDocLinks(links);
      } catch (e) {
        if (!cancelled) {
          setDocContent(null);
          setDocLinks(null);
          setDocContentLoading(false);
          notify(e?.message || "加载文档内容失败");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedDocId, notify, docContentEpoch]);

  useEffect(() => {
    setChunksPanelOpen(false);
  }, [selectedDocId]);

  // After parse finishes (pending/processing → completed), refresh reader body.
  useEffect(() => {
    if (!selectedDocId) {
      prevParseStatusRef.current = "";
      return;
    }
    const st = String(selectedDoc?.parseStatus || "");
    const prev = prevParseStatusRef.current;
    if (prev && (prev === "pending" || prev === "processing") && st === "completed") {
      setDocContentEpoch((n) => n + 1);
    }
    prevParseStatusRef.current = st;
  }, [selectedDocId, selectedDoc?.parseStatus]);

  // 以列表元数据为准（切文档瞬间 docContent 仍可能是上一份）
  const activeFileName = selectedDoc?.fileName || docContent?.fileName || "";
  const activeIsBinaryOriginal = isKnowledgeBinaryOriginal(activeFileName);
  const activeIsTextDoc = !activeIsBinaryOriginal;
  const canEditBody = useMemo(() => {
    const name = String(activeFileName || "").toLowerCase();
    const source = String(docContent?.source || "");
    if (activeIsBinaryOriginal) return false;
    return source === "raw" || /\.(md|markdown|mdx|txt)$/i.test(name);
  }, [activeFileName, activeIsBinaryOriginal, docContent?.source]);

  const hasMdContent = !!(docContent?.content || (canEditBody && bodyEditing));
  // 二进制：原件预览；文本：源码视图也叫 original
  const showBinaryOriginalPane = readerFormat === "original" && activeIsBinaryOriginal;
  const showTextSourcePane = activeIsTextDoc && (readerFormat === "original" || bodyEditing);
  const showTextPreviewPane = activeIsTextDoc && readerFormat === "preview" && !bodyEditing;
  const showParsedMdPane = activeIsBinaryOriginal && readerFormat === "md";

  // readerMarkdown 必须排在查找 effect 之前：effect 的依赖数组里读了
  // `readerMarkdown.length`，写在后面会触发 TDZ（Cannot access before initialization）。
  const readerMarkdown = bodyEditing ? editDraft : docContent?.content || "";
  const docHeadings = useMemo(() => parseMarkdownHeadings(readerMarkdown), [readerMarkdown]);

  // ── 文档内查找（Ctrl+F）────────────────────────────────────────────
  // 只在渲染出来的正文上搜；源码视图是 <pre> 全文，交给系统原生查找更合适。
  const findUsable = showTextPreviewPane || showParsedMdPane;
  useEffect(() => {
    if (!findOpen || !findUsable) return undefined;
    const timer = window.setTimeout(() => {
      const ranges = collectDocMatches(readerBodyRef.current, findQuery);
      setFindRanges(ranges);
      setFindIndex(0);
      if (ranges.length) focusDocMatch(ranges[0]);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [findQuery, findOpen, findUsable, selectedDocId, readerFormat, readerMarkdown.length]);

  const jumpFind = (step) => {
    if (!findRanges.length) return;
    const next = (findIndex + step + findRanges.length) % findRanges.length;
    setFindIndex(next);
    focusDocMatch(findRanges[next]);
  };

  useEffect(() => {
    const onKey = (event) => {
      const isFind =
        (event.ctrlKey || event.metaKey) && String(event.key || "").toLowerCase() === "f";
      if (!isFind) return;
      // 只在「读一篇文档」的时候接管 Ctrl+F，其它页签（检索/Wiki/图谱）保持
      // 浏览器默认行为——那里的查找本来就不是正文查找。
      if (tab !== "docs" || !selectedDocId || !findUsable) return;
      event.preventDefault();
      setFindOpen(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [tab, selectedDocId, findUsable]);

  useReaderMarkdownEnhance(
    readerBodyRef,
    `${selectedDocId}:${readerMarkdown.length}:${bodyEditing}:${readerFormat}`,
  );

  useEffect(() => {
    setTocFloatOpen(false);
    setActiveHeading("");
    setBodyEditing(false);
    setEditDirty(false);
  }, [selectedDocId]);

  // 换文档时按类型设默认：文本→预览，二进制→原文件
  useEffect(() => {
    if (!selectedDocId) return;
    setReaderFormat(activeIsBinaryOriginal ? "original" : "preview");
  }, [selectedDocId, activeIsBinaryOriginal]);

  useEffect(() => {
    // 文本切回预览、或二进制离开源码编辑态时，退出编辑
    if (bodyEditing && activeIsTextDoc && readerFormat === "preview") {
      setBodyEditing(false);
      setEditDirty(false);
      setEditDraft(docContent?.content || "");
    }
  }, [readerFormat, bodyEditing, activeIsTextDoc, docContent?.content]);

  // Poll document while summary is generating
  useEffect(() => {
    const st = String((docContent || selectedDoc)?.summaryStatus || "");
    if (!selectedDocId || (st !== "pending" && st !== "processing")) return undefined;
    const id = window.setInterval(async () => {
      try {
        const d = await api.getOwnedKnowledgeDocument(selectedDocId);
        setDocContent((prev) => (prev ? { ...prev, ...d } : d));
        setDocs((prev) => prev.map((x) => (x.id === d.id ? { ...x, ...d } : x)));
        if (["completed", "failed", "skipped"].includes(String(d.summaryStatus || ""))) {
          window.clearInterval(id);
          setSummaryBusy(false);
        }
      } catch {
        /* ignore */
      }
    }, 2000);
    return () => window.clearInterval(id);
  }, [selectedDocId, (docContent || selectedDoc)?.summaryStatus]);

  // Related knowledge via title search, fallback to keyword (exclude current)
  useEffect(() => {
    if (!selectedId || !selectedDocId) {
      setRelatedDocs([]);
      return undefined;
    }
    const title = String(
      (docContent || selectedDoc)?.title || (docContent || selectedDoc)?.fileName || "",
    ).trim();
    if (!title) {
      setRelatedDocs([]);
      return undefined;
    }
    let cancelled = false;
    const pickRelated = (hits) => {
      const seen = new Set();
      const items = [];
      for (const h of hits || []) {
        if (!h.docId || h.docId === selectedDocId || seen.has(h.docId)) continue;
        seen.add(h.docId);
        items.push({
          docId: h.docId,
          title: h.title || h.fileName || "相关文档",
          snippet: String(h.content || "").slice(0, 120),
        });
        if (items.length >= 3) break;
      }
      return items;
    };
    (async () => {
      try {
        let items = [];
        const titleRes = await api.searchOwnedKnowledge(selectedId, {
          query: title,
          mode: "title",
          topK: 8,
        });
        items = pickRelated(titleRes.items);
        if (!items.length) {
          const kw = await api.searchOwnedKnowledge(selectedId, {
            query: title,
            mode: "keyword",
            topK: 8,
          });
          items = pickRelated(kw.items);
        }
        if (!cancelled) setRelatedDocs(items);
      } catch {
        if (!cancelled) setRelatedDocs([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    selectedId,
    selectedDocId,
    (docContent || selectedDoc)?.title,
    (docContent || selectedDoc)?.fileName,
  ]);

  function toggleFolder(path) {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  const loadEmbeddingOptions = useCallback(async () => {
    try {
      const [list, settings] = await Promise.all([
        api.listModels(),
        api.getOwnedKnowledgeSettings().catch(() => ({})),
      ]);
      const models = Array.isArray(list?.models) ? list.models : [];
      const opts = collectEmbeddingModelOptions(models);
      setEmbOptions(opts);
      const effective = String(
        settings?.effectiveEmbeddingModel || settings?.defaultEmbeddingModel || "",
      );
      setDefaultEmbRef(effective);
      return { opts, effective };
    } catch {
      setEmbOptions([]);
      return { opts: [], effective: "" };
    }
  }, []);

  async function openCreateBase() {
    const { opts, effective } = await loadEmbeddingOptions();
    setCreateName("我的知识库");
    setCreateEmbRef(effective || opts[0]?.value || "");
    setCreateOpen(true);
  }

  async function submitCreateBase() {
    const name = String(createName || "").trim();
    if (!name) {
      notify("请填写知识库名称");
      return;
    }
    if (!embOptions.length) {
      notify("请先在 设置 → 知识库 中添加向量模型");
      return;
    }
    setBusy(true);
    try {
      const base = await api.createOwnedKnowledgeBase({
        name,
        embeddingModelRef: createEmbRef || undefined,
      });
      setCreateOpen(false);
      await loadBases();
      goOwnedDetail(base.id);
      notify("已创建知识库");
    } catch (e) {
      notify(e?.message || "创建失败");
    } finally {
      setBusy(false);
    }
  }

  async function openBaseSettings(baseOrNull) {
    // Guard: callers may pass a click event (onClick={openBaseSettings}); only
    // accept a real base object, otherwise fall back to the selected base.
    const base = baseOrNull && baseOrNull.id ? baseOrNull : selected;
    if (!base) return;
    const { opts, effective } = await loadEmbeddingOptions();
    const current =
      base.embeddingModelRef ||
      opts.find((o) => o.value === base.embeddingModel)?.value ||
      base.embeddingModel ||
      effective ||
      "";
    setSettingsKbId(base.id);
    setSettingsName(base.name || "");
    setSettingsDesc(base.description || "");
    setSettingsEmbRef(current);
    setSettingsRebind(false);
    setSettingsSummary(Boolean(base.summaryEnabled));
    setSettingsWiki(Boolean(base.wikiEnabled));
    setSettingsGraph(Boolean(base.graphEnabled));
    setSettingsVectorEnabled(base.vectorEnabled !== false);
    setSettingsChunkSize(String(base.chunkSize ?? base.chunkSizeRecommended ?? ""));
    setSettingsChunkOverlap(String(base.chunkOverlap ?? base.chunkOverlapRecommended ?? ""));
    setSettingsChunkStrategy(String(base.chunkStrategy || "auto"));
    setSettingsRetrievalK(String(base.retrievalK ?? 6));
    setSettingsContextBudget(String(base.contextCharBudget ?? 12000));
    setSettingsTab("general");
    setSettingsOpen(true);
    const global = await reloadKbGlobalSettings();
    setSettingsChatModel(String(global?.chatModel || "").trim());
  }

  // 分块 → 原文定位（2026-12-13）：分块面板只能看切片文本，看不出它落在正文
  // 哪一段，于是「切得对不对」没法核对。把分块开头回查到渲染后的正文。
  function focusChunkInBody(chunk) {
    const text = String(chunk?.content || "");
    if (!text.trim()) {
      notify("该分块没有内容");
      return;
    }
    setChunksPanelOpen(false);
    if (activeIsTextDoc) setReaderFormat("preview");
    // 面板关闭与视图切回要一帧才生效，否则滚动的还是旧容器。
    window.setTimeout(() => {
      const ok = locateTextInContainer(readerBodyRef.current, text);
      if (!ok) notify("未在正文中找到该分块起点（文档可能已更新，可重建索引后再试）");
    }, 60);
  }

  async function submitBaseSettings() {
    const kbId = settingsKbId || selectedId;
    if (!kbId) return;
    const base = bases.find((b) => b.id === kbId) || settingsBase;
    const name = String(settingsName || "").trim();
    if (!name) {
      notify("请填写知识库名称");
      return;
    }
    const description = String(settingsDesc || "").trim();
    const prev = String(base?.embeddingModelRef || base?.embeddingModel || "").trim();
    const next = String(settingsEmbRef || "").trim();
    const embChanged = !!(next && next !== prev);
    const chatNext = String(settingsChatModel || "").trim();
    const chatPrev = String(kbGlobalSettings?.chatModel || "").trim();
    const chatChanged = chatNext !== chatPrev;
    const nameChanged = name !== String(base?.name || "").trim();
    const descChanged = description !== String(base?.description || "").trim();
    const summaryChanged = settingsSummary !== Boolean(base?.summaryEnabled);
    const wikiChanged = settingsWiki !== Boolean(base?.wikiEnabled);
    const graphChanged = settingsGraph !== Boolean(base?.graphEnabled);
    const prevVectorOn = base?.vectorEnabled !== false;
    const vectorChanged = settingsVectorEnabled !== prevVectorOn;
    // 分块参数：后端按 base 行切分，改动只对之后导入/重建的文档生效，
    // 所以保存前必须说清「要重建索引」，不能让人以为立刻变。
    const chunkSizeNext = Number(settingsChunkSize);
    const chunkOverlapNext = Number(settingsChunkOverlap);
    if (!Number.isFinite(chunkSizeNext) || chunkSizeNext < 64 || chunkSizeNext > 8192) {
      notify("块大小需在 64–8192 字符之间");
      return;
    }
    if (
      !Number.isFinite(chunkOverlapNext) ||
      chunkOverlapNext < 0 ||
      chunkOverlapNext >= chunkSizeNext
    ) {
      notify("重叠必须小于块大小");
      return;
    }
    const chunkChanged =
      chunkSizeNext !== Number(base?.chunkSize) ||
      chunkOverlapNext !== Number(base?.chunkOverlap) ||
      settingsChunkStrategy !== String(base?.chunkStrategy || "auto");
    // 检索参数：只影响之后的提问，不动索引，所以不弹"重建索引"确认。
    const retrievalKNext = Number(settingsRetrievalK);
    const contextBudgetNext = Number(settingsContextBudget);
    if (!Number.isInteger(retrievalKNext) || retrievalKNext < 1 || retrievalKNext > 20) {
      notify("检索片段数需在 1–20 之间");
      return;
    }
    if (
      !Number.isFinite(contextBudgetNext) ||
      contextBudgetNext < 500 ||
      contextBudgetNext > 50000
    ) {
      notify("上下文预算需在 500–50000 字符之间");
      return;
    }
    const retrievalChanged =
      retrievalKNext !== Number(base?.retrievalK ?? 6) ||
      contextBudgetNext !== Number(base?.contextCharBudget ?? 12000);

    if (embChanged) {
      const ok = await showConfirm(
        `更换向量模型将清空现有向量并按「${next}」整库重建索引，是否继续？`,
      );
      if (!ok) return;
    }
    if (vectorChanged && !settingsVectorEnabled) {
      const ok = await showConfirm(
        "关闭语义向量后，本库将仅用关键词检索，并清空现有向量。失败文档会尝试降级为可检索。是否继续？",
      );
      if (!ok) return;
    }
    if (vectorChanged && settingsVectorEnabled) {
      const ok = await showConfirm("开启语义向量后将按当前模型整库重建索引，是否继续？");
      if (!ok) return;
    }
    if (chunkChanged) {
      const ok = await showConfirm(
        "分块参数只影响之后导入或重建索引的文档；已索引文档需点「按当前模型重建索引」才会按新参数重新切分。是否保存？",
      );
      if (!ok) return;
    }

    setBusy(true);
    try {
      let res = null;
      if (chatChanged) {
        await api.setOwnedKnowledgeSettings({ chatModel: chatNext || null });
      }

      const metaPatch = {};
      if (nameChanged) metaPatch.name = name;
      if (descChanged) metaPatch.description = description;
      if (summaryChanged) metaPatch.summaryEnabled = settingsSummary;
      if (wikiChanged) metaPatch.wikiEnabled = settingsWiki;
      if (graphChanged) metaPatch.graphEnabled = settingsGraph;
      if (vectorChanged) metaPatch.vectorEnabled = settingsVectorEnabled;
      if (chunkChanged) {
        metaPatch.chunkSize = chunkSizeNext;
        metaPatch.chunkOverlap = chunkOverlapNext;
        metaPatch.chunkStrategy = settingsChunkStrategy;
      }
      if (retrievalChanged) {
        metaPatch.retrievalK = retrievalKNext;
        metaPatch.contextCharBudget = contextBudgetNext;
      }

      // Only touch embedding binding when it actually changed; a metadata-only
      // save must never trigger a reindex. In-place rebuild is a separate action.
      // Turning vector on/off intentionally queues reindex via the backend.
      if (Object.keys(metaPatch).length || embChanged) {
        res = await api.updateOwnedKnowledgeBase(kbId, {
          ...metaPatch,
          ...(embChanged && settingsVectorEnabled ? { embeddingModelRef: next } : {}),
        });
      }

      setSettingsOpen(false);
      setSettingsKbId("");
      await loadBases();
      await reloadKbGlobalSettings();
      if (res?.reindexQueued) {
        notify(
          settingsVectorEnabled
            ? `正在重建索引 ${res.reindexQueued} 篇文档…`
            : `正在按仅关键词修复 ${res.reindexQueued} 篇文档…`,
        );
      } else if ((graphChanged && settingsGraph) || (wikiChanged && settingsWiki)) {
        // 开关只是打开能力，实际数据要另外生成——不提示的话用户会以为
        // 「开了就生效」，然后发现图谱/ Wiki 还是空的。
        const steps = [
          graphChanged && settingsGraph ? "「图谱」页点「抽取实体」" : "",
          wikiChanged && settingsWiki ? "「Wiki」页点「生成 Wiki」" : "",
        ].filter(Boolean);
        notify(`已开启。还需到 ${steps.join("、")} 才会产生内容`);
      } else if (chunkChanged) {
        notify("分块参数已保存；点「重建索引」后对已有文档生效");
      } else {
        notify("知识库设置已保存");
      }
    } catch (e) {
      notify(e?.message || "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function rebuildVectors(kbIdOverride) {
    const kbId =
      (typeof kbIdOverride === "string" ? kbIdOverride : "") ||
      settingsKbId ||
      selectedId ||
      selected?.id;
    const base = bases.find((b) => b.id === kbId) || settingsBase;
    if (!kbId) return;
    // In-place rebuild: keep the current binding, do NOT pass embeddingModelRef.
    const current = String(base?.embeddingModelRef || base?.embeddingModel || "").trim();
    if (!current) {
      notify("当前知识库尚未绑定向量模型，请先在下方选择模型并保存。");
      return;
    }
    const ok = await showConfirm(
      base?.embeddingDim
        ? `将按当前模型「${current}」清空并整库重建索引（不更换模型），是否继续？`
        : `将按当前模型「${current}」为该库建立索引，是否继续？`,
    );
    if (!ok) return;
    setBusy(true);
    try {
      const res = await api.reindexOwnedKnowledgeBase(kbId, { force: true });
      setSettingsOpen(false);
      setSettingsKbId("");
      await loadBases();
      notify(res?.reindexQueued ? `已排队向量化 ${res.reindexQueued} 篇文档` : "已提交向量化任务");
    } catch (e) {
      notify(e?.message || "向量化失败");
    } finally {
      setBusy(false);
    }
  }

  async function deleteBase(kbId, name) {
    const target = bases.find((b) => b.id === kbId);
    if (target?.builtin) {
      notify("系统内置知识库不可删除");
      return;
    }
    if (!(await showConfirm(`删除知识库「${name || kbId}」？文档与索引将一并移除。`))) return;
    setBusy(true);
    try {
      await api.deleteOwnedKnowledgeBase(kbId);
      if (selectedId === kbId) goOwnedList();
      await loadBases();
      notify("已删除知识库");
    } catch (e) {
      notify(e?.message || "删除失败");
    } finally {
      setBusy(false);
    }
  }

  async function pickAndImportLocalFolder() {
    if (!selectedId) return;
    // Desktop: 原生目录选择 → 同步预览清单 → import。sidecar 会记住源目录，
    // 之后「同步本地文件夹」（resync）才可用。
    if (hasKnowledgeDirectoryPicker()) {
      try {
        const path = await selectKnowledgeDirectory();
        if (!path) return; // 用户取消
        await openSyncPreview({ mode: "import", path });
      } catch (e) {
        notify(e?.message || "选择本地文件夹失败");
      }
      return;
    }
    // Web fallback: browser directory picker (upserts; no disk sync source).
    folderRef.current?.click();
  }

  async function onPickFolderFiles(fileList) {
    if (!selectedId || !fileList?.length) return;
    setBusy(true);
    try {
      let uploaded = 0;
      let skipped = 0;
      for (const file of Array.from(fileList)) {
        const rel = file.webkitRelativePath || file.name;
        if (shouldSkipKnowledgeRelPath(rel)) {
          skipped += 1;
          continue;
        }
        const folderPath = folderPathFromRelative(rel);
        try {
          await api.uploadOwnedKnowledgeDocument(selectedId, file, folderPath);
          uploaded += 1;
        } catch (e) {
          const msg = String(e?.message || e || "");
          if (/unsupported file type/i.test(msg)) {
            skipped += 1;
            continue;
          }
          throw e;
        }
      }
      await loadDocs(selectedId);
      await loadBases();
      if (uploaded === 0) {
        notify(
          skipped
            ? `没有可导入的文件（已跳过 ${skipped} 个压缩包/隐藏/临时文件）`
            : "没有可导入的文件",
        );
      } else {
        notify(
          `已从本地文件夹导入 ${uploaded} 个文件，正在索引…` +
            (skipped ? `（已跳过 ${skipped} 个）` : ""),
        );
      }
    } catch (e) {
      notify(e?.message || "导入本地文件夹失败");
    } finally {
      setBusy(false);
      if (folderRef.current) folderRef.current.value = "";
    }
  }

  async function submitManual() {
    if (!selectedId || !manualBody.trim()) return;
    setBusy(true);
    try {
      // 编辑已有文档：标题不可改（它决定文件名），只回写正文。
      if (editingDocId) {
        await api.updateOwnedKnowledgeDocumentContent(editingDocId, { content: manualBody });
        setManualOpen(false);
        setEditingDocId("");
        setManualTitle("");
        setManualBody("");
        await loadDocs(selectedId);
        notify("已保存，重新索引中");
        return;
      }
      if (!manualTitle.trim()) return;
      await api.createOwnedKnowledgeManual(selectedId, {
        title: manualTitle.trim(),
        content: manualBody,
      });
      setManualOpen(false);
      setManualTitle("");
      setManualBody("");
      await loadDocs(selectedId);
      notify("已写入笔记并开始索引");
    } catch (e) {
      notify(e?.message || "保存失败");
    } finally {
      setBusy(false);
    }
  }

  /**
   * 在线编辑已有文本文档。
   *
   * 只做 `content` 的读写往返 —— PDF/DOCX 这类二进制原文件不在可编辑名单里
   * （见 `isEditableDoc`），写回字符串会把原文件写坏。
   */
  async function openEditDoc(doc) {
    if (!doc?.id) return;
    setBusy(true);
    try {
      const detail = await api.getOwnedKnowledgeDocumentContent(doc.id);
      setEditingDocId(doc.id);
      setManualTitle(String(detail.title || doc.title || doc.fileName || ""));
      setManualBody(String(detail.content || ""));
      setTab("docs");
      setManualOpen(true);
    } catch (e) {
      notify(e?.message || "读取文档内容失败");
    } finally {
      setBusy(false);
    }
  }

  /** 下载原始文件。sidecar 直接回 bytes，这里转成 a[download] 触发保存。 */
  async function downloadDoc(doc) {
    if (!doc?.id) return;
    try {
      const blob = await api.fetchOwnedKnowledgeDocumentFileBlob(doc.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = String(doc.fileName || doc.title || "document");
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) {
      notify(e?.message || "下载失败：原文件可能已不在本地");
    }
  }

  async function runSearch(explicitQuery) {
    // 2026-12-13：历史记录/推荐词点一下就要能搜，而 setState 是异步的，
    // 所以允许把查询词直接传进来，别指望刚 setQuery 的 state。
    const effectiveQuery = String(explicitQuery ?? query ?? "").trim();
    if (!selectedId || !effectiveQuery) return;
    setBusy(true);
    try {
      const tags = tagFilter
        .split(/[,，\s]+/)
        .map((t) => t.trim().replace(/^#/, ""))
        .filter(Boolean);
      const res = await api.searchOwnedKnowledge(selectedId, {
        query: effectiveQuery,
        mode: searchMode || "hybrid",
        topK: 8,
        tags,
      });
      setHits(res.items || []);
      setRerankStatus({
        applied: Boolean(res.rerankApplied),
        error: String(res.rerankError || ""),
        candidates: Number(res.rerankCandidates || 0),
      });
      if (res.degraded) notify("语义索引未就绪，已降级为关键词检索");
    } catch (e) {
      notify(e?.message || "检索失败");
    } finally {
      setBusy(false);
    }
  }

  async function generateOverview(force = false) {
    if (!selectedDocId || summaryBusy) return;
    setSummaryBusy(true);
    try {
      const res = await api.enqueueOwnedKnowledgeDocumentSummary(selectedDocId, { force });
      if (res.summaryText && !res.queued) {
        setDocContent((prev) =>
          prev
            ? { ...prev, summaryText: res.summaryText, summaryStatus: res.status || "completed" }
            : prev,
        );
        setSummaryBusy(false);
        notify("已有知识概览");
        return;
      }
      notify(force ? "正在重新生成概览…" : "已开始生成知识概览…");
      const d = await api.getOwnedKnowledgeDocument(selectedDocId);
      setDocContent((prev) => (prev ? { ...prev, ...d } : d));
      setDocs((prev) => prev.map((x) => (x.id === d.id ? { ...x, ...d } : x)));
    } catch (e) {
      setSummaryBusy(false);
      notify(e?.message || "生成概览失败");
    }
  }

  /**
   * 把「当前打开的文档」写进 hash（`?doc=`），或写回不带 doc 的库地址。
   *
   * 解析侧（`parseOwnedRoute`）本来就读 `?doc=`，但打开时没写，于是从引用跳进来
   * 之后一刷新就回到文档列表。只在打开动作里调用，不做全局 effect 同步，避免与
   * 「按 route.docId 打开文档」的 effect 互相触发。
   */
  function applyDocHash(docId) {
    if (!selectedId) return;
    const base = `/knowledge/owned/${encodeURIComponent(selectedId)}`;
    window.location.hash = docId ? `${base}?doc=${encodeURIComponent(docId)}` : base;
  }

  function openDocFromCitation(docId) {
    if (!docId) return;
    const doc = docs.find((d) => d.id === docId);
    const reveal = absPathForDoc(doc);
    if (reveal) setTreeRevealPath(reveal);
    setSelectedDocId(docId);
    setTab("docs");
    applyDocHash(docId);
  }

  async function removeDoc(docId) {
    if (!(await showConfirm("删除该文档？"))) return;
    try {
      await api.deleteOwnedKnowledgeDocument(docId);
      await loadDocs(selectedId);
    } catch (e) {
      notify(e?.message || "删除失败");
    }
  }

  /**
   * 对单个文档重新触发索引（表格失败行 + 作业浮层失败清单共用）。
   * 用 Set 记录在跑的 docId，两处按钮会同时变成「重试中…」。
   */
  async function retryDoc(docId, label) {
    if (!selectedId || !docId) return;
    setRetryingDocs((prev) => {
      const next = new Set(prev);
      next.add(docId);
      return next;
    });
    try {
      await api.retryOwnedDocument(selectedId, docId);
      notify(`已重新加入队列: ${label || docId}`);
      await loadDocs(selectedId);
    } catch (e) {
      notify(e?.message || "重试失败");
    } finally {
      setRetryingDocs((prev) => {
        const next = new Set(prev);
        next.delete(docId);
        return next;
      });
    }
  }

  async function saveDocContent() {
    if (!selectedDocId || !canEditBody || savingDoc) return;
    setSavingDoc(true);
    try {
      await api.updateOwnedKnowledgeDocumentContent(selectedDocId, {
        content: editDraft,
        title: (docContent || selectedDoc)?.title || undefined,
      });
      setEditDirty(false);
      setBodyEditing(false);
      setDocContentEpoch((n) => n + 1);
      await loadDocs(selectedId);
      notify("已保存并重新索引");
    } catch (e) {
      notify(e?.message || "保存失败");
    } finally {
      setSavingDoc(false);
    }
  }

  async function copyAgentBinding() {
    if (!selectedId) return;
    const snippet = `knowledgeBases:\n  - ${selectedId}\n`;
    try {
      await navigator.clipboard.writeText(snippet);
      notify("已复制 Agent 绑定配置，粘贴到 Agent Profile frontmatter 的 knowledgeBases");
    } catch {
      notify("复制失败，请手动填写：knowledgeBases: [" + selectedId + "]");
    }
  }

  async function editDocTags(doc) {
    const target = doc || docContent || selectedDoc;
    if (!selectedDocId || !target) return;
    const current = Array.isArray(target.tags) ? target.tags : [];
    const next = await showPrompt("编辑标签（逗号或空格分隔，留空清除）", current.join(", "));
    if (next === null) return;
    const tags = next
      .split(/[,，\s]+/)
      .map((tag) => tag.trim().replace(/^#/, ""))
      .filter(Boolean);
    try {
      const updated = await api.updateOwnedKnowledgeDocumentTags(selectedDocId, tags);
      setDocContent((prev) => (prev ? { ...prev, ...updated, tags } : prev));
      setDocs((prev) => prev.map((d) => (d.id === selectedDocId ? { ...d, ...updated, tags } : d)));
      await loadDocs(selectedId);
      notify(tags.length ? "标签已更新" : "标签已清除");
    } catch (e) {
      notify(e?.message || "更新标签失败");
    }
  }

  async function createFolderAt(parentPath = "") {
    if (!selectedId) return;
    const name = await showPrompt(
      parentPath ? `在「${parentPath}」下新建文件夹` : "新建文件夹名称",
      "新文件夹",
    );
    if (!name?.trim()) return;
    try {
      const res = await api.createOwnedKnowledgeFolder(selectedId, {
        parentPath: parentPath || "",
        path: name.trim(),
      });
      await loadDocs(selectedId);
      if (res.path) {
        setExpandedFolders((prev) => new Set([...prev, res.path, parentPath].filter(Boolean)));
      }
      notify(`已创建文件夹 ${res.path || name}`);
    } catch (e) {
      notify(e?.message || "创建文件夹失败");
    }
  }

  async function renameFolderAt(path, currentName) {
    if (!selectedId || !path) return;
    const next = await showPrompt("重命名文件夹", currentName || path.split("/").pop());
    if (!next?.trim()) return;
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const toPath = parent ? `${parent}/${next.trim()}` : next.trim();
    if (toPath === path) return;
    try {
      await api.renameOwnedKnowledgeFolder(selectedId, { fromPath: path, toPath });
      await loadDocs(selectedId);
      notify("已重命名文件夹");
    } catch (e) {
      notify(e?.message || "重命名失败");
    }
  }

  async function deleteFolderAt(path) {
    if (!selectedId || !path) return;
    const moveUp = await showConfirm(
      `删除文件夹「${path}」？\n\n确定：文档上移到父级\n取消：再问是否连文档一起删`,
    );
    if (!moveUp) {
      const wipe = await showConfirm(`是否连同「${path}」内文档一并删除？不可恢复。`);
      if (!wipe) return;
      try {
        await api.deleteOwnedKnowledgeFolder(selectedId, path, "delete_docs");
        await loadDocs(selectedId);
        notify("已删除文件夹及文档");
      } catch (e) {
        notify(e?.message || "删除失败");
      }
      return;
    }
    try {
      await api.deleteOwnedKnowledgeFolder(selectedId, path, "move_up");
      await loadDocs(selectedId);
      notify("已删除文件夹，文档已上移");
    } catch (e) {
      notify(e?.message || "删除失败");
    }
  }

  async function moveDocToFolder(doc) {
    if (!selectedId || !doc?.id) return;
    const folderList = (folders || []).map((f) => f.path).filter(Boolean);
    const hint = folderList.length
      ? `可选：\n(空=根目录)\n${folderList.slice(0, 30).join("\n")}`
      : "输入目标文件夹路径（空=根目录）";
    const target = await showPrompt(
      `移动「${doc.title || doc.fileName}」到文件夹\n${hint}`,
      doc.folderPath || "",
    );
    if (target === null) return;
    try {
      await api.moveOwnedKnowledgeDocument(doc.id, String(target).trim());
      await loadDocs(selectedId);
      notify("已移动文档");
    } catch (e) {
      notify(e?.message || "移动失败");
    }
  }

  async function handleDropDoc({ docId, folderPath, beforeDocId }) {
    if (!selectedId || !docId) return;
    try {
      if (beforeDocId) {
        await api.moveOwnedKnowledgeDocument(docId, undefined, { beforeDocId });
      } else {
        await api.moveOwnedKnowledgeDocument(docId, folderPath == null ? "" : folderPath);
      }
      await loadDocs(selectedId);
      setDragDocId("");
    } catch (e) {
      notify(e?.message || "拖拽移动失败");
    }
  }

  async function handleDropFolder({ fromPath, parentPath }) {
    if (!selectedId || !fromPath) return;
    const parent = parentPath == null ? "" : String(parentPath);
    if (parent === fromPath || parent.startsWith(`${fromPath}/`)) {
      notify("不能移入自身或子文件夹");
      setDragFolderPath("");
      return;
    }
    try {
      await api.moveOwnedKnowledgeFolder(selectedId, fromPath, parent);
      await loadDocs(selectedId);
      if (parent) {
        const leaf = fromPath.split("/").pop();
        const newPath = `${parent}/${leaf}`;
        setExpandedFolders((prev) => new Set([...prev, parent, newPath]));
      }
      setDragFolderPath("");
      notify(parent ? `已移入「${parent}」` : "已移到根目录");
    } catch (e) {
      notify(e?.message || "文件夹移动失败");
      setDragFolderPath("");
    }
  }

  return (
    <div
      className={`knowledge-owned-page${route.view === "list" ? " is-hub" : " is-detail"}`}
      data-testid="knowledge-owned-ui"
    >
      {route.view === "list" ? (
        <KnowledgeHubLayout
          bases={bases}
          busy={busy}
          docCounts={docCounts}
          filteredBases={filteredBases}
          listFilter={listFilter}
          loading={loading}
          onAssistantPrompt={() => {
            // 「问 AI」已删除（2026-12-03）：提问交给原生 Agent 会话，
            // 这里只把用户带进该库，不再维护第二套问答入口。
            const target = filteredBases[0] || bases[0];
            if (!target) {
              notify("请先新建知识库");
              return;
            }
            goOwnedDetail(target.id);
          }}
          onCreate={openCreateBase}
          onDelete={deleteBase}
          onFilterChange={setListFilter}
          onOpen={goOwnedDetail}
          onSettings={(base) => openBaseSettings(base)}
          onOpenSettings={() => setGlobalSettingsOpen(true)}
          onToggleHidden={setBaseHidden}
          showHidden={showHidden}
          onToggleShowHidden={() => setShowHidden((v) => !v)}
          onRevealDir={(base) => {
            const dir = base.resolvedStorageDir || base.storageDir;
            if (!dir) return;
            api.revealPathInFileManager(dir).catch((err) => {
              console.error("[kb] reveal dir failed", err);
            });
          }}
        />
      ) : (
        <div className="ko-shell ko-shell--full">
          <div className="ko-workspace">
            <input
              hidden
              multiple
              onChange={(e) => onPickFolderFiles(e.target.files)}
              ref={folderRef}
              type="file"
              webkitdirectory=""
            />

            {/*
              可用性自检条（2026-12-13 按用户要求下线）：原先在文档页顶部展示
              「向量模型 / 索引 / 还没验证过」三行 + 试检索按钮，属于自查用的调试信息，
              日常使用只会占地方。组件 knowledge-readiness.jsx 保留，需要时可再挂回来。
            */}

            {/*
              只保留「模型已失效」这一条告警。
              其余自检项按上面的决定不打扰用户；但绑定模型指向的供应商/模型
              被删掉时，检索会静默退化成关键词、结果变差而无从解释，属于必须
              让用户看见的问题（对应 Octop 的 MissingProviderNotice）。
            */}
            {selected && modelMissing ? (
              <div className="ko-sync-popup is-error" data-testid="ko-embedding-model-missing">
                <div className="ko-sync-popup__body">
                  <strong>向量模型已失效</strong>
                  <span>
                    库绑定的是「{modelMissing}」，当前可用模型里找不到它 ——
                    通常是对应供应商被删或模型下线。检索会退回关键词匹配，同义改写都会搜不到。
                  </span>
                </div>
                <button
                  className="ko-btn primary"
                  disabled={busy}
                  onClick={openBaseSettings}
                  type="button"
                >
                  重选模型
                </button>
              </div>
            ) : null}

            {selected && selected.documentCount > 0 && !selected.vectorized ? (
              <div className="ko-sync-popup is-idle" data-testid="ko-embedding-pending">
                <div className="ko-sync-popup__body">
                  <strong>{selected.embeddedChunks > 0 ? "向量索引未完成" : "尚未向量化"}</strong>
                  <span>
                    {selected.embeddedChunks > 0
                      ? `已完成 ${selected.embeddedChunks}/${selected.totalChunks || 0} 个分块，仍缺 ${selected.missingEmbeddingChunks || 0} 个。点「继续建立索引」补齐。`
                      : "库内文档还未按向量模型建索引。可在「库设置」选择模型，再点「按当前模型建立索引」。"}
                  </span>
                </div>
                <button
                  className="ko-btn primary"
                  disabled={busy || !(selected.embeddingModelRef || selected.embeddingModel)}
                  onClick={() => rebuildVectors(selected.id)}
                  title="按当前绑定的向量模型补齐/重建索引"
                  type="button"
                >
                  {selected.embeddedChunks > 0 ? "继续建立索引" : "建立索引"}
                </button>
              </div>
            ) : null}

            {showJobLedger && syncPopupDismissed ? (
              <button
                type="button"
                className={`ko-sync-chip${jobChipBusy ? " is-active" : " is-idle"}`}
                data-testid="ko-sync-chip"
                onClick={() => setSyncPopupDismissed(false)}
                title="打开处理进度"
              >
                <span className="ko-sync-chip__dot" aria-hidden="true" />
                <span className="ko-sync-chip__label">处理进度</span>
                <span className="ko-sync-chip__text">{jobChipLabel}</span>
              </button>
            ) : null}

            {showJobLedger && !syncPopupDismissed ? (
              <div
                className={`ko-sync-popup ko-sync-popup--modal${
                  jobStats.active > 0 || jobStats.pendingDocs > 0 ? " is-active" : " is-idle"
                }`}
                data-testid="ko-sync-banner"
                role="dialog"
                aria-modal="true"
                aria-labelledby="ko-sync-banner-title"
                style={{
                  position: "fixed",
                  top: "50%",
                  left: "50%",
                  right: "auto",
                  bottom: "auto",
                  transform: "translate(-50%, -50%)",
                  width: "min(900px, calc(100vw - 80px))",
                  maxWidth: "none",
                  maxHeight: "min(78vh, 640px)",
                  alignItems: "stretch",
                }}
              >
                <div className="ko-sync-popup__head">
                  <h3 id="ko-sync-banner-title">
                    {jobStats.active > 0 || jobStats.pendingDocs > 0 ? "处理进度" : "处理状态"}
                  </h3>
                  <button
                    aria-label="关闭"
                    className="ko-sync-popup__close"
                    onClick={() => setSyncPopupDismissed(true)}
                    type="button"
                  >
                    ×
                  </button>
                </div>
                <div className="ko-sync-popup__body">
                  <strong>作业台账</strong>
                  <span>
                    {jobStats.active > 0 || jobStats.pendingDocs > 0
                      ? `排队 ${jobStats.queued || 0} · 进行 ${jobStats.running || 0} · 待解析 ${jobStats.pendingDocs || 0}`
                      : `共 ${jobStats.error} 项失败`}
                    {jobStats.error
                      ? `${jobStats.active > 0 || jobStats.pendingDocs > 0 ? " · " : ""}失败 ${jobStats.error}`
                      : null}
                  </span>
                  {jobStats.error ? (
                    <div className="ko-sync-popup__actions">
                      <button
                        className="ko-btn"
                        disabled={reindexingAll}
                        onClick={async () => {
                          if (
                            !(await showConfirm(
                              "将对当前知识库全部文档重新触发索引，可能耗时较长，确定继续？",
                            ))
                          )
                            return;
                          setReindexingAll(true);
                          try {
                            const res = await api.reindexOwnedKnowledgeBase(selectedId, {
                              force: true,
                            });
                            notify(
                              res?.reindexQueued
                                ? `已重新解析整个知识库（${res.reindexQueued} 篇入队）`
                                : "已触发整库重新解析",
                            );
                            await loadDocs(selectedId);
                          } catch (e) {
                            notify(e?.message || "整库重新解析失败");
                          } finally {
                            setReindexingAll(false);
                          }
                        }}
                        type="button"
                        title="对当前知识库全部文档重新触发索引"
                      >
                        {reindexingAll ? "整库重试中…" : "重新解析整个 KB"}
                      </button>
                      <button
                        className="ko-btn"
                        title="清除本库失败台账；向量额度/模型失败的文档会降级为可关键词检索"
                        onClick={async () => {
                          if (!selectedId) {
                            notify("未选中知识库");
                            return;
                          }
                          try {
                            const res = await api.purgeOrphanOwnedJobs(selectedId);
                            const purged = Number(res?.purged ?? 0);
                            const healed = Number(res?.healed ?? 0);
                            const dismissed = Number(res?.dismissed ?? 0);
                            await loadDocs(selectedId);
                            if (purged > 0 || healed > 0) {
                              const parts = [];
                              if (dismissed > 0 || purged > 0) {
                                parts.push(`已清理 ${purged || dismissed} 条失败记录`);
                              }
                              if (healed > 0) {
                                parts.push(`${healed} 篇改为关键词可检索`);
                              }
                              notify(parts.join(" · ") || "已清理");
                            } else {
                              notify("没有可清理的失败任务");
                            }
                          } catch (e) {
                            notify(e?.message || "清理失效任务失败");
                          }
                        }}
                        type="button"
                      >
                        一键清理失效任务
                      </button>
                    </div>
                  ) : null}
                </div>

                <div className="ko-sync-ledger">
                  {jobLedger.running.length ? (
                    <section className="ko-sync-ledger__section">
                      <h4>进行中 · {jobLedger.running.length}</h4>
                      <ul className="ko-sync-ledger__list">
                        {jobLedger.running.map((job) => {
                          const pct = Number(job?.progress?.percent);
                          return (
                            <li className="ko-sync-job is-running" key={job.id}>
                              <span className={`ko-sync-job__type is-${jobTypeClass(job.type)}`}>
                                {jobTypeLabel(job.type)}
                              </span>
                              <div className="ko-sync-job__main">
                                <strong>{jobDocLabel(job, docsById)}</strong>
                                <span>{jobProgressText(job)}</span>
                                {Number.isFinite(pct) && pct > 0 ? (
                                  <div className="ko-sync-job__bar" aria-hidden="true">
                                    <i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
                                  </div>
                                ) : null}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ) : null}

                  {jobLedger.queued.length ? (
                    <section className="ko-sync-ledger__section">
                      <h4>
                        排队中 · {jobLedger.queued.length}
                        {(jobStats.queued || 0) > jobLedger.queued.length
                          ? `（显示前 ${jobLedger.queued.length} / 共 ${jobStats.queued}）`
                          : ""}
                      </h4>
                      <ul className="ko-sync-ledger__list">
                        {jobLedger.queued.slice(0, 40).map((job) => (
                          <li className="ko-sync-job is-queued" key={job.id}>
                            <span className={`ko-sync-job__type is-${jobTypeClass(job.type)}`}>
                              {jobTypeLabel(job.type)}
                            </span>
                            <div className="ko-sync-job__main">
                              <strong>{jobDocLabel(job, docsById)}</strong>
                              <span>等待执行</span>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null}

                  {jobLedger.pendingDocs.length ? (
                    <section className="ko-sync-ledger__section">
                      <h4>待解析文档 · {jobLedger.pendingDocs.length}</h4>
                      <ul className="ko-sync-ledger__list">
                        {jobLedger.pendingDocs.map((doc) => (
                          <li className="ko-sync-job is-pending" key={doc.id}>
                            <span className="ko-sync-job__type is-index">索引</span>
                            <div className="ko-sync-job__main">
                              <strong>{doc.title || doc.fileName || doc.id}</strong>
                              <span>
                                {String(doc.parseStatus) === "processing"
                                  ? "解析中（无活跃任务）"
                                  : "等待入队"}
                              </span>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null}

                  {!jobLedger.running.length &&
                  !jobLedger.queued.length &&
                  !jobLedger.pendingDocs.length &&
                  !(jobStats.error && jobStats.errors?.length) ? (
                    <p className="ko-sync-ledger__empty">暂无进行中的作业。</p>
                  ) : null}
                </div>

                {jobStats.error && jobStats.errors?.length ? (
                  <div className="ko-sync-popup__errors">
                    <h4 className="ko-sync-ledger__fail-title">失败 · {jobStats.errors.length}</h4>
                    {jobStats.errors.map((item) => {
                      const raw = String(item.error_message || "");
                      const headline = jobErrorHeadline(raw);
                      const tail = raw.includes("\n[traceback] ")
                        ? raw.split("\n[traceback] ").slice(1).join("\n[traceback] ")
                        : "";
                      const docId = String(item.docId || "").trim();
                      const rowRetrying = docId && retryingDocs.has(docId);
                      return (
                        <div className="ko-sync-error" key={item.id}>
                          <div className="ko-sync-error__head">
                            <strong>{jobTypeLabel(item.type)}</strong>
                            <span>{jobDocLabel(item, docsById)}</span>
                          </div>
                          <p>{headline}</p>
                          {tail ? (
                            <details>
                              <summary>查看 traceback</summary>
                              <pre className="ko-sync-error__trace">{tail}</pre>
                            </details>
                          ) : null}
                          <small>
                            重试 {item.attempts || 0}/{item.max_attempts || 0} ·{" "}
                            {item.finished_at || item.updated_at || ""}
                          </small>
                          {docId ? (
                            <button
                              className="ko-btn ghost ko-sync-error__retry"
                              disabled={rowRetrying}
                              onClick={() => void retryDoc(docId, jobDocLabel(item, docsById))}
                              type="button"
                              title="对该文档重新触发索引任务"
                            >
                              {rowRetrying ? "重试中…" : "重试"}
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
            {showJobLedger && !syncPopupDismissed ? (
              <div
                className="ko-sync-overlay"
                onClick={() => setSyncPopupDismissed(true)}
                aria-hidden="true"
              />
            ) : null}

            {!selected && !loading ? (
              <div className="ko-empty">
                未找到该知识库。
                <button
                  className="ko-btn"
                  onClick={goOwnedList}
                  style={{ marginLeft: 8 }}
                  type="button"
                >
                  返回列表
                </button>
              </div>
            ) : loading && !selected ? (
              <div className="ko-empty">加载中…</div>
            ) : (
              <div
                className={`ko-detail${catalogOpen ? " is-catalog-open" : ""}${railOpen ? " is-rail-open" : ""}${dropActive ? " is-drop-active" : ""}`}
                onDragLeave={(event) => {
                  // 子元素之间移动也会触发 dragleave，含 relatedTarget 时不算离开。
                  if (event.currentTarget.contains(event.relatedTarget)) return;
                  setDropActive(false);
                }}
                onDragOver={(event) => {
                  const types = Array.from(event.dataTransfer?.types || []);
                  if (!types.includes("Files")) return;
                  // 必须 preventDefault，否则浏览器把 drop 当「打开文件」处理，
                  // Electron 里会直接跳去加载那个文件。
                  event.preventDefault();
                  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
                  if (!dropActive) setDropActive(true);
                }}
                onDrop={(event) => {
                  const files = Array.from(event.dataTransfer?.files || []);
                  if (!files.length) return;
                  event.preventDefault();
                  setDropActive(false);
                  void onPickFolderFiles(files);
                }}
              >
                {/*
                页签栏（2026-12-03）：原先「文档 / 检索 / Wiki / 图谱」全藏在「⋯」菜单里，
                主界面只露出文件树，用户根本不知道还有这些视图。提到顶部做成显式页签。
              */}
                <nav className="ko-detail-tabs" role="tablist" aria-label="知识库视图">
                  <button
                    className="ko-detail-back-btn"
                    onClick={(event) => {
                      // 这两个按钮在 role="tablist" 的 nav 里，点击若继续冒泡会被
                      // 页签的焦点/选择逻辑吞掉，表现为「点了没反应或视图乱跳」。
                      event.stopPropagation();
                      goOwnedList();
                    }}
                    title="返回知识库列表"
                    type="button"
                    aria-label="返回知识库列表"
                  >
                    <svg
                      aria-hidden="true"
                      fill="none"
                      height="16"
                      viewBox="0 0 16 16"
                      width="16"
                    >
                      <path
                        d="M10 3.5 5.5 8l4.5 4.5"
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeWidth="1.4"
                      />
                    </svg>
                  </button>
                  {/*
                    文件树收起后的展开入口不再放在页签栏：改成贴着左缘的
                    「抽屉把手」（`ko-tree-handle`），和主侧栏的
                    `WorkspaceSidebarExpandHandle` 同一套交互 —— 鼠标移到接缝
                    才浮出胶囊，旁边带文字提示。放在页签栏里会和文字页签抢视线。
                  */}
                  {[
                    { id: "docs", label: "文档" },
                    { id: "wiki", label: "Wiki" },
                    ...(KB_GRAPH_UI_ENABLED ? [{ id: "graph", label: "图谱" }] : []),
                    // 检索放最后（2026-12-13）：Wiki 是日常入口，检索是辅助动作。
                    { id: "search", label: "检索" },
                  ].map((item) => (
                    <button
                      aria-selected={tab === item.id}
                      className={`ko-detail-tab${tab === item.id ? " is-active" : ""}`}
                      data-testid={`ko-tab-${item.id}`}
                      key={item.id}
                      onClick={() => setTab(item.id)}
                      role="tab"
                      type="button"
                    >
                      {item.label}
                    </button>
                  ))}
                </nav>
                <div className={`ko-detail-body${treeCollapsed ? " is-tree-collapsed" : ""}`}>
                  {/*
                    收起态展开把手：18×44 的窄胶囊，压在左缘接缝上，
                    hover 才显形并浮出「展开文件树」提示 —— 视觉/交互对齐
                    主侧栏的 `WorkspaceSidebarExpandHandle`。
                  */}
                  {treeCollapsed ? (
                    <button
                      aria-controls="ko-catalog"
                      aria-expanded={false}
                      aria-label="展开文件树"
                      className="ko-tree-handle"
                      onClick={() => setTreeCollapsed(false)}
                      type="button"
                    >
                      <svg
                        aria-hidden="true"
                        fill="none"
                        height="14"
                        viewBox="0 0 14 14"
                        width="14"
                      >
                        <path
                          d="M5.5 2.5 10 7l-4.5 4.5"
                          stroke="currentColor"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="1.4"
                        />
                      </svg>
                      <span className="ko-tree-handle__hint">展开文件树</span>
                    </button>
                  ) : null}
                  {catalogOpen || railOpen ? (
                    <button
                      aria-label="关闭侧栏"
                      className="ko-detail-backdrop"
                      onClick={() => {
                        setCatalogOpen(false);
                        setRailOpen(false);
                      }}
                      type="button"
                    />
                  ) : null}
                  <aside
                    className={`ko-catalog${detailMoreOpen ? " is-more-open" : ""}${treeCollapsed ? " is-collapsed" : ""}`}
                    data-testid="ko-tabs"
                  >
                    <div className="ko-catalog__head">
                      <span className="ko-catalog__head-icon" aria-hidden="true">
                        <IconFolder />
                      </span>
                      <span className="ko-catalog__head-title">文件</span>
                      <div className="ko-catalog__head-actions">
                        <button
                          className="ko-icon-btn"
                          disabled={busy}
                          onClick={() => createFolderAt("")}
                          title="新建文件夹"
                          type="button"
                        >
                          <svg
                            aria-hidden="true"
                            fill="none"
                            height="16"
                            viewBox="0 0 16 16"
                            width="16"
                          >
                            <path
                              d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3.1c.3 0 .58.12.79.33L8.5 4.5H12.5A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12z"
                              stroke="currentColor"
                              strokeWidth="1.2"
                            />
                            <path
                              d="M8 7.2v4M6 9.2h4"
                              stroke="currentColor"
                              strokeLinecap="round"
                              strokeWidth="1.2"
                            />
                          </svg>
                        </button>
                        {/*
                          「⋯」菜单拆开后的动作入口（2026-12-14 再收一次）：
                          手写笔记和「复制 Agent 绑定配置」按用户要求删掉 —— 前者
                          和文档编辑功能重复（编辑走表格的「编辑」，新建不再需要），
                          后者是给 Agent Profile 用的调试能力，日常用不上。
                          剩下只有同步和打开位置，都是「这套文件从哪来、在哪」。
                        */}
                        <button
                          className="ko-icon-btn"
                          disabled={busy}
                          onClick={() => {
                            // 有同步源就按清单再同步，没有就先挑一个本机文件夹。
                            if (selected?.syncSourceType || selected?.syncSourcePath) {
                              resyncRemembered();
                            } else {
                              void pickAndImportLocalFolder();
                            }
                          }}
                          title={
                            selected?.syncSourceType || selected?.syncSourcePath
                              ? "再同步"
                              : "选择本地文件夹"
                          }
                          type="button"
                          aria-label="同步本机文件夹"
                        >
                          <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 16 16" width="16">
                            <path
                              d="M13 8a5 5 0 1 1-1.6-3.7M13 3v2.6h-2.6"
                              stroke="currentColor"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth="1.2"
                            />
                          </svg>
                        </button>
                        <button
                          className="ko-icon-btn"
                          disabled={
                            busy ||
                            !(
                              selected?.syncSourcePath ||
                              selected?.resolvedStorageDir ||
                              selected?.storageDir
                            )
                          }
                          onClick={openKbLocation}
                          title="打开位置"
                          type="button"
                          aria-label="打开位置"
                        >
                          <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 16 16" width="16">
                            <path
                              d="M2.5 5.5A1.5 1.5 0 0 1 4 4h2.4c.3 0 .6.12.82.33l.78.78h3.5A1.5 1.5 0 0 1 13 6.5v6A1.5 1.5 0 0 1 11.5 14h-7A1.5 1.5 0 0 1 3 12.5z"
                              stroke="currentColor"
                              strokeWidth="1.2"
                            />
                          </svg>
                        </button>
                        {/*
                          收起文件树：和「新建文件夹」同一排，排在它后面。
                          收起后整列消失、这个按钮也跟着没了，所以页面左缘留了
                          一个抽屉把手专管「展开」（见 ko-tree-handle）。
                        */}
                        <button
                          aria-label="收起文件树"
                          className="ko-catalog__collapse"
                          onClick={() => setTreeCollapsed(true)}
                          title="收起文件树"
                          type="button"
                        >
                          <svg
                            aria-hidden="true"
                            fill="none"
                            height="16"
                            viewBox="0 0 16 16"
                            width="16"
                          >
                            <rect
                              height="11"
                              rx="1.6"
                              stroke="currentColor"
                              strokeWidth="1.2"
                              width="12"
                              x="2"
                              y="2.5"
                            />
                            <path d="M5.6 2.5v11" stroke="currentColor" strokeWidth="1.2" />
                            <path
                              d="M13.4 8H9M10.6 6 8.6 8l2 2"
                              stroke="currentColor"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth="1.2"
                            />
                          </svg>
                        </button>
                      </div>
                    </div>
                    {localTreeRoot ? (
                      <>
                        {syncDiff ? (
                          <div className="ko-tree-unindexed" role="status">
                            <span className="ko-tree-unindexed__text">
                              {[
                                syncDiff.create ? `${syncDiff.create} 份未入库` : "",
                                syncDiff.update ? `${syncDiff.update} 份有改动` : "",
                                syncDiff.prune ? `${syncDiff.prune} 份已删除` : "",
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                            <button
                              className="ko-tree-unindexed__action"
                              disabled={busy}
                              onClick={() =>
                                void openSyncPreview({
                                  mode: "resync",
                                  path: selected?.syncSourcePath || "",
                                })
                              }
                              title="查看差异清单后再决定是否同步"
                              type="button"
                            >
                              查看差异
                            </button>
                            <button
                              aria-label="忽略"
                              className="ko-tree-unindexed__dismiss"
                              onClick={() => setSyncDiff(null)}
                              title="忽略"
                              type="button"
                            >
                              ×
                            </button>
                          </div>
                        ) : null}
                        <KnowledgeV4FileTree
                          activePreviewPath={treeRevealPath}
                          onOpenFile={openDocFromTreePath}
                          workspacePath={localTreeRoot}
                        />
                      </>
                    ) : (
                      <div className="ko-catalog-tree" data-testid="ko-doc-list">
                        {docs.length || folders.length ? (
                          <CatalogTreeNodes
                            dragDocId={dragDocId}
                            dragFolderPath={dragFolderPath}
                            expanded={expandedFolders}
                            level={0}
                            node={docTree}
                            onCreateSubfolder={createFolderAt}
                            onDeleteFolder={deleteFolderAt}
                            onDropDoc={handleDropDoc}
                            onDropFolder={handleDropFolder}
                            onMoveDoc={moveDocToFolder}
                            onRenameFolder={renameFolderAt}
                            onSelectDoc={(id) => {
                              setSelectedDocId(id);
                              setTab("docs");
                            }}
                            onToggle={toggleFolder}
                            selectedDocId={selectedDocId}
                            setDragDocId={setDragDocId}
                            setDragFolderPath={setDragFolderPath}
                          />
                        ) : (
                          <div className="ko-catalog-bind" style={{ padding: 10 }}>
                            <div className="ko-catalog-bind__card">
                              <strong>暂无文档</strong>
                              <p>
                                本库还没有入库文件。可绑定本机文件夹导入，或用上方「新建文件夹 /
                                手写笔记」先搭目录。
                              </p>
                              <button
                                className="ko-btn primary"
                                disabled={busy}
                                onClick={() => void pickAndImportLocalFolder()}
                                type="button"
                              >
                                选择本地文件夹
                              </button>
                            </div>
                          </div>
                        )}
                        {docs.length || folders.length ? (
                          <div
                            className="ko-tree-root-drop"
                            onDragOver={(e) => {
                              e.preventDefault();
                              e.dataTransfer.dropEffect = "move";
                              e.currentTarget.classList.add("is-drop");
                            }}
                            onDragLeave={(e) => e.currentTarget.classList.remove("is-drop")}
                            onDrop={(e) => {
                              e.preventDefault();
                              e.currentTarget.classList.remove("is-drop");
                              const folderFrom =
                                e.dataTransfer.getData("text/ko-folder-path") || dragFolderPath;
                              if (folderFrom) {
                                handleDropFolder({ fromPath: folderFrom, parentPath: "" });
                                return;
                              }
                              const id = e.dataTransfer.getData("text/ko-doc-id") || dragDocId;
                              if (id) handleDropDoc({ docId: id, folderPath: "" });
                            }}
                          >
                            拖到此处移到根目录
                          </div>
                        ) : null}
                      </div>
                    )}
                  </aside>

                  <section className="ko-main">
                    {tab === "docs" ? (
                      <>
                        {selectedDocId ? (
                          <div className="ko-page-view" data-testid="ko-doc-reader">
                            <div className="ko-page-view__bar">
                              <div className="ko-page-view__titles">
                                <h2 title={docDisplayName(docContent || selectedDoc)}>
                                  {docDisplayName(docContent || selectedDoc)}
                                </h2>
                                {docContent?.truncated ? (
                                  <span className="ko-page-view__hint">已截断</span>
                                ) : null}
                              </div>
                              <div className="ko-page-view__actions">
                                {selectedDoc
                                  ? (() => {
                                      // 状态灯改用三态归并（解析 + 索引 + 向量），title 里给全明细：
                                      // 原来只看 parseStatus，用户无法判断「能搜但语义不可用」这种中间态。
                                      const state = docIndexState(selectedDoc);
                                      const label =
                                        state.kind === "ready"
                                          ? "已就绪"
                                          : state.kind === "partial"
                                            ? "关键词可搜（向量未就绪）"
                                            : state.kind === "busy"
                                              ? "处理中"
                                              : state.kind === "failed"
                                                ? "失败"
                                                : "待索引";
                                      return (
                                        <span
                                          className={`ko-status-lamp is-${state.kind === "partial" ? "attention" : state.kind}${
                                            state.kind === "ready" ? " is-breathe" : ""
                                          }${state.kind === "busy" ? " is-pulse" : ""}`}
                                          title={`${label} · ${state.detail}`}
                                          aria-label={`${label} · ${state.detail}`}
                                        />
                                      );
                                    })()
                                  : null}
                                <div
                                  className="ko-format-toggle"
                                  role="group"
                                  aria-label="文档显示格式"
                                  data-testid="ko-format-toggle"
                                >
                                  {activeIsTextDoc ? (
                                    <>
                                      <button
                                        className={`ko-format-toggle__btn${
                                          readerFormat === "preview" && !bodyEditing
                                            ? " is-active"
                                            : ""
                                        }`}
                                        data-testid="ko-format-preview"
                                        disabled={docContentLoading && !hasMdContent}
                                        onClick={() => {
                                          setBodyEditing(false);
                                          setReaderFormat("preview");
                                        }}
                                        title="渲染预览"
                                        type="button"
                                      >
                                        预览
                                      </button>
                                      <button
                                        className={`ko-format-toggle__btn${
                                          readerFormat === "original" || bodyEditing
                                            ? " is-active"
                                            : ""
                                        }`}
                                        data-testid="ko-format-original"
                                        disabled={docContentLoading && !hasMdContent}
                                        onClick={() => setReaderFormat("original")}
                                        title="查看原文件源码"
                                        type="button"
                                      >
                                        原文件
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        className={`ko-format-toggle__btn${
                                          readerFormat === "original" ? " is-active" : ""
                                        }`}
                                        data-testid="ko-format-original"
                                        disabled={docContentLoading}
                                        onClick={() => setReaderFormat("original")}
                                        title="查看原文件预览"
                                        type="button"
                                      >
                                        原文件
                                      </button>
                                      <button
                                        className={`ko-format-toggle__btn${
                                          readerFormat === "md" ? " is-active" : ""
                                        }`}
                                        data-testid="ko-format-md"
                                        disabled={docContentLoading && !hasMdContent}
                                        onClick={() => setReaderFormat("md")}
                                        title="查看转换后的 Markdown"
                                        type="button"
                                      >
                                        MD
                                      </button>
                                    </>
                                  )}
                                </div>
                                {/*
                                  文档内查找（2026-12-14）：长文档里找关键词。
                                  Ctrl+F 同效（只在本页签接管，见上面的 keydown effect）。
                                */}
                                {findUsable ? (
                                  <button
                                    aria-label="在文档内查找"
                                    className={`ko-icon-btn${findOpen ? " is-active" : ""}`}
                                    onClick={() => {
                                      setFindOpen((prev) => {
                                        if (prev) setFindQuery("");
                                        return !prev;
                                      });
                                    }}
                                    title="在文档内查找（Ctrl+F）"
                                    type="button"
                                  >
                                    <svg
                                      aria-hidden="true"
                                      fill="none"
                                      height="16"
                                      viewBox="0 0 16 16"
                                      width="16"
                                    >
                                      <circle
                                        cx="7"
                                        cy="7"
                                        r="4.2"
                                        stroke="currentColor"
                                        strokeWidth="1.3"
                                      />
                                      <path
                                        d="M10.2 10.2 13.5 13.5"
                                        stroke="currentColor"
                                        strokeLinecap="round"
                                        strokeWidth="1.3"
                                      />
                                    </svg>
                                  </button>
                                ) : null}
                                <button
                                  className="ko-icon-btn"
                                  onClick={() => setChunksPanelOpen(true)}
                                  title={`查看分块${selectedDoc?.chunkCount != null ? `（${selectedDoc.chunkCount}）` : ""}`}
                                  type="button"
                                >
                                  <IconChunks />
                                </button>
                                {canEditBody ? (
                                  bodyEditing ? (
                                    <>
                                      <button
                                        className="ko-icon-btn"
                                        disabled={savingDoc}
                                        onClick={() => {
                                          setBodyEditing(false);
                                          setEditDirty(false);
                                          setEditDraft(docContent?.content || "");
                                        }}
                                        title="取消"
                                        type="button"
                                      >
                                        取消
                                      </button>
                                      <button
                                        className="ko-icon-btn is-primary"
                                        disabled={savingDoc || !editDirty}
                                        onClick={saveDocContent}
                                        title={savingDoc ? "保存中…" : "保存"}
                                        type="button"
                                      >
                                        {savingDoc ? "…" : "保存"}
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      className="ko-icon-btn"
                                      onClick={() => {
                                        setEditDraft(docContent?.content || "");
                                        setEditDirty(false);
                                        setBodyEditing(true);
                                        setReaderFormat("original");
                                      }}
                                      title="编辑原文件"
                                      type="button"
                                    >
                                      <IconPencil />
                                    </button>
                                  )
                                ) : null}
                                <button
                                  className="ko-icon-btn is-danger"
                                  onClick={() => removeDoc(selectedDocId)}
                                  title="删除"
                                  type="button"
                                >
                                  <IconTrash />
                                </button>
                              </div>
                            </div>

                            {findOpen && findUsable ? (
                              <div className="ko-find-bar" role="search">
                                <input
                                  autoFocus
                                  onChange={(event) => setFindQuery(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter") {
                                      event.preventDefault();
                                      jumpFind(event.shiftKey ? -1 : 1);
                                    }
                                    if (event.key === "Escape") {
                                      setFindQuery("");
                                      setFindOpen(false);
                                    }
                                  }}
                                  placeholder="在本文中查找…"
                                  type="text"
                                  value={findQuery}
                                />
                                <span className="ko-find-bar__count">
                                  {findQuery
                                    ? findRanges.length
                                      ? `${findIndex + 1} / ${findRanges.length}`
                                      : "无结果"
                                    : ""}
                                </span>
                                <button
                                  aria-label="上一处"
                                  className="ko-icon-btn"
                                  disabled={!findRanges.length}
                                  onClick={() => jumpFind(-1)}
                                  title="上一处（Shift+Enter）"
                                  type="button"
                                >
                                  ↑
                                </button>
                                <button
                                  aria-label="下一处"
                                  className="ko-icon-btn"
                                  disabled={!findRanges.length}
                                  onClick={() => jumpFind(1)}
                                  title="下一处（Enter）"
                                  type="button"
                                >
                                  ↓
                                </button>
                                <button
                                  aria-label="关闭查找"
                                  className="ko-icon-btn"
                                  onClick={() => {
                                    setFindQuery("");
                                    setFindOpen(false);
                                  }}
                                  title="关闭（Esc）"
                                  type="button"
                                >
                                  ×
                                </button>
                              </div>
                            ) : null}
                            <>
                              {docContentLoading && !showBinaryOriginalPane ? (
                                <div className="ko-empty">加载正文…</div>
                              ) : showBinaryOriginalPane && selectedDocId ? (
                                <KnowledgeOriginalFilePreview
                                  docId={selectedDocId}
                                  fileName={activeFileName}
                                  title={
                                    (docContent || selectedDoc)?.title ||
                                    (docContent || selectedDoc)?.fileName ||
                                    ""
                                  }
                                />
                              ) : showTextSourcePane && hasMdContent ? (
                                <article
                                  className="ko-page-body ko-page-body--v4"
                                  data-testid="ko-md-source"
                                  ref={readerBodyRef}
                                >
                                  {canEditBody && bodyEditing ? (
                                    <textarea
                                      className="ko-md-edit"
                                      data-testid="ko-md-edit"
                                      disabled={savingDoc}
                                      onChange={(e) => {
                                        setEditDraft(e.target.value);
                                        setEditDirty(true);
                                      }}
                                      spellCheck={false}
                                      value={editDraft}
                                    />
                                  ) : (
                                    <pre className="ko-md-source" data-testid="ko-md-source-pre">
                                      {docContent?.content || ""}
                                    </pre>
                                  )}
                                </article>
                              ) : (showTextPreviewPane || showParsedMdPane) && hasMdContent ? (
                                <article
                                  className="ko-page-body ko-page-body--v4"
                                  data-testid="ko-md-reader"
                                  ref={readerBodyRef}
                                >
                                  {docHeadings.length ? (
                                    <div
                                      className="ko-toc-float-sticky"
                                      aria-hidden={!tocFloatOpen}
                                    >
                                      <div
                                        className={`ko-toc-float${tocFloatOpen ? " is-open" : ""}`}
                                      >
                                        <button
                                          aria-expanded={tocFloatOpen}
                                          className="ko-toc-float__toggle"
                                          onClick={() => setTocFloatOpen((v) => !v)}
                                          title={tocFloatOpen ? "收起大纲" : "展开大纲"}
                                          type="button"
                                        >
                                          大纲
                                          <span aria-hidden="true">
                                            {tocFloatOpen ? " ›" : " ‹"}
                                          </span>
                                        </button>
                                        {tocFloatOpen ? (
                                          <div
                                            className="ko-toc-float__panel"
                                            role="navigation"
                                            aria-label="文档大纲"
                                          >
                                            <DocumentToc
                                              activeText={activeHeading}
                                              headings={docHeadings}
                                              onJump={(text) => {
                                                setActiveHeading(text);
                                                scrollToHeading(readerBodyRef.current, text);
                                              }}
                                            />
                                          </div>
                                        ) : null}
                                      </div>
                                    </div>
                                  ) : null}
                                  <KnowledgeV4Markdown content={docContent?.content || ""} />
                                </article>
                              ) : (
                                <div className="ko-empty">
                                  {selectedDoc?.parseStatus === "processing" ||
                                  selectedDoc?.parseStatus === "pending"
                                    ? activeIsBinaryOriginal
                                      ? readerFormat === "md"
                                        ? "文档仍在解析，完成后可查看 Markdown 正文。"
                                        : "文档仍在解析；原文件可先预览，解析完成后可切到 MD。"
                                      : "文档仍在加载…"
                                    : activeIsBinaryOriginal
                                      ? readerFormat === "md"
                                        ? "暂无 Markdown 正文。Office/PDF 需解析完成。"
                                        : "暂无原文件预览，可切换到 MD 查看解析正文。"
                                      : "暂无正文。"}
                                </div>
                              )}
                            </>
                          </div>
                        ) : treeMissPath ? (
                          <div className="ko-empty" data-testid="ko-tree-miss">
                            <p>该文件尚未入库索引</p>
                            <p className="ko-meta" style={{ wordBreak: "break-all" }}>
                              {treeMissPath}
                            </p>
                            <p className="ko-meta">
                              左侧树是磁盘文件；未同步、改名或过大被跳过的文件点不开。请点上方「再同步」后重试。
                            </p>
                          </div>
                        ) : (
                          <KnowledgeHome
                            base={selected}
                            globalSettings={kbGlobalSettings}
                            docs={docs}
                            recentDocs={recentDocs}
                            onDeleteDoc={(id) => void removeDoc(id)}
                            onOpenDoc={(id) => openDocFromCitation(id)}
                            onDownloadDoc={downloadDoc}
                            onEditDoc={openEditDoc}
                            onPreviewDoc={(id) => openDocFromCitation(id)}
                            onSearch={() => setTab("search")}
                            onSyncFolder={() => {
                              if (selected?.syncSourceType || selected?.syncSourcePath) {
                                resyncRemembered();
                              } else {
                                void pickAndImportLocalFolder();
                              }
                            }}
                            onWrite={() => setManualOpen(true)}
                            onRetryDoc={(docId) => void retryDoc(docId)}
                            retryingDocs={retryingDocs}
                            onOpenSettings={openBaseSettings}
                          />
                        )}

                        {manualOpen ? (
                          <ManualNoteModal
                            busy={busy}
                            body={manualBody}
                            heading={editingDocId ? "编辑文档" : "手写 Markdown"}
                            titleReadOnly={Boolean(editingDocId)}
                            onBodyChange={setManualBody}
                            onClose={() => {
                              setManualOpen(false);
                              setEditingDocId("");
                            }}
                            onSubmit={submitManual}
                            title={manualTitle}
                            onTitleChange={setManualTitle}
                          />
                        ) : null}
                      </>
                    ) : tab === "search" ? (
                      <SearchPanel
                        busy={busy}
                        docTitles={docs.map((doc) => doc.title || doc.fileName).filter(Boolean)}
                        hits={hits}
                        kbId={selectedId}
                        kbTags={kbTags}
                        onOpenDoc={(docId) => openDocFromCitation(docId)}
                        onOpenWikiPage={(slug) => {
                          if (!slug) return;
                          setTab("wiki");
                          void openWikiPage(selectedId, slug);
                        }}
                        onQuery={setQuery}
                        onSearch={runSearch}
                        onSearchMode={setSearchMode}
                        onSearchWith={(text) => void runSearch(text)}
                        onTagFilter={setTagFilter}
                        query={query}
                        searchMode={searchMode}
                        tagFilter={tagFilter}
                        rerankStatus={rerankStatus}
                      />
                    ) : tab === "wiki" ? (
                      <div className="ko-wiki" data-testid="ko-wiki">
                        {wikiPages.length || wikiPage ? (
                          <div className="ko-toolbar">
                            <button
                              className="ko-btn primary"
                              disabled={busy}
                              onClick={() => void buildWiki()}
                              type="button"
                            >
                              {wikiBuilding || "生成 / 重建 Wiki"}
                            </button>
                            {wikiPage ? (
                              <button
                                className="ko-btn"
                                onClick={() => setWikiPreview((value) => !value)}
                                type="button"
                              >
                                {wikiPreview ? "编辑" : "预览"}
                              </button>
                            ) : null}
                            {wikiPage ? (
                              <button
                                className="ko-btn"
                                disabled={busy}
                                onClick={async () => {
                                  setBusy(true);
                                  try {
                                    const page = await api.updateOwnedWikiPage(
                                      selectedId,
                                      wikiSlug,
                                      {
                                        bodyMd: wikiDraft,
                                      },
                                    );
                                    setWikiPage(page);
                                    notify("Wiki 页已保存");
                                    loadWiki(selectedId);
                                  } catch (e) {
                                    notify(e?.message || "保存失败");
                                  } finally {
                                    setBusy(false);
                                  }
                                }}
                                type="button"
                              >
                                保存当前页
                              </button>
                            ) : null}
                            {wikiPage ? (
                              <button
                                className="ko-btn"
                                onClick={() => void toggleWikiHistory()}
                                type="button"
                              >
                                历史{wikiRevisions.length ? ` ${wikiRevisions.length}` : ""}
                              </button>
                            ) : null}
                            {wikiPage && String(wikiPage.pageType) === "concept" ? (
                              <button
                                className="ko-btn"
                                onClick={() => setWikiMergeOpen((value) => !value)}
                                type="button"
                              >
                                合并到…
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                        {wikiMergeOpen &&
                        wikiPage &&
                        String(wikiPage.pageType) === "concept" ? (
                          <div className="ko-wiki-merge">
                            <span className="ko-meta">把当前概念页合并进：</span>
                            <select
                              onChange={(e) => setWikiMergeTarget(e.target.value)}
                              value={wikiMergeTarget}
                            >
                              <option value="">选择目标概念页</option>
                              {(wikiPages || [])
                                .filter(
                                  (p) =>
                                    String(p.pageType) === "concept" &&
                                    p.slug !== wikiSlug,
                                )
                                .map((p) => (
                                  <option key={p.slug} value={p.slug}>
                                    {p.title || p.slug}
                                  </option>
                                ))}
                            </select>
                            <button
                              className="ko-btn primary"
                              disabled={!wikiMergeTarget || busy}
                              onClick={() => void mergeWikiConcepts()}
                              type="button"
                            >
                              合并
                            </button>
                            <span className="ko-meta">
                              合并后当前页会被软删除，来源与正文并入目标页。
                            </span>
                          </div>
                        ) : null}
                        {/* 空态合并：两个面板都空时摆两个空框只会显得没做完，
                      直接给一张居中说明卡，把「下一步做什么」说清楚。 */}
                        {!wikiPages.length && !wikiPage ? (
                          wikiError ? (
                            /*
                              加载失败 ≠ 还没有 Wiki（2026-12-14）。
                              以前这两件事长得一模一样，用户会以为数据丢了、只能重新生成。
                            */
                            <div className="ko-wiki-empty is-error" data-testid="ko-wiki-error">
                              <span className="ko-wiki-empty__icon" aria-hidden="true">
                                !
                              </span>
                              <h3>Wiki 列表加载失败</h3>
                              <p>{wikiError}</p>
                              <p className="ko-meta">
                                页面已经保存过，这是读取没拿到，不用重新生成。
                              </p>
                              <button
                                className="ko-btn primary"
                                disabled={wikiLoading}
                                onClick={() => void loadWiki(selectedId)}
                                type="button"
                              >
                                {wikiLoading ? "重试中…" : "重试"}
                              </button>
                            </div>
                          ) : (
                            <div className="ko-wiki-empty">
                              <span className="ko-wiki-empty__icon" aria-hidden="true">
                                ◫
                              </span>
                              <h3>{wikiLoading ? "正在加载 Wiki…" : "还没有 Wiki"}</h3>
                              <p>从文档摘要自动生成一套相互链接的页面，用于梳理与复用知识。</p>
                              <button
                                className="ko-btn primary"
                                disabled={busy || wikiLoading}
                                onClick={() => void buildWiki()}
                                type="button"
                              >
                                {wikiBuilding || "生成 Wiki"}
                              </button>
                            </div>
                          )
                        ) : (
                          <div className="ko-wiki-layout">
                            <div className="ko-wiki-list">
                              {wikiPages.length ? (
                                wikiPages.map((p) => (
                                  <button
                                    className={`ko-base-item${p.slug === wikiSlug ? " active" : ""}`}
                                    key={p.id}
                                    onClick={() => openWikiPage(selectedId, p.slug)}
                                    type="button"
                                  >
                                    <strong>{p.title}</strong>
                                    <span title={p.slug}>
                                      {p.pageType} · {p.sourceRefs?.length || 0} 个来源
                                    </span>
                                  </button>
                                ))
                              ) : (
                                <div className="ko-empty">
                                  尚未生成 Wiki，点上方按钮从文档摘要构建
                                </div>
                              )}
                            </div>
                            <div className="ko-wiki-editor">
                              {wikiPage ? (
                                <>
                                  <h2>{wikiPage.title}</h2>
                                  <div className="ko-meta">
                                    {wikiPage.slug}
                                    {wikiPage.outLinks?.length
                                      ? ` · 出链 ${wikiPage.outLinks.length}`
                                      : ""}
                                    {wikiPage.inLinks?.length
                                      ? ` · 入链 ${wikiPage.inLinks.length}`
                                      : ""}
                                    {wikiPage.lastEditSource ? (
                                      <span className="ko-wiki-source">
                                        {wikiPage.lastEditSource === "manual"
                                          ? "手动编辑"
                                          : "自动生成"}
                                      </span>
                                    ) : null}
                                  </div>
                                  {wikiPage.sourceRefs?.length ? (
                                    <div className="ko-wiki-sources">
                                      <span className="ko-meta">
                                        来源 {wikiPage.sourceRefs.length} 篇
                                      </span>
                                      {wikiPage.sourceRefs.slice(0, 8).map((ref) => {
                                        const [docId, ...rest] = String(ref).split("|");
                                        const label = rest.join("|") || docId;
                                        return (
                                          <button
                                            className="ko-tag"
                                            key={ref}
                                            onClick={() => openDocFromCitation(docId)}
                                            title="打开来源文档"
                                            type="button"
                                          >
                                            {label}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  ) : null}
                                  {wikiHistoryOpen ? (
                                    <div className="ko-wiki-history" data-testid="ko-wiki-history">
                                      <div className="ko-wiki-history__head">
                                        <strong>版本历史</strong>
                                        <span className="ko-meta">
                                          {wikiRevisions.length
                                            ? `共 ${wikiRevisions.length} 个历史版本`
                                            : "暂无历史版本"}
                                        </span>
                                        <button
                                          className="ko-link"
                                          onClick={() => void toggleWikiHistory()}
                                          type="button"
                                        >
                                          收起
                                        </button>
                                      </div>
                                      {wikiDiff ? (
                                        <div className="ko-wiki-diff">
                                          <div className="ko-wiki-diff__head">
                                            <strong>v{wikiDiff.version} → 当前</strong>
                                            <span className="ko-meta">
                                              红色是旧版有、当前没有的行；绿色是当前新增的行
                                            </span>
                                            <button
                                              className="ko-link"
                                              onClick={() => setWikiDiff(null)}
                                              type="button"
                                            >
                                              关闭
                                            </button>
                                          </div>
                                          <pre>
                                            {wikiDiff.lines.map((line, index) => (
                                              <div
                                                className={`ko-wiki-diff__line is-${line.type}`}
                                                key={`${line.type}-${index}`}
                                              >
                                                {line.type === "add"
                                                  ? "+ "
                                                  : line.type === "del"
                                                    ? "- "
                                                    : "  "}
                                                {line.text || " "}
                                              </div>
                                            ))}
                                          </pre>
                                        </div>
                                      ) : null}
                                      {wikiRevisionView ? (
                                        <div className="ko-wiki-history__preview">
                                          <div className="ko-meta">
                                            v{wikiRevisionView.version} ·{" "}
                                            {String(wikiRevisionView.createdAt || "")
                                              .slice(0, 16)
                                              .replace("T", " ")}
                                            {wikiRevisionView.editSource
                                              ? ` · ${wikiRevisionView.editSource}`
                                              : ""}
                                          </div>
                                          <pre>{wikiRevisionView.bodyMd}</pre>
                                          <div className="ko-toolbar">
                                            <button
                                              className="ko-btn primary"
                                              onClick={() =>
                                                void revertWikiTo(wikiRevisionView.version)
                                              }
                                              type="button"
                                            >
                                              回滚到此版本
                                            </button>
                                            <button
                                              className="ko-btn"
                                              onClick={() => setWikiRevisionView(null)}
                                              type="button"
                                            >
                                              返回列表
                                            </button>
                                          </div>
                                        </div>
                                      ) : (
                                        <ul className="ko-wiki-history__list">
                                          {(wikiRevisions || []).map((rev) => (
                                            <li key={rev.id || rev.version}>
                                              <button
                                                className="ko-link"
                                                onClick={() => void openWikiRevision(rev.version)}
                                                type="button"
                                              >
                                                v{rev.version}
                                              </button>
                                              <span className="ko-meta">
                                                {String(rev.createdAt || "")
                                                  .slice(0, 16)
                                                  .replace("T", " ")}
                                                {" · "}
                                                {rev.editSource || "pipeline"}
                                                {" · "}
                                                {rev.sizeBytes || 0} 字符
                                              </span>
                                              <button
                                                className="ko-link"
                                                onClick={() => void openWikiDiff(rev.version)}
                                                type="button"
                                              >
                                                对比当前
                                              </button>
                                            </li>
                                          ))}
                                          {!wikiRevisions.length ? (
                                            <li className="ko-meta">
                                              这个页面还没有历史版本；第一次修改后才会出现。
                                            </li>
                                          ) : null}
                                        </ul>
                                      )}
                                    </div>
                                  ) : null}
                                  {wikiPreview ? (
                                    <WikiBodyPreview
                                      bodyMd={wikiDraft}
                                      onOpen={(slug) => openWikiPage(selectedId, slug)}
                                    />
                                  ) : (
                                    <textarea
                                      onChange={(e) => setWikiDraft(e.target.value)}
                                      rows={18}
                                      style={{
                                        width: "100%",
                                        border: "1px solid var(--ko-line)",
                                        borderRadius: 12,
                                        padding: 12,
                                        fontFamily: "ui-monospace, Consolas, monospace",
                                        fontSize: 13,
                                      }}
                                      value={wikiDraft}
                                    />
                                  )}
                                </>
                              ) : (
                                <div className="ko-empty">选择左侧页面查看 / 编辑</div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : KB_GRAPH_UI_ENABLED && tab === "graph" ? (
                      <div
                        className={`ko-graph${graphKind === "entity" && entityDetail ? " has-detail" : ""}${graphFullscreen ? " is-fullscreen" : ""}`}
                        data-testid="ko-wiki-graph"
                      >
                        <div className="ko-toolbar">
                          {/*
                            2026-12-13 对标 Octop：工具栏只留「视图分段 + 搜索 + 更新图谱」。
                            原来的独立「刷新」按钮删掉——更新图谱/搜索后画布本来就会重载，
                            多一个刷新只是让工具栏更挤。
                          */}
                          {graphKind === "entity" ? (
                            <label className="ko-graph-search">
                              <input
                                onChange={(e) => setGraphQuery(e.target.value)}
                                placeholder="按实体名筛选（如：变压器）"
                                type="search"
                                value={graphQuery}
                              />
                              {graphQuery ? (
                                <button
                                  aria-label="清空筛选"
                                  className="ko-graph-search__clear"
                                  onClick={() => setGraphQuery("")}
                                  type="button"
                                >
                                  ×
                                </button>
                              ) : null}
                            </label>
                          ) : null}
                          {graphKind === "entity" ? (
                            <button
                              className="ko-btn primary"
                              disabled={busy}
                              onClick={async () => {
                                setBusy(true);
                                try {
                                  // 抽的是 GraphRAG 实体图（带类型/证据），不是旧的
                                  // G2 三元组——那是另一套表，画布不吃它。
                                  await api.extractOwnedEntityGraph(selectedId);
                                  notify("已排队重建实体图（后台进行，可以离开这个页面）");
                                  // 轮询到 pending 归零为止：最长 30 分钟，每 6s 一次。
                                  let polls = 0;
                                  const tick = async () => {
                                    polls += 1;
                                    await loadGraph(selectedId, "entity");
                                    if (polls < 300 && graphPollRef.current) {
                                      graphPollRef.current = window.setTimeout(tick, 6000);
                                    }
                                  };
                                  if (graphPollRef.current) window.clearTimeout(graphPollRef.current);
                                  graphPollRef.current = window.setTimeout(tick, 3000);
                                } catch (e) {
                                  notify(e?.message || "实体抽取失败");
                                } finally {
                                  setBusy(false);
                                }
                              }}
                              type="button"
                            >
                              {busy
                                ? "排队中…"
                                : graphStats?.documentsPending
                                  ? "建图中…"
                                  : "更新图谱"}
                            </button>
                          ) : null}
                          {graphKind === "entity" && graphStats ? (
                            <span className="ko-graph-chips">
                              <span className="ko-graph-chip">
                                {graphStats.entities ?? 0} 个实体
                              </span>
                              <span className="ko-graph-chip">
                                {graphStats.relations ?? 0} 条关系
                              </span>
                              <span className="ko-graph-chip">
                                已处理文档 {graphStats.documentsReady ?? 0}/
                                {graphStats.documents ?? 0}
                              </span>
                              <span className="ko-graph-chip">
                                已抽取片段{" "}
                                {graphStats.cachedChunks ?? graphStats.chunks ?? 0}
                              </span>
                              {graphStats.documentsPending ? (
                                <span className="ko-graph-chip is-pending">
                                  建图中 {graphStats.documentsPending} 篇
                                </span>
                              ) : null}
                            </span>
                          ) : (
                            <span className="ko-meta">
                              {graphData.nodes?.length || 0} 节点 ·{" "}
                              {graphData.edges?.length || 0} 边
                            </span>
                          )}
                          {/*
                            全屏查看：画布只有一屏高，实体多的时候挤成一团。
                            只扩容器不换画布，布局由 ResizeObserver 自己重排。
                          */}
                          {graphData.nodes?.length ? (
                            <button
                              aria-label={graphFullscreen ? "退出全屏" : "全屏查看图谱"}
                              className="ko-icon-btn ko-graph-fullscreen-btn"
                              onClick={() => setGraphFullscreen((prev) => !prev)}
                              title={graphFullscreen ? "退出全屏（Esc）" : "全屏查看图谱"}
                              type="button"
                            >
                              {graphFullscreen ? (
                                <svg
                                  aria-hidden="true"
                                  fill="none"
                                  height="16"
                                  viewBox="0 0 16 16"
                                  width="16"
                                >
                                  <path
                                    d="M6 2.5h7.5V10M10 6 2.5 13.5"
                                    stroke="currentColor"
                                    strokeLinecap="round"
                                    strokeWidth="1.3"
                                  />
                                  <path
                                    d="M2.5 9.5V2.5h7"
                                    stroke="currentColor"
                                    strokeLinecap="round"
                                    strokeWidth="1.3"
                                    opacity="0.45"
                                  />
                                </svg>
                              ) : (
                                <svg
                                  aria-hidden="true"
                                  fill="none"
                                  height="16"
                                  viewBox="0 0 16 16"
                                  width="16"
                                >
                                  <path
                                    d="M6 2.5H2.5V6M10 2.5h3.5V6M6 13.5H2.5V10M10 13.5h3.5V10"
                                    stroke="currentColor"
                                    strokeLinecap="round"
                                    strokeWidth="1.3"
                                  />
                                </svg>
                              )}
                            </button>
                          ) : null}
                        </div>
                        {graphData.nodes?.length && LazyKnowledgeForceGraph ? (
                          <div className="ko-graph-canvas">
                            {graphKind === "entity" ? (
                              <KnowledgeGraphCanvas
                                emptyHint="暂无实体图"
                                height={460}
                                onNodeClick={async (n) => {
                                  const key = n?.id;
                                  if (!key) return;
                                  try {
                                    const detail = await api.getOwnedEntityGraphEntity(
                                      selectedId,
                                      key,
                                    );
                                    setEntityDetail(detail);
                                  } catch (e) {
                                    notify(e?.message || "实体详情加载失败");
                                  }
                                }}
                                rawEdges={graphData.edges}
                                rawNodes={graphData.nodes}
                                width={880}
                              />
                            ) : (
                              <React.Suspense
                                fallback={
                                  <div
                                    style={{
                                      padding: 24,
                                      textAlign: "center",
                                      color: "var(--text-tertiary)",
                                    }}
                                  >
                                    图谱加载中…
                                  </div>
                                }
                              >
                                <LazyKnowledgeForceGraph
                                  height={420}
                                  mode="compact"
                                  onNodeClick={(n) => {
                                    if (graphKind === "wiki") {
                                      const slug = n?.path || n?.id;
                                      if (slug) {
                                        setTab("wiki");
                                        openWikiPage(selectedId, slug);
                                      }
                                    } else if (graphKind === "documents") {
                                      const id = n?.id;
                                      if (id) {
                                        setTab("docs");
                                        setSelectedDocId(id);
                                      }
                                    }
                                  }}
                                  prepared={null}
                                  rawEdges={graphData.edges}
                                  rawNodes={graphData.nodes}
                                  showDetailPanel={false}
                                  showToolbar={false}
                                  vaultId={selectedId}
                                  width={720}
                                  totalEntities={graphStats?.entities ?? null}
                                />
                              </React.Suspense>
                            )}
                          </div>
                        ) : (
                          <div
                            className={`ko-empty${graphError ? " ko-graph-error" : ""}`}
                            data-testid={graphError ? "ko-graph-error" : undefined}
                          >
                            {graphError ? (
                              <>
                                <p>
                                  <strong>图谱加载失败：</strong>
                                  {graphError}
                                </p>
                                <p className="ko-meta">
                                  图谱数据已经存在库里，这次只是没读出来，不用重新抽取。
                                </p>
                                <button
                                  className="ko-btn"
                                  disabled={graphLoading}
                                  onClick={() => void loadGraph(selectedId)}
                                  type="button"
                                >
                                  {graphLoading ? "重试中…" : "重试"}
                                </button>
                              </>
                            ) : graphLoading ? (
                              "正在加载图谱…"
                            ) : graphKind === "entity" ? (
                              graphQuery.trim()
                                ? `没有实体名包含「${graphQuery.trim()}」。换个词，或清空筛选看全图。`
                                : graphBackfill
                                  ? "正在后台补建实体图（已自动排队），完成后点「刷新」即可看到。"
                                  : "暂无实体图。先完成文档索引，再点「抽取实体」从分块中抽实体与关系。"
                            ) : graphKind === "documents" ? (
                              "暂无文档链接。在 Markdown 中使用 [[笔记名]]，索引完成后会出现。"
                            ) : (
                              "暂无链接图。先到 Wiki 页生成，再回来查看 G1 图谱。"
                            )}
                          </div>
                        )}
                        {graphKind === "entity" && entityDetail ? (
                          <aside aria-label="实体详情" className="ko-graph-detail">
                            <div className="ko-gd-head">
                              <h3>{entityDetail.name}</h3>
                              <button
                                aria-label="关闭"
                                className="ko-gd-close"
                                onClick={() => setEntityDetail(null)}
                                type="button"
                              >
                                ×
                              </button>
                            </div>
                            <div className="ko-gd-meta">
                              <span className={`ko-gd-type is-${entityDetail.type || "other"}`}>
                                <i aria-hidden="true" />
                                {entityDetail.type || "其他"}
                              </span>
                              <span className="ko-gd-mentions">
                                提及 {entityDetail.passages?.length || 1} 次
                              </span>
                            </div>
                            {entityDetail.description ? (
                              <p className="ko-gd-desc">{entityDetail.description}</p>
                            ) : null}
                            <section className="ko-gd-section">
                              <h4>关系（{entityDetail.relations?.length || 0}）</h4>
                              {entityDetail.relations?.length ? (
                                <ul className="ko-gd-relations">
                                  {entityDetail.relations.slice(0, 20).map((rel, index) => {
                                    const outgoing = String(rel.source) === String(entityDetail.key);
                                    const other = outgoing ? rel.target : rel.source;
                                    return (
                                      <li key={`${rel.source}-${rel.relation}-${rel.target}-${index}`}>
                                        <div className="ko-gd-relation-line">
                                          <span className="ko-gd-arrow">{outgoing ? "→" : "←"}</span>
                                          <span className="ko-gd-relation">{rel.relation}</span>
                                          <strong className="ko-gd-other">{other}</strong>
                                        </div>
                                      </li>
                                    );
                                  })}
                                </ul>
                              ) : (
                                <p className="ko-gd-empty">没有关联关系</p>
                              )}
                            </section>
                            <section className="ko-gd-section">
                              <h4>出处片段（{entityDetail.passages?.length || 0}）</h4>
                              {entityDetail.passages?.length ? (
                                <ul className="ko-gd-passages">
                                  {entityDetail.passages.slice(0, 6).map((passage) => (
                                    <li key={passage.chunkId}>
                                      <button
                                        className="ko-gd-snippet"
                                        onClick={() => {
                                          setTab("docs");
                                          setSelectedDocId(passage.docId);
                                          setEntityDetail(null);
                                        }}
                                        type="button"
                                      >
                                        <span className="ko-gd-snippet__src">
                                          切片 {(passage.ordinal ?? 0) + 1}
                                        </span>
                                        <span className="ko-gd-snippet__text">
                                          {String(passage.text || "").slice(0, 220)}
                                        </span>
                                      </button>
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <p className="ko-gd-empty">没有出处片段</p>
                              )}
                            </section>
                          </aside>
                        ) : null}
                      </div>
                    ) : null}
                  </section>

                  {/*
                    2026-12-13 对标 Octop 精简：阅读页右侧那列「文档状态 + 文档信息 +
                    分块入口」删掉。正文已经占满一屏，信息在「分块（N）」「字数」
                    这些行内位置都能看到，单独占 288px 反而挤压阅读宽度。
                  */}
                  {false && tab === "docs" && selectedDocId ? (
                    <aside className="ko-rail" data-testid="ko-overview-rail">
                      <KnowledgeRailCards
                        contentText={readerMarkdown}
                        doc={docContent || selectedDoc}
                        docLinks={docLinks}
                        jobStats={jobStats}
                        kbId={selectedId}
                        related={relatedDocs}
                        summaryBusy={summaryBusy}
                        summaryEnabled={Boolean(selected?.summaryEnabled)}
                        onGenerate={() => generateOverview(false)}
                        onForce={() => generateOverview(true)}
                        onEditTags={() => editDocTags(docContent || selectedDoc)}
                        onOpenChunks={() => setChunksPanelOpen(true)}
                        onOpenRelated={openDocFromCitation}
                      />
                    </aside>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {toast ? <div className="ko-toast">{toast}</div> : null}

      <DocumentChunksPanel
        docId={selectedDocId}
        docLabel={docDisplayName(docContent || selectedDoc)}
        onClose={() => setChunksPanelOpen(false)}
        onLocate={focusChunkInBody}
        open={chunksPanelOpen && Boolean(selectedDocId)}
      />

      <SyncPreviewModal
        busy={busy}
        error={syncPreviewError}
        loading={syncPreviewLoading}
        mode={syncPreviewMode}
        onClose={() => {
          if (busy || syncPreviewLoading) return;
          // Ignore the same click that opened the dialog (backdrop click-through).
          if (Date.now() - syncPreviewGuardRef.current < 400) return;
          setSyncPreviewOpen(false);
          setSyncPreview(null);
          setSyncPreviewError("");
        }}
        onConfirm={() => void confirmSyncPreview()}
        onPruneChange={setSyncPruneMissing}
        onRetry={() =>
          void openSyncPreview({
            mode: syncPreviewMode,
            path: syncPreviewPath,
          })
        }
        open={syncPreviewOpen}
        path={syncPreviewPath}
        plan={syncPreview}
        pruneMissing={syncPruneMissing}
      />

      {createOpen ? (
        <div
          className="ko-modal-backdrop"
          onClick={() => !busy && setCreateOpen(false)}
          role="presentation"
        >
          <div
            className="ko-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="ko-create-title"
          >
            <h2 id="ko-create-title">新建知识库</h2>
            <label className="ko-modal__field">
              <span>名称</span>
              <input
                autoFocus
                onChange={(e) => setCreateName(e.target.value)}
                type="text"
                value={createName}
              />
            </label>
            <label className="ko-modal__field">
              <span>向量模型</span>
              {embOptions.length ? (
                <select onChange={(e) => setCreateEmbRef(e.target.value)} value={createEmbRef}>
                  {embOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                      {o.value === defaultEmbRef ? "（默认）" : ""}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="ko-modal__hint">暂无向量模型，请先到设置中添加。</p>
              )}
            </label>
            <p className="ko-modal__hint">
              模型目录来自「设置 → 知识库」。
              <button className="ko-link-btn" onClick={openModelsEmbeddingSettings} type="button">
                去管理
              </button>
            </p>
            <div className="ko-modal__actions">
              <button
                className="ko-btn"
                disabled={busy}
                onClick={() => setCreateOpen(false)}
                type="button"
              >
                取消
              </button>
              <button
                className="ko-btn primary"
                disabled={busy || !embOptions.length}
                onClick={submitCreateBase}
                type="button"
              >
                {busy ? "创建中…" : "创建"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {settingsOpen && settingsBase ? (
        <div
          className="ko-sheet-backdrop"
          onClick={() => {
            if (busy) return;
            setSettingsOpen(false);
            setSettingsKbId("");
          }}
          role="presentation"
        >
          <div
            className="ko-sheet"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="ko-settings-title"
          >
            <header className="ko-sheet__hero">
              <span className="ko-sheet__eyebrow">LIBRARY INFO</span>
              <h2 id="ko-settings-title">知识库信息</h2>
              <p className="ko-sheet__lead">{settingsBase.name}</p>
              <button
                aria-label="关闭"
                className="ko-sheet__close"
                disabled={busy}
                onClick={() => {
                  setSettingsOpen(false);
                  setSettingsKbId("");
                }}
                type="button"
              >
                ×
              </button>
            </header>

            <div className="ko-sheet__body">
              {/*
                分 tab（2026-12-13）：原先 4 个 section 平铺，一屏看不到底，
                改分块/检索这种"改完要重建索引"的项还藏在最下面。
              */}
              <div className="ko-sheet__tabs" role="tablist">
                {[["general", "基本信息"]].map(([key, label]) => (
                  <button
                    aria-selected={settingsTab === key}
                    className={`ko-sheet__tab${settingsTab === key ? " is-active" : ""}`}
                    key={key}
                    onClick={() => setSettingsTab(key)}
                    role="tab"
                    type="button"
                  >
                    {label}
                  </button>
                ))}
              </div>

              {settingsTab === "general" ? (
                <>
                  <section className="ko-sheet__block">
                    <div className="ko-sheet__block-head">
                      <h3>基本信息</h3>
                    </div>
                <label className="ko-sheet__field">
                  <span>名称</span>
                  <input
                    disabled={busy || !!settingsBase.builtin}
                    onChange={(e) => setSettingsName(e.target.value)}
                    placeholder="知识库名称"
                    title={settingsBase.builtin ? "系统内置知识库不可重命名" : undefined}
                    type="text"
                    value={settingsName}
                  />
                </label>
                <label className="ko-sheet__field">
                  <span>介绍</span>
                  <textarea
                    disabled={busy}
                    onChange={(e) => setSettingsDesc(e.target.value)}
                    placeholder="用途说明，展示在知识库首页"
                    rows={3}
                    value={settingsDesc}
                  />
                </label>
                {/*
                  默认挂载（对标 Octop `default_open`）：勾上后新会话的知识库范围
                  会预勾选这个库。属于本地偏好，点了即时生效，不进 settingsDirty。
                */}
                <label className="ko-sheet__check">
                  <input
                    checked={isDefaultOpenBase(settingsBase.id)}
                    onChange={() => toggleDefaultOpenBase(settingsBase.id)}
                    type="checkbox"
                  />
                  <span>
                    默认挂载到新会话
                    <span className="ko-sheet__hint ko-sheet__hint--inline">
                      立即生效，不需要保存
                    </span>
                  </span>
                </label>
              </section>

              <section className="ko-sheet__block">
                <div className="ko-sheet__block-head">
                  <h3>当前配置（只读）</h3>
                </div>
                <dl className="ko-sheet__kv">
                  <dt>向量模型</dt>
                  <dd>
                    {settingsBase.embeddingModelRef || settingsBase.embeddingModel || "未绑定"}
                    {settingsBase.embeddingDim ? ` · ${settingsBase.embeddingDim} 维` : ""}
                  </dd>
                  <dt>分块</dt>
                  <dd>
                    {settingsBase.chunkSize || "—"} 字符 / 重叠{" "}
                    {settingsBase.chunkOverlap || 0} ·{" "}
                    {settingsBase.chunkStrategy || "auto"}
                  </dd>
                  <dt>检索</dt>
                  <dd>
                    {settingsBase.retrievalK ?? 6} 个片段 /{" "}
                    {settingsBase.contextCharBudget ?? 12000} 字符
                  </dd>
                </dl>
                <p className="ko-sheet__hint">
                  模型、分块、检索统一在首页「知识库设置」里调整，改完需要重建索引才会
                  对已入库文档生效；能力开关在下方按库单独设置。
                </p>
                <button
                  className="ko-btn"
                  disabled={busy}
                  onClick={() => {
                    setSettingsOpen(false);
                    setSettingsKbId("");
                    setGlobalSettingsOpen(true);
                  }}
                  type="button"
                >
                  打开知识库设置
                </button>
              </section>

              <section className="ko-sheet__block ko-legacy-settings">
                <div className="ko-sheet__block-head">
                  <h3>能力开关</h3>
                </div>
                <label className="ko-sheet__field">
                  <span>解析摘要模型</span>
                  <select
                    disabled={busy || chatModels.length === 0}
                    onChange={(e) => setSettingsChatModel(e.target.value)}
                    value={settingsChatModel}
                  >
                    <option value="">
                      跟随全局默认
                      {kbGlobalSettings?.effectiveChatModel
                        ? `（${chatModels.find((m) => m.name === kbGlobalSettings.effectiveChatModel)?.display_name || kbGlobalSettings.effectiveChatModel}）`
                        : chatModels.length
                          ? `（${chatModels[0].display_name || chatModels[0].name}）`
                          : ""}
                    </option>
                    {chatModels.map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.display_name || m.name}
                      </option>
                    ))}
                  </select>
                  {chatModels.length === 0 ? (
                    <span className="ko-sheet__hint">
                      暂无可用聊天模型。在「设置 → 模型设置」添加模型后会自动出现在这里。
                    </span>
                  ) : null}
                </label>

                {settingsBase.builtin ? (
                  <label className="ko-sheet__check">
                    <input
                      checked={settingsRebind}
                      onChange={(e) => {
                        const on = e.target.checked;
                        setSettingsRebind(on);
                        if (!on) setSettingsEmbRef(settingsCurrentRef);
                      }}
                      type="checkbox"
                    />
                    <span>更换向量模型</span>
                  </label>
                ) : null}

                {!settingsBase.builtin || settingsRebind ? (
                  settingsEmbOptions.length ? (
                    <label className="ko-sheet__field">
                      <span>向量模型</span>
                      <select
                        disabled={busy || !settingsVectorEnabled}
                        onChange={(e) => setSettingsEmbRef(e.target.value)}
                        value={settingsEmbRef}
                      >
                        {settingsEmbOptions.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <p className="ko-sheet__hint">
                      暂无向量模型
                      <button
                        className="ko-link-btn"
                        onClick={openModelsEmbeddingSettings}
                        type="button"
                      >
                        去管理
                      </button>
                    </p>
                  )
                ) : (
                  <label className="ko-sheet__field">
                    <span>向量模型</span>
                    <input disabled type="text" value={settingsBase.embeddingModel || "—"} />
                  </label>
                )}

                {defaultEmbRef ? (
                  <p className="ko-sheet__hint">
                    全局默认：{defaultEmbRef}
                    {settingsCurrentRef && settingsCurrentRef !== defaultEmbRef
                      ? `；当前库绑定：${settingsCurrentRef}`
                      : ""}
                    。已有库不会自动切换，选择全局默认并保存后才会重建。
                  </p>
                ) : null}

                {settingsEmbChanged ? (
                  <p className="ko-sheet__hint is-warn">保存后将清空现有向量并整库重建。</p>
                ) : null}

                <label className={`ko-sheet__switch${settingsVectorEnabled ? " is-on" : ""}`}>
                  <span className="ko-sheet__switch-copy">
                    <strong>启用语义向量</strong>
                    <small>
                      关闭后本库仅关键词检索，不当作故障；向量模型异常时可先关掉，避免健康度一直报警
                    </small>
                  </span>
                  <input
                    checked={settingsVectorEnabled}
                    disabled={busy}
                    onChange={(e) => setSettingsVectorEnabled(e.target.checked)}
                    type="checkbox"
                  />
                  <span aria-hidden="true" className="ko-sheet__switch-track" />
                </label>

                {!settingsVectorEnabled ? (
                  <p className="ko-sheet__hint">当前为仅关键词模式；混合/语义检索会自动降级。</p>
                ) : null}

                <label className={`ko-sheet__switch${settingsSummary ? " is-on" : ""}`}>
                  <span className="ko-sheet__switch-copy">
                    <strong>自动解析摘要</strong>
                    <small>默认关闭；开启后导入或更新文档会额外跑摘要任务</small>
                  </span>
                  <input
                    checked={settingsSummary}
                    disabled={busy}
                    onChange={(e) => setSettingsSummary(e.target.checked)}
                    type="checkbox"
                  />
                  <span aria-hidden="true" className="ko-sheet__switch-track" />
                </label>

                {/*
                  图谱 / Wiki 开关（2026-12-04）：原先建库时写死关闭、界面无入口，
                  用户只能靠点「抽取实体」「生成 Wiki」被动开启，不知道有这个能力。
                */}
                <label className={`ko-sheet__switch${settingsGraph ? " is-on" : ""}`}>
                  <span className="ko-sheet__switch-copy">
                    <strong>知识图谱增强检索</strong>
                    <small>
                      开启后检索会沿实体关系补充相关片段，提升召回；需先在「图谱」页点「抽取实体」建图
                    </small>
                  </span>
                  <input
                    checked={settingsGraph}
                    disabled={busy}
                    onChange={(e) => setSettingsGraph(e.target.checked)}
                    type="checkbox"
                  />
                  <span aria-hidden="true" className="ko-sheet__switch-track" />
                </label>

                <label className={`ko-sheet__switch${settingsWiki ? " is-on" : ""}`}>
                  <span className="ko-sheet__switch-copy">
                    <strong>Wiki 知识页</strong>
                    <small>
                      按文档生成摘要/摘录页并支持双链导航；仅用于浏览，不参与检索。需配摘要模型才有内容
                    </small>
                  </span>
                  <input
                    checked={settingsWiki}
                    disabled={busy}
                    onChange={(e) => setSettingsWiki(e.target.checked)}
                    type="checkbox"
                  />
                  <span aria-hidden="true" className="ko-sheet__switch-track" />
                </label>
              </section>
                </>
              ) : (
                <>
              <section className="ko-sheet__block">
                <div className="ko-sheet__block-head">
                  <h3>分块参数</h3>
                </div>
                {Number(settingsBase.chunkSize || 0) >
                Number(settingsBase.chunkSizeRecommended || 0) ? (
                  <p className="ko-sheet__hint is-warn">
                    当前 {settingsBase.chunkSize} 字符超出向量模型窗口（
                    {settingsBase.embeddingMaxTokens} token），约{" "}
                    {Math.round(
                      (1 -
                        Number(settingsBase.chunkSizeRecommended) /
                          Number(settingsBase.chunkSize)) *
                        100,
                    )}
                    % 的文本不会被向量命中，只能靠关键词。建议改为{" "}
                    {settingsBase.chunkSizeRecommended} / {settingsBase.chunkOverlapRecommended}{" "}
                    后重建索引。
                  </p>
                ) : (
                  <p className="ko-sheet__hint">
                    当前模型可读 {settingsBase.embeddingMaxTokens} token，推荐{" "}
                    {settingsBase.chunkSizeRecommended} 字符 / 重叠{" "}
                    {settingsBase.chunkOverlapRecommended}。
                  </p>
                )}
                <div className="ko-sheet__grid">
                  <label className="ko-sheet__field">
                    <span>块大小（字符）</span>
                    <input
                      disabled={busy}
                      max={8192}
                      min={64}
                      onChange={(e) => setSettingsChunkSize(e.target.value)}
                      step={20}
                      type="number"
                      value={settingsChunkSize}
                    />
                  </label>
                  <label className="ko-sheet__field">
                    <span>块重叠（字符）</span>
                    <input
                      disabled={busy}
                      max={8191}
                      min={0}
                      onChange={(e) => setSettingsChunkOverlap(e.target.value)}
                      step={10}
                      type="number"
                      value={settingsChunkOverlap}
                    />
                  </label>
                </div>
                <label className="ko-sheet__field">
                  <span>切分方式</span>
                  <select
                    disabled={busy}
                    onChange={(e) => setSettingsChunkStrategy(e.target.value)}
                    value={settingsChunkStrategy}
                  >
                    <option value="auto">自动（有标题按标题，否则按长度）</option>
                    <option value="heading">按标题</option>
                    <option value="recursive">按长度</option>
                  </select>
                </label>
                <button
                  className="ko-btn"
                  disabled={busy}
                  onClick={() => {
                    setSettingsChunkSize(String(settingsBase.chunkSizeRecommended));
                    setSettingsChunkOverlap(String(settingsBase.chunkOverlapRecommended));
                  }}
                  type="button"
                >
                  使用推荐值
                </button>
                <p className="ko-sheet__hint">改动只影响之后导入或重建索引的文档。</p>
              </section>

              {/*
                检索参数（2026-12-13）：ask() 原先写死 top_k=6、上下文 12000 字，
                长文档问答只能靠"关键词碰巧命中"，改这里才能按库调宽窄。
              */}
              <section className="ko-sheet__block">
                <div className="ko-sheet__block-head">
                  <h3>检索参数</h3>
                </div>
                <p className="ko-sheet__hint">
                  只影响之后的提问，不重建索引。当前为 {settingsBase.retrievalK ?? 6} 个片段 /{" "}
                  {settingsBase.contextCharBudget ?? 12000} 字符。
                </p>
                <div className="ko-sheet__grid">
                  <label className="ko-sheet__field">
                    <span>检索片段数（k）</span>
                    <input
                      disabled={busy}
                      max={20}
                      min={1}
                      onChange={(e) => setSettingsRetrievalK(e.target.value)}
                      step={1}
                      type="number"
                      value={settingsRetrievalK}
                    />
                    <span className="ko-sheet__hint">
                      每次回答塞给模型多少个片段，默认 6；调大更容易凑齐答案，也更容易掺进无关内容。
                    </span>
                  </label>
                  <label className="ko-sheet__field">
                    <span>上下文预算（字符）</span>
                    <input
                      disabled={busy}
                      max={50000}
                      min={500}
                      onChange={(e) => setSettingsContextBudget(e.target.value)}
                      step={500}
                      type="number"
                      value={settingsContextBudget}
                    />
                    <span className="ko-sheet__hint">
                      真正进模型的正文字数上限，默认 12000；按相关度顺序拼，超预算就截断。
                    </span>
                  </label>
                </div>
              </section>
                </>
              )}
            </div>

            <footer className="ko-sheet__foot">
              <button
                className="ko-btn"
                disabled={busy || !settingsCurrentRef || !settingsVectorEnabled}
                onClick={rebuildVectors}
                title={
                  settingsVectorEnabled
                    ? "按当前绑定的向量模型整库重建索引（不更换模型）"
                    : "仅关键词模式下无需建立向量索引"
                }
                type="button"
              >
                {settingsBase.embeddingDim ? "重建索引" : "建立索引"}
              </button>
              <div className="ko-sheet__foot-end">
                <button
                  className="ko-btn"
                  disabled={busy}
                  onClick={() => {
                    setSettingsOpen(false);
                    setSettingsKbId("");
                  }}
                  type="button"
                >
                  取消
                </button>
                <button
                  className="ko-btn primary"
                  disabled={busy || !String(settingsName || "").trim()}
                  onClick={() => {
                    // 修复原因：无改动时按钮原先直接 disabled，用户点下去毫无反馈，
                    // 看起来像「保存没反应」。改为可点并明确提示没有改动。
                    if (!settingsDirty) {
                      notify("没有需要保存的改动");
                      return;
                    }
                    void submitBaseSettings();
                  }}
                  type="button"
                >
                  {busy ? "保存中…" : settingsEmbChanged ? "保存并重建" : "保存"}
                </button>
              </div>
            </footer>
          </div>
        </div>
      ) : null}
      <KnowledgeGlobalSettings
        notify={notify}
        onClose={() => setGlobalSettingsOpen(false)}
        onSaved={() => void loadBases()}
        open={globalSettingsOpen}
      />
    </div>
  );
}



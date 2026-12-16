/**
 * 知识库页面（knowledge-owned）共用的纯函数：路由解析、文档去重与文件树构建、
 * 文档状态/类型判断、Wiki diff/链接转换、文档索引状态与任务状态文案。
 * 从 knowledge-owned.jsx 拆出以降低主页面体积，不持有状态。
 */
import { shouldSkipKnowledgeDir } from "./knowledge-file-filter.js";

export function parseOwnedRoute() {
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

export function goOwnedList() {
  window.location.hash = "/knowledge/owned";
}

export function goOwnedDetail(kbId) {
  if (!kbId) {
    goOwnedList();
    return;
  }
  window.location.hash = `/knowledge/owned/${encodeURIComponent(kbId)}`;
}

/** Keep one doc per folderPath+fileName (newest updatedAt wins). */
export function dedupeDocsByRelPath(docs) {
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
export function buildDocTree(docs, folders) {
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

export function docTableStatus(doc) {
  const raw = String(doc?.status || doc?.parseStatus || doc?.indexStatus || "").toLowerCase();
  if (DOC_STATUS_LABEL[raw]) return DOC_STATUS_LABEL[raw];
  if (doc?.error) return DOC_STATUS_LABEL.failed;
  if (Number(doc?.chunkCount || 0) > 0) return DOC_STATUS_LABEL.ready;
  return DOC_STATUS_LABEL.pending;
}

export function docTypeOf(doc) {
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
export function docKindOf(doc) {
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

export function isEditableDoc(doc) {
  if (doc?.isDir) return false;
  const name = String(doc?.fileName || doc?.title || "");
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  if (EDITABLE_DOC_EXTS.has(ext)) return true;
  return String(doc?.contentType || "").startsWith("text/");
}

/**
 * 逐行 diff（M3 版本对比）：返回 [{type:"same"|"add"|"del", text}]。
 * LCS 动态规划，行数上限 400；超过就退化成「整段删除 + 整段新增」，
 * 避免在浏览器里 O(n²) 卡死。
 */
export function diffWikiLines(oldText, newText) {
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
export function wikiLinksToMarkdown(bodyMd) {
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
export function docIndexState(doc) {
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
export function docDisplayName(doc) {
  const fileName = String(doc?.fileName || "").trim();
  if (fileName) return fileName;
  const title = String(doc?.title || "").trim();
  if (title) return title;
  return String(doc?.id || "文档");
}

export function formatSyncBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}

/** Human label for kb_jobs.type — index vs summary must stay distinct. */
export function jobTypeLabel(type) {
  const t = String(type || "").trim();
  if (t === "parse_index" || t === "reindex") return "索引";
  if (t === "summary_doc") return "摘要";
  if (t === "wiki_ingest" || t === "wiki_finalize") return "Wiki";
  if (t === "kg_extract") return "图谱";
  return t || "任务";
}

export function jobTypeClass(type) {
  const t = String(type || "").trim();
  if (t === "parse_index" || t === "reindex") return "index";
  if (t === "summary_doc") return "summary";
  if (t === "wiki_ingest" || t === "wiki_finalize") return "wiki";
  if (t === "kg_extract") return "kg";
  return "other";
}

export function jobProgressText(job) {
  const p = job?.progress && typeof job.progress === "object" ? job.progress : {};
  const msg = String(p.message || "").trim();
  const pct = Number(p.percent);
  if (msg && Number.isFinite(pct) && pct > 0) return `${msg} · ${Math.round(pct)}%`;
  if (msg) return msg;
  if (Number.isFinite(pct) && pct > 0) return `${Math.round(pct)}%`;
  if (String(job?.state || "") === "running") return "处理中…";
  return "等待中";
}

export function jobDocLabel(job, docsById) {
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
export function jobErrorHeadline(raw) {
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

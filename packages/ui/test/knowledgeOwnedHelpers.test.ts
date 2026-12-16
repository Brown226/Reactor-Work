/**
 * 知识库主页面拆分后的纯函数回归测试（`npx tsx --test packages/ui/test/knowledgeOwnedHelpers.test.ts`）。
 * 这些函数从 knowledge-owned.jsx 拆到 knowledge-owned-helpers.js，行为必须保持一致。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildDocTree,
  dedupeDocsByRelPath,
  diffWikiLines,
  docDisplayName,
  docIndexState,
  docKindOf,
  docTableStatus,
  docTypeOf,
  formatSyncBytes,
  isEditableDoc,
  jobDocLabel,
  jobErrorHeadline,
  jobProgressText,
  jobTypeClass,
  jobTypeLabel,
  parseOwnedRoute,
  wikiLinksToMarkdown,
} from "../src/knowledge/knowledge-owned-helpers.js";

test("diffWikiLines 保留公共行并标出增删", () => {
  assert.deepEqual(diffWikiLines("a\nb", "a\nc"), [
    { type: "same", text: "a" },
    { type: "del", text: "b" },
    { type: "add", text: "c" },
  ]);
  assert.deepEqual(diffWikiLines("base", "base\nplus"), [
    { type: "same", text: "base" },
    { type: "add", text: "plus" },
  ]);
  assert.deepEqual(diffWikiLines("base\nremoved", "base"), [
    { type: "same", text: "base" },
    { type: "del", text: "removed" },
  ]);
});

test("wikiLinksToMarkdown 把 wiki 链接转成 hash 链接", () => {
  assert.equal(
    wikiLinksToMarkdown("[[guide|使用指南]] 与 [[faq]]"),
    "[使用指南](#wiki-guide) 与 [faq](#wiki-faq)",
  );
  assert.equal(wikiLinksToMarkdown(null), "");
});

test("parseOwnedRoute 解析列表、详情与旧路由", () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  try {
    const setHash = (hash: string) => {
      (globalThis as { window?: unknown }).window = { location: { hash } };
    };
    setHash("#/knowledge/owned?doc=d1");
    assert.deepEqual(parseOwnedRoute(), { view: "list", kbId: "", docId: "d1" });
    setHash("#/knowledge/owned/kb%201?doc=d2");
    assert.deepEqual(parseOwnedRoute(), { view: "detail", kbId: "kb 1", docId: "d2" });
    setHash("#/knowledge/kb-legacy");
    assert.deepEqual(parseOwnedRoute(), { view: "detail", kbId: "kb-legacy", docId: "" });
    setHash("#/knowledge/vaults");
    assert.deepEqual(parseOwnedRoute(), { view: "list", kbId: "", docId: "" });
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test("dedupeDocsByRelPath 按目录+文件名去重且保留较新文档", () => {
  const docs = [
    { id: "old", fileName: "a.md", folderPath: "Docs\\Sub", updatedAt: "2026-01-01" },
    { id: "new", fileName: "a.md", folderPath: "/Docs/Sub/", updatedAt: "2026-01-02" },
    { id: "other", fileName: "a.md", folderPath: "Other", updatedAt: "2026-01-01" },
  ];
  assert.deepEqual(
    dedupeDocsByRelPath(docs as never).map((d: { id: string }) => d.id),
    ["new", "other"],
  );
});

test("buildDocTree 保留显式空文件夹并按名称排序", () => {
  const tree = buildDocTree(
    [
      { id: "1", fileName: "b.md", folderPath: "Folder", sortOrder: 2 },
      { id: "2", fileName: "a.md", folderPath: "Folder", sortOrder: 1 },
      { id: "3", fileName: "c.md", folderPath: "Folder/Sub" },
    ] as never,
    [{ path: "Empty" }] as never,
  );
  assert.deepEqual(tree.children.map((c: { name: string }) => c.name), ["Empty", "Folder"]);
  const folder = tree.children.find((c: { name: string }) => c.name === "Folder");
  assert.deepEqual(folder.docs.map((d: { id: string }) => d.id), ["2", "1"]);
  assert.equal(folder.children[0].name, "Sub");
  assert.equal(folder.children[0].docs[0].id, "3");
});

test("docIndexState 归并解析/索引/向量三态", () => {
  assert.equal(
    docIndexState({ parseStatus: "completed", indexStatus: "ready", vectorStatus: "ready", chunkCount: 3 }).kind,
    "ready",
  );
  assert.equal(
    docIndexState({ parseStatus: "completed", indexStatus: "ready", vectorStatus: "failed" }).kind,
    "partial",
  );
  assert.equal(docIndexState({ parseStatus: "processing" }).kind, "busy");
  assert.equal(docIndexState({ indexStatus: "failed" }).kind, "failed");
  assert.equal(docIndexState({}).kind, "pending");
  assert.match(
    docIndexState({ parseStatus: "completed", indexStatus: "ready", chunkCount: 3 }).detail,
    /3 块$/,
  );
});

test("docDisplayName 依次取 fileName、title、id", () => {
  assert.equal(docDisplayName({ fileName: " a.md ", title: "T", id: "1" }), "a.md");
  assert.equal(docDisplayName({ title: "标题", id: "1" }), "标题");
  assert.equal(docDisplayName({ id: "doc-1" }), "doc-1");
  assert.equal(docDisplayName({}), "文档");
});

test("formatSyncBytes 与任务展示文案保持原格式", () => {
  assert.equal(formatSyncBytes(512), "512 B");
  assert.equal(formatSyncBytes(2048), "2.0 KB");
  assert.equal(formatSyncBytes(3 * 1024 * 1024), "3.0 MB");
  assert.equal(jobTypeLabel("reindex"), "索引");
  assert.equal(jobTypeLabel("summary_doc"), "摘要");
  assert.equal(jobTypeLabel("wiki_ingest"), "Wiki");
  assert.equal(jobTypeLabel("kg_extract"), "图谱");
  assert.equal(jobTypeLabel(""), "任务");
  assert.equal(jobTypeClass("parse_index"), "index");
  assert.equal(jobTypeClass("wiki_finalize"), "wiki");
  assert.equal(jobTypeClass("other"), "other");
  assert.equal(jobProgressText({ progress: { message: "解析", percent: 42.5 } }), "解析 · 43%");
  assert.equal(jobProgressText({ state: "running" }), "处理中…");
  assert.equal(jobProgressText({}), "等待中");
  assert.equal(jobDocLabel({ docTitle: "手册" }, {}), "手册");
  assert.equal(jobDocLabel({ docId: "1234567890abcdef" }, {}), "文档 1234567890…");
  assert.equal(jobDocLabel({}, {}), "库级任务");
  assert.match(jobErrorHeadline("retry budget exhausted"), /停止重试/);
  assert.equal(jobErrorHeadline("task timed out repeatedly"), "处理失败：任务多次超时，已停止重试");
  assert.equal(jobErrorHeadline("boom\n[traceback] stack"), "boom");
  assert.match(jobErrorHeadline(""), /没有返回详细原因/);
});

test("docTableStatus / docTypeOf / docKindOf / isEditableDoc 判断不变", () => {
  assert.deepEqual(docTableStatus({ status: "ready" }), { text: "就绪", tone: "ok" });
  assert.deepEqual(docTableStatus({ parseStatus: "failed" }), { text: "失败", tone: "error" });
  assert.deepEqual(docTableStatus({ chunkCount: 2 }), { text: "就绪", tone: "ok" });
  assert.deepEqual(docTableStatus({}), { text: "等待", tone: "idle" });
  assert.equal(docTypeOf({ fileName: "a.docx" }), "DOCX");
  assert.equal(docTypeOf({ title: "无扩展名" }), "MD");
  assert.equal(docKindOf({ isDir: true }), "文件夹");
  assert.equal(docKindOf({}), "文件");
  assert.equal(isEditableDoc({ fileName: "readme.md" }), true);
  assert.equal(isEditableDoc({ fileName: "report.pdf" }), false);
  assert.equal(isEditableDoc({ fileName: "x.bin", contentType: "text/plain" }), true);
  assert.equal(isEditableDoc({ fileName: "readme.md", isDir: true }), false);
});

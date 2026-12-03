# 知识库阅读器的原文件预览（Word / Excel / PPT / PDF）

> 状态：已修复（2026-12-03）。根因在 sidecar 的 RPC 序列化，不在前端。

## 1. 背景

大知识库界面的阅读器（`knowledge-owned.jsx` 的 `ko-doc-reader`）对二进制文档提供两个视图：

- **原文件**：`KnowledgeOriginalFilePreview`，按扩展名分派到 docx / xlsx / 老版 doc /
  pptx / pdf 的原生渲染组件（`previewPaneOffice*Content.tsx`、`previewPanePptxContent.tsx`）。
- **MD**：`KnowledgeV4Markdown`，渲染解析后的 Markdown 正文。

实际表现：只有 `.md/.txt` 能看，Word/Excel/PPT/PDF 切到「原文件」永远显示加载失败。

## 2. 根因

链路：`KnowledgeOriginalFilePreview` → `api.fetchOwnedKnowledgeDocumentFileBlob(docId)`
→ 网关 `GET /api/knowledge/owned/documents/:docId/file` → RPC `kb.docFile`
→ sidecar `resolve_document_file()`。

`resolve_document_file()` 返回的 `path` 是 `pathlib.Path` 对象，而 sidecar 的 RPC 写回
用 `json.dumps(payload, ensure_ascii=False, separators=(",", ":"))`，**没有 `default=`**：

```
TypeError: Object of type WindowsPath is not JSON serializable
```

该异常被 transport 捕获成 `INTERNAL` 错误返回，网关把它转成 5xx，前端 `fetchBlob`
抛「下载失败：HTTP 500」，预览组件进 error 分支。因为异常发生在序列化阶段，
所有二进制格式（docx/xlsx/ppt/pptx/pdf）都必然失败——与文件本身无关。

## 3. 修复

`owned/service.py` 的 `resolve_document_file()` 返回值改成 `"path": str(path)`。

选择在返回值处转换而不是给 `json.dumps` 加 `default=`：RPC 是跨进程协议边界，
让每个 handler 自己保证返回值可序列化，比在协议层兜底更容易发现同类问题
（其它 handler 若再漏 Path，同样会立刻暴露而不是被静默转成字符串）。

## 4. 状态所有者

| 环节 | 所有者 |
| --- | --- |
| 原文件路径与 MIME | `owned/service.py::resolve_document_file` |
| 字节读取与 Content-Type | `packages/server/src/knowledge/routesExtra.ts` |
| Blob 获取 | `packages/ui/src/knowledge/kb-api.ts::fetchOwnedKnowledgeDocumentFileBlob` |
| 按格式分派渲染 | `packages/ui/src/knowledge/knowledge-v4-preview.jsx::KnowledgeOriginalFilePreview` |
| 视图切换 | `packages/ui/src/knowledge/knowledge-owned.jsx` 的 `readerFormat` 状态 |

## 5. 验收

1. 上传 `.docx`，解析完成后切到「原文件」，能看到文档排版（不是「加载原文件失败」）。
2. `.xlsx` 切「原文件」能看到表格。
3. `.pdf` 切「原文件」能在内嵌阅读器里翻页。
4. `.pptx` 切「原文件」能看到幻灯片与缩略图。
5. `.md` 切「原文件」仍显示源码，切「预览」显示渲染结果（不受本次改动影响）。

## 6. 部署注意

dev 模式加载的是 `packages/desktop/bundled-tools/<platform>/knowledge-engines/sidecar`
（staging 副本），改 sidecar 源码后必须重新 staging：

```
node scripts/prepare-knowledge-assets.mjs --stage sidecar
```

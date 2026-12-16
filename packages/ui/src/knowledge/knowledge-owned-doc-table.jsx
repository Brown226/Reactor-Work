import React from "react";
import { FileTypeIcon, fileExtLabel } from "./fileIcons.jsx";
import { docKindOf, docTableStatus, isEditableDoc } from "./knowledge-owned-helpers.js";

/** 文档表格视图（2026-12-13）：对标 Octop 的文档列表。
 *
 * 文件树只能表达层级，看不出「哪篇失败了、卡在几分块、什么时候更新的」。
 * 表格把状态放到列上，失败红色、处理中黄色，这一点比树直观得多。
 */
export function KnowledgeDocTable({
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

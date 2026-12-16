import React, { useCallback, useMemo } from "react";
import { KnowledgeV4Markdown } from "./knowledge-v4-preview.jsx";
import { wikiLinksToMarkdown } from "./knowledge-owned-helpers.js";

/**
 * Wiki 正文预览：复用 KnowledgeV4Markdown，保留表格/粗体/代码块等完整格式；
 * 只拦截 #wiki- 链接，转成内部页面跳转。
 */
export function WikiBodyPreview({ bodyMd, onOpen }) {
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

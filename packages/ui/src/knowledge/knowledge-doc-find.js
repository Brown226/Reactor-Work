/**
 * 文档内查找（Ctrl+F / Cmd+F）。
 *
 * ## 做法与取舍
 *
 * 正文是 `KnowledgeV4Markdown` 渲染出来的 React 树。常见做法是把命中的词包成
 * `<mark>`，但那要直接改 React 管理的 DOM —— 下一次 re-render 会把包裹层冲掉，
 * 严重点还会让 React 的 diff 对不上节点。这里改用「原生选区」：把匹配的
 * `Range` 交给 `window.getSelection()`，浏览器自己画高亮，DOM 一个字节都不动。
 *
 * 局限：一个词若被 markdown 拆到不同节点（`**关键**词` 落在两段里），跨节点
 * 的匹配会漏。正文检索的大部分场景是连续文本，先接受这个边界，不为此引入
 * 全文重建。
 */

/** 把容器里的所有文本节点按顺序收集起来。 */
function textNodesOf(container) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let node = walker.nextNode();
  while (node) {
    // 大纲面板和分块卡片是辅助视图，不是正文，跳过。
    const owner = node.parentElement;
    if (owner && !owner.closest(".ko-toc, .ko-chunk-card")) nodes.push(node);
    node = walker.nextNode();
  }
  return nodes;
}

/**
 * 收集 `query` 在容器内的所有出现，返回按文档顺序排列的 `Range`。
 *
 * 不区分大小写；空查询返回空数组，避免一打开查找条就高亮满屏。
 */
export function collectDocMatches(container, query) {
  const q = String(query || "");
  if (!container || !q) return [];
  const lower = q.toLowerCase();
  const ranges = [];
  for (const node of textNodesOf(container)) {
    const text = String(node.nodeValue || "");
    const hay = text.toLowerCase();
    let at = hay.indexOf(lower);
    while (at >= 0) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + q.length);
      ranges.push(range);
      // 至少前进一个字符：空匹配不会死循环，重叠匹配也能继续找到。
      at = hay.indexOf(lower, at + Math.max(1, q.length));
    }
  }
  return ranges;
}

/**
 * 把当前匹配选中并滚到视野中间。
 *
 * 原生选区就是用户看到的「查找高亮」；滚动用 `scrollIntoView` 到所属元素，
 * `block: "center"` 让它落在视野中央，而不是贴着上下边缘。
 */
export function focusDocMatch(range) {
  if (!range) return false;
  const selection = typeof window !== "undefined" ? window.getSelection() : null;
  if (selection) {
    selection.removeAllRanges();
    selection.addRange(range);
  }
  const owner = range.startContainer?.parentElement;
  owner?.scrollIntoView({ block: "center", behavior: "smooth" });
  return true;
}

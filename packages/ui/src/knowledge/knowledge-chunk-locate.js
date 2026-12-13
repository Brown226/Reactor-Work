/**
 * 分块 → 原文定位。
 *
 * 分块面板只能看切片文本，看不出它切在正文哪一段，于是「切得对不对」无法
 * 核对。这里把分块开头回查到渲染后的正文，滚过去并闪一下。
 *
 * 为什么单独一个文件：knowledge-owned-reader.jsx 已顶到 max-lines 门禁
 * （800 行），往里加一个纯函数工具会把 lint 打红。
 */

/** Reduce markdown/source whitespace so chunk text can match rendered text,
 * which carries none of the syntax characters. */
function matchable(text) {
  return String(text || "")
    .replace(/[#>*_`[\]()!|~]/g, " ")
    .replace(/\s+/g, "");
}

/**
 * Scroll `container` to where `text` starts and flash the element.
 *
 * Exact match first (one text node usually covers a chunk opener). When the
 * opener straddles nodes, fall back to a proportional scroll so the user still
 * lands in the right region instead of nothing happening.
 *
 * shortcut: proportional fallback is approximate (±1 屏)；chunk 落
 * char_start/char_end 后可换成精确滚动（见前端方案 §2.2 第 5 步）。
 *
 * Returns false only when the text cannot be found at all.
 */
export function locateTextInContainer(container, text) {
  if (!container) return false;
  const needle = matchable(text).slice(0, 16);
  if (!needle) return false;

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const owner = node.parentElement;
    if (owner && !owner.closest(".ko-toc, .ko-chunk-card")) {
      if (matchable(node.nodeValue).includes(needle)) {
        owner.scrollIntoView({ block: "center", behavior: "smooth" });
        owner.classList.add("ko-chunk-flash");
        window.setTimeout(() => owner.classList.remove("ko-chunk-flash"), 1400);
        return true;
      }
    }
    node = walker.nextNode();
  }

  const flat = matchable(container.textContent);
  const at = flat.indexOf(needle);
  if (at < 0 || !flat.length) return false;
  const scroller = container.closest(".ko-page-view__body") || container;
  scroller.scrollTo({
    top: Math.max(0, (at / flat.length) * scroller.scrollHeight - scroller.clientHeight / 2),
    behavior: "smooth",
  });
  return true;
}

/**
 * 「按原文片段找第几处」的纯函数（渲染后的 DOM 高亮用它定位）。
 *
 * 为什么前端还要再找一次：工具已经把偏移算好了，但**渲染后的 markdown/Office DOM 里没有
 * 偏移的概念** —— 源码的 `**粗体**`、表格 `|`、被折叠的换行在渲染结果里都变了形，源码偏移
 * 在那里没有对应位置。能跨过去的只有片段文字本身：拿片段在渲染文本里重新找一次，
 * 序号（第几处）沿用工具给的那个，重复句子才不会落到错的那一处。
 *
 * 归一化规则必须与 CLI 侧 `normalizeWithMap`（core/src/tool/handlers/report-review-issues.ts）
 * **逐条一致**，否则同一份文档两侧数出来的「第 N 处」会不同：
 * 全角转半角、空白与各种连字符一律丢弃、斜杠统一、大写归一。
 */
export interface QuoteOccurrence {
  /** 命中片段在原文里的起止（原文下标，`end` 不含） */
  start: number;
  end: number;
  /** 片段在整段文本里一共出现几次 */
  total: number;
}

/**
 * 「在某个预览面上把这句原文标出来」的请求。渲染面可以是提取正文（markdown），
 * 也可以是原件（docx 预览的 DOM）—— 定位方式相同，所以共用同一个形状。
 */
export interface QuoteHighlightTarget {
  quote: string;
  /** 片段是第几次出现（1 起），与工具算出的偏移同源；缺省取第一处 */
  occurrence?: number | null;
  /** 每次点击都换一个值：同一个文件重复点同一条也要重新定位/滚动 */
  focusRequestId?: string;
  /** 定位卡内容（类别 / 说明 / 建议）。原件预览里没有评论面板，修改意见得跟着定位一起给。 */
  note?: QuoteHighlightNote;
  /**
   * 这条问题的「采纳」载荷：定位卡的右上角对号把它写进 marks store。
   * 挂在定位请求上而不是让消费方自己拼 —— 只有面板知道 key/quoted/occurrence/原件路径。
   */
  mark?: ReviewQuoteMarkTarget;
}

/** 采纳标记的内容（`ReviewMark` 去掉时间戳的部分；形状放这里避免 lib 依赖 store）。 */
export interface ReviewQuoteMarkTarget {
  key: string;
  code: string;
  title: string;
  severity: "error" | "warning" | "info";
  quoted: string;
  matchedOccurrence: number;
  message: string;
  suggestion: string | null;
  line: number;
  sourcePath: string | null;
  textPath: string | null;
}

/**
 * 定位卡上要显示的一条问题。
 *
 * 以前只有「提取正文（源码视图）」有评论框能显示建议；换成原件预览后那里没有评论位，
 * 修改意见就丢了 —— 用户点一条问题要看的恰恰是「改成什么」，所以它必须跟着定位走。
 */
export interface QuoteHighlightNote {
  /** 类别标签（`标点` / `已废止引用`），已在面板侧解析成中文 */
  title: string;
  /** 规则码原文（`标点-001`），给用户引用/回查用 */
  code?: string;
  message: string;
  suggestion?: string | null;
  severity?: "error" | "warning" | "info";
  /** 第几行（文本行号，给人看的） */
  line?: number;
  /** 人类可读位置（章节/表格/段落），可空 */
  location?: string | null;
}

const FULL_WIDTH_START = 0xff01;
const FULL_WIDTH_END = 0xff5e;
const FULL_WIDTH_OFFSET = 0xfee0;
/** 一次扫描最多数多少处：只用于「取第 N 处」与计数，不需要无限扫。 */
const MAX_MATCH_SCAN = 500;

/**
 * 归一化文本 + 逐字符回指原文下标。
 *
 * `map[i]` 是归一化串第 `i` 个字符在原文里的下标。转换可能一变多（全角大写等），所以按
 * 字符逐个 push，不做字符串替换 —— 替换表会让下标错位。
 */
export function normalizeWithIndexMap(raw: string): { text: string; indices: number[] } {
  let text = "";
  const indices: number[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    const code = char.charCodeAt(0);
    let converted: string | null;
    if (code >= FULL_WIDTH_START && code <= FULL_WIDTH_END) {
      converted = String.fromCharCode(code - FULL_WIDTH_OFFSET);
    } else if (char === "\u3000" || char === "\u00a0") {
      converted = null;
    } else if (char === "\u2215" || char === "\uff0f") {
      converted = "/";
    } else if (/[\u2010-\u2015\u2212~〜～-]/u.test(char)) {
      converted = null;
      // 破折号族整类忽略（与空白同等对待）：抽取器对连字符的处理不一致 —— anydoc 会把
      // `15169HX-JPS01-001` 读成 `15169HX JPS01 001`，把 `-` 当普通字符就永远对不上原件。
    } else if (/\s/u.test(char)) {
      converted = null;
    } else {
      converted = char;
    }
    if (converted === null) continue;
    for (const piece of converted.toUpperCase()) {
      text += piece;
      indices.push(index);
    }
  }
  return { text, indices };
}

function countOccurrences(haystack: string, needle: string): number[] {
  const starts: number[] = [];
  let from = 0;
  while (starts.length < MAX_MATCH_SCAN) {
    const found = haystack.indexOf(needle, from);
    if (found < 0) break;
    starts.push(found);
    from = found + 1;
  }
  return starts;
}

/**
 * 在 `raw` 里找 `quote` 的第 `occurrence` 处（1 起；越界或未给时取第一处）。
 * 找不到返回 null —— 调用方**不得**据此假装高亮。
 */
export function locateQuoteOccurrence(
  raw: string,
  quote: string,
  occurrence: number | null | undefined = 1,
): QuoteOccurrence | null {
  const haystack = normalizeWithIndexMap(raw);
  const needle = normalizeWithIndexMap(quote);
  if (needle.text.length === 0) return null;
  const starts = countOccurrences(haystack.text, needle.text);
  if (starts.length === 0) return null;
  const wanted = occurrence && occurrence > 0 && occurrence <= starts.length ? occurrence - 1 : 0;
  const startInNormalized = starts[wanted]!;
  const start = haystack.indices[startInNormalized]!;
  const endInNormalized = startInNormalized + needle.text.length - 1;
  const end = (haystack.indices[endInNormalized] ?? start) + 1;
  return { start, end, total: starts.length };
}

/**
 * 在「按页切好的文本」里找片段在第几页（PDF 用：一次只挂一页，得先知道跳哪页）。
 *
 * 序号按**跨页累计**解释，与工具在整篇正文上算出的 `matchedOccurrence` 同口径：
 * 第 3 处出现在第 2 页时，页码就是 2，而不是「第 2 页里的第 3 处」。
 * 序号越界或未给 → 取第一个有命中的页（与文本侧「越界退回第一处」一致）；
 * 全篇都没有 → null（调用方不得据此跳页）。
 */
export function locateQuotePage(
  pageTexts: readonly string[],
  quote: string,
  occurrence?: number | null,
): number | null {
  const scan = createQuotePageScan(quote, occurrence);
  if (!scan) return null;
  for (let index = 0; index < pageTexts.length; index += 1) {
    const decided = scan.push(pageTexts[index] ?? "");
    if (decided !== null) return decided;
  }
  return scan.result();
}

/** 增量扫描：逐页喂文本，一旦能定下页码就返回它（大文档不必读完所有页）。 */
export interface QuotePageScan {
  /** 喂一页文本；返回页码表示已确定，返回 null 表示还要继续喂 */
  push: (pageText: string) => number | null;
  /** 喂完所有页后取结果（没有命中返回 null） */
  result: () => number | null;
}

export function createQuotePageScan(
  quote: string,
  occurrence?: number | null,
): QuotePageScan | null {
  const needle = normalizeWithIndexMap(quote).text;
  if (needle.length === 0) return null;
  let pageIndex = 0;
  let seen = 0;
  let firstHit = 0;
  const wanted = occurrence && occurrence > 0 ? occurrence : null;
  return {
    push(pageText) {
      pageIndex += 1;
      const hits = countOccurrences(normalizeWithIndexMap(pageText).text, needle).length;
      if (hits === 0) return null;
      if (firstHit === 0) firstHit = pageIndex;
      // 第一处：首个命中页就是答案；第 N 处：累计到 N 就落在这页。
      if (wanted === null || wanted === 1 || seen + hits >= wanted) {
        return pageIndex;
      }
      seen += hits;
      return null;
    },
    result() {
      return firstHit === 0 ? null : firstHit;
    },
  };
}

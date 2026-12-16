/**
 * ProofreadScan —— 基础校对的确定性扫描器（文件审查板块）。
 *
 * 设计取舍（为什么不是一个 SKILL.md 里的"逐条比词表"）：
 *  - 错别字表、标点、单位大小写、全角字母数字这些规则本来就是确定性的，交给模型肉眼比对
 *    既慢又漏；工具一次算完，结果直接落到审查卡片（与 ReportReviewIssues 同形）。
 *  - 工具只报**确定性**命中；语法、术语用词、称谓/数值一致性属于语义层，由模型另行判断。
 *  - 只依赖 Node 内建能力（`node:zlib` 解 deflate），不引入新依赖 —— core 要进 SEA 单文件产物。
 */
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { inflateRawSync } from "node:zlib";

import {
  CoreErrorType,
  PROOFREAD_SCAN_TOOL_NAME,
  ProofreadScanInputJsonSchema,
  ProofreadScanInputSchema,
  ProofreadScanOutputJsonSchema,
  ProofreadScanOutputSchema,
  createCoreError,
  type ProofreadScanInput,
  type ProofreadScanOutput,
  type ReportedReviewIssue,
} from "@zcode/contracts";

import type { ToolEntry, ToolHandler } from "../types.js";
import { MAX_INLINE_TEXT_CHARS, persistReviewText, resolveKnowledgeDir } from "./knowledge-check.js";
import { PROOFREAD_TYPO_DICTIONARY } from "./proofread-dictionary.js";
import { lineAt } from "./report-review-issues.js";

/* ── 最小 ZIP 读取（只解 word/*.xml；docx 的条目都是 deflate 或 stored） ───────── */

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** 从 zip 包里只取出 `select` 命中的条目（按原始字节，不解压无关的图片/字体）。 */
export function readZipEntries(
  buffer: Buffer,
  select: (name: string) => boolean,
): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let eocd = -1;
  const lowerBound = Math.max(0, buffer.length - 0xffff - 22);
  for (let index = buffer.length - 22; index >= lowerBound; index -= 1) {
    if (buffer.readUInt32LE(index) === EOCD_SIGNATURE) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip 结构损坏：找不到中央目录结尾记录");

  const total = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  let cursor = centralOffset;
  for (let index = 0; index < total; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw new Error("zip 中央目录损坏");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    cursor += 46 + nameLength + extraLength + commentLength;

    if (!select(name)) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new Error(`zip 条目头损坏：${name}`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) {
      entries.set(name, Buffer.from(compressed));
    } else if (method === 8) {
      entries.set(name, inflateRawSync(compressed));
    } else {
      throw new Error(`zip 条目压缩方式不受支持（method=${method}）：${name}`);
    }
  }
  return entries;
}

/* ── DOCX → 纯文本（正文段落 + 页眉页脚；表格单元格即段落，天然按文档顺序） ──── */

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, entity: string) => {
    if (entity.startsWith("#")) {
      const code =
        entity[1] === "x" || entity[1] === "X"
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
      return whole;
    }
    return XML_ENTITIES[entity] ?? whole;
  });
}

/** 提取一个 WordprocessingML 部件里所有段落的纯文本（只收 `<w:t>`，`w:tab`/`w:br` 转空白）。 */
export function extractParagraphTexts(xml: string): string[] {
  const paragraphs: string[] = [];
  const paragraphRe = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g;
  let paragraph: RegExpExecArray | null;
  while ((paragraph = paragraphRe.exec(xml)) !== null) {
    const inner = paragraph[1] ?? "";
    let text = "";
    const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g;
    let token: RegExpExecArray | null;
    while ((token = tokenRe.exec(inner)) !== null) {
      if (token[0].startsWith("<w:tab")) text += "\t";
      else if (token[0].startsWith("<w:br")) text += "\n";
      else text += decodeXmlEntities(token[1] ?? "");
    }
    if (text.trim().length > 0) paragraphs.push(text);
  }
  return paragraphs;
}

export interface ExtractedDocument {
  text: string;
  /** 包含的部件：document / 页眉页脚数量，用于 notice 说明扫描范围 */
  parts: string[];
}

export function extractDocxText(buffer: Buffer): ExtractedDocument {
  const entries = readZipEntries(buffer, (name) =>
    /^word\/(document\.xml|header\d*\.xml|footer\d*\.xml)$/u.test(name),
  );
  const documentBytes = entries.get("word/document.xml");
  if (!documentBytes) {
    throw new Error("不是有效的 .docx：缺少 word/document.xml");
  }
  const sections: string[] = [];
  const parts: string[] = ["正文"];
  sections.push(extractParagraphTexts(documentBytes.toString("utf8")).join("\n"));

  const headerNames = [...entries.keys()].filter((name) => /^word\/header\d*\.xml$/u.test(name)).sort();
  const footerNames = [...entries.keys()].filter((name) => /^word\/footer\d*\.xml$/u.test(name)).sort();
  const headerLines = headerNames.flatMap((name) =>
    extractParagraphTexts((entries.get(name) ?? Buffer.alloc(0)).toString("utf8")),
  );
  if (headerLines.length > 0) {
    sections.push(["== 页眉 ==", ...headerLines].join("\n"));
    parts.push("页眉");
  }
  const footerLines = footerNames.flatMap((name) =>
    extractParagraphTexts((entries.get(name) ?? Buffer.alloc(0)).toString("utf8")),
  );
  if (footerLines.length > 0) {
    sections.push(["== 页脚 ==", ...footerLines].join("\n"));
    parts.push("页脚");
  }
  return { text: sections.join("\n\n"), parts };
}

/* ── 术语白名单（与 KnowledgeCheck 同一个缓存文件） ─────────────────── */

function loadTerminologyWhitelist(dir: string): Set<string> | null {
  const file = join(dir, "terminology.json");
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as {
      items?: Array<{ term?: string; aliases?: string[] }>;
    };
    const words = new Set<string>();
    for (const item of raw.items ?? []) {
      if (item.term) words.add(item.term.trim().toLowerCase());
      for (const alias of item.aliases ?? []) {
        if (alias) words.add(String(alias).trim().toLowerCase());
      }
    }
    return words;
  } catch {
    return null;
  }
}

/* ── 确定性规则 ─────────────────────────────────────────────────── */

type Severity = "error" | "warning" | "info";

interface RawHit {
  ruleCode: string;
  severity: Severity;
  offset: number;
  length: number;
  suggestion: string | null;
  description: string;
}

const CJK = "\\u4e00-\\u9fff";
const MAX_TYPO_PER_WORD = 3;

const UNIT_CASE_FIXES: Record<string, string> = {
  KW: "kW",
  kw: "kW",
  Kw: "kW",
  Mpa: "MPa",
  MPA: "MPa",
  mPa: "MPa",
  kgs: "kg",
  KGS: "kg",
};

const HALF_TO_FULL: Record<string, string> = {
  ",": "，",
  ";": "；",
  ":": "：",
  ".": "。",
  "!": "！",
  "?": "？",
};

function isCjk(char: string | undefined): boolean {
  return char !== undefined && /[\u4e00-\u9fff]/u.test(char);
}

interface ScanOutcome {
  hits: RawHit[];
  whitelistFiltered: number;
  typoTruncated: Map<string, number>;
}

function scanDeterministic(text: string, whitelist: Set<string> | null): ScanOutcome {
  const hits: RawHit[] = [];
  const typoTruncated = new Map<string, number>();
  let whitelistFiltered = 0;

  /* 1. 错别字表：先做重叠消解（长词优先），再过白名单，再按「同一错词最多 3 处」截断 */
  interface TypoCandidate {
    wrong: string;
    right: string;
    offset: number;
  }
  const candidates: TypoCandidate[] = [];
  for (const [wrong, right] of PROOFREAD_TYPO_DICTIONARY) {
    let from = 0;
    for (;;) {
      const found = text.indexOf(wrong, from);
      if (found < 0) break;
      candidates.push({ wrong, right, offset: found });
      from = found + wrong.length;
    }
  }
  candidates.sort((a, b) => a.offset - b.offset || b.wrong.length - a.wrong.length);
  let lastEnd = -1;
  const keptPerWord = new Map<string, number>();
  for (const candidate of candidates) {
    if (candidate.offset < lastEnd) continue;
    const length = candidate.wrong.length;
    // 白名单命中的词也占住区间（不让更短的错词在它内部再命中一次），只是不上报
    lastEnd = candidate.offset + length;
    if (whitelist && whitelist.has(candidate.wrong.toLowerCase())) {
      whitelistFiltered += 1;
      continue;
    }
    const already = keptPerWord.get(candidate.wrong) ?? 0;
    if (already >= MAX_TYPO_PER_WORD) {
      typoTruncated.set(candidate.wrong, (typoTruncated.get(candidate.wrong) ?? 0) + 1);
      continue;
    }
    keptPerWord.set(candidate.wrong, already + 1);
    hits.push({
      ruleCode: "错别字-001",
      severity: "error",
      offset: candidate.offset,
      length,
      suggestion: candidate.right,
      description: `错别字：按常见错别字表，「${candidate.wrong}」应为「${candidate.right}」`,
    });
  }

  /* 2. 连续重复标点 */
  const repeatRe = /([。，、；：？！])\1+/gu;
  for (const match of text.matchAll(repeatRe)) {
    const offset = match.index ?? 0;
    hits.push({
      ruleCode: "标点-001",
      severity: "error",
      offset,
      length: match[0].length,
      suggestion: match[1] ?? null,
      description: `连续重复标点：「${match[0]}」重复，保留一个「${match[1] ?? ""}」即可`,
    });
  }

  /* 3. 中文语境下的半角句读 */
  for (let index = 1; index < text.length; index += 1) {
    const char = text[index]!;
    const full = HALF_TO_FULL[char];
    if (!full) continue;
    const prev = text[index - 1];
    if (!isCjk(prev)) continue;
    const next = text[index + 1];
    // 句点只判「中文后接中文/行尾」，避免把版本号、小数、域名当成问题
    if (char === "." && next !== undefined && !isCjk(next) && !/[\s，。；：）】》”]/u.test(next)) continue;
    hits.push({
      ruleCode: "标点-002",
      severity: "warning",
      offset: index,
      length: 1,
      suggestion: full,
      description: `中文语境下用了半角标点「${char}」，应为全角「${full}」`,
    });
  }

  /* 4. 英文圆括号包裹中文 */
  const parenRe = new RegExp(`\\(([^()\\n]*[${CJK}][^()\\n]*)\\)`, "g");
  for (const match of text.matchAll(parenRe)) {
    const inner = match[1] ?? "";
    hits.push({
      ruleCode: "标点-003",
      severity: "warning",
      offset: match.index ?? 0,
      length: match[0].length,
      suggestion: `（${inner}）`,
      description: "中文内容用了英文圆括号，应为全角「（）」",
    });
  }

  /* 5. 全角标点前多出空格 */
  const spaceBeforeRe = /[ \t]+([，。、；：？！）】》])/gu;
  for (const match of text.matchAll(spaceBeforeRe)) {
    hits.push({
      ruleCode: "标点-004",
      severity: "warning",
      offset: match.index ?? 0,
      length: match[0].length,
      suggestion: match[1] ?? null,
      description: "全角标点前多了空格，应删除",
    });
  }

  /* 6. 单位符号大小写 */
  const unitRe = /(?<![A-Za-z])(KW|kw|Kw|Mpa|MPA|mPa|kgs|KGS)(?![A-Za-z])/gu;
  for (const match of text.matchAll(unitRe)) {
    const wrong = match[0];
    const right = UNIT_CASE_FIXES[wrong];
    if (!right) continue;
    hits.push({
      ruleCode: "单位-001",
      severity: "error",
      offset: match.index ?? 0,
      length: wrong.length,
      suggestion: right,
      description: `单位符号大小写不符：规范写法为「${right}」（不是「${wrong}」）`,
    });
  }

  /* 7. 全角字母与数字 */
  const fullWidthRe = /[Ａ-Ｚａ-ｚ０-９]+/gu;
  for (const match of text.matchAll(fullWidthRe)) {
    const converted = [...match[0]]
      .map((char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
      .join("");
    hits.push({
      ruleCode: "混排-001",
      severity: "error",
      offset: match.index ?? 0,
      length: match[0].length,
      suggestion: converted,
      description: "全角字母/数字应改为半角",
    });
  }

  // 8. 中文与英文单词之间的空格属于「排版偏好」而非硬缺陷（一份技术说明书轻易几百处），
  //    不进入确定性结果，避免把真正的错别字/标点问题淹没；需要时由语义层按公司模板判断。

  return { hits, whitelistFiltered, typoTruncated };
}

/** 统计 needle 在 text 中的总次数以及 `offset` 处是第几次出现（与 ReportReviewIssues 的 occurrence 口径一致）。 */
function occurrenceAt(text: string, needle: string, offset: number): { occurrence: number; occurrences: number } {
  let total = 0;
  let occurrence = 0;
  let from = 0;
  for (;;) {
    const found = text.indexOf(needle, from);
    if (found < 0) break;
    total += 1;
    if (found === offset && occurrence === 0) occurrence = total;
    from = found + 1;
  }
  return { occurrence: occurrence > 0 ? occurrence : 1, occurrences: total };
}

function finalizeIssues(text: string, hits: RawHit[]): ReportedReviewIssue[] {
  const sorted = [...hits].sort((a, b) => a.offset - b.offset || b.length - a.length);
  const seen = new Set<string>();
  const issues: ReportedReviewIssue[] = [];
  for (const hit of sorted) {
    const needle = text.slice(hit.offset, hit.offset + hit.length);
    if (needle.length === 0) continue;
    const key = `${hit.offset}:${hit.length}:${hit.ruleCode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { occurrence, occurrences } = occurrenceAt(text, needle, hit.offset);
    issues.push({
      code: hit.ruleCode,
      severity: hit.severity,
      quoted: needle,
      line: lineAt(text, hit.offset),
      startOffset: hit.offset,
      endOffset: hit.offset + hit.length,
      occurrences,
      matchedOccurrence: occurrence,
      matchKind: "exact",
      located: true,
      suggestion: hit.suggestion,
      message: hit.description,
    });
  }
  return issues;
}

/* ── 输入解析 ────────────────────────────────────────────────────── */

function resolveInput(input: ProofreadScanInput): {
  text: string;
  textPath: string | null;
  sourcePath: string | null;
  extractedParts: string[];
} {
  const filePath = input.file_path?.trim();
  if (filePath) {
    if (!existsSync(filePath)) {
      throw createCoreError(CoreErrorType.InvalidInput, `file_path 不存在：${filePath}`, {
        context: { filePath },
      });
    }
    const extension = extname(filePath).toLowerCase();
    let text: string;
    let extractedParts: string[] = ["正文"];
    if (extension === ".docx") {
      const extracted = extractDocxText(readFileSync(filePath));
      text = extracted.text;
      extractedParts = extracted.parts;
    } else if ([".txt", ".md", ".markdown"].includes(extension)) {
      text = readFileSync(filePath, "utf8");
    } else {
      throw createCoreError(
        CoreErrorType.InvalidInput,
        `ProofreadScan 的 file_path 只支持 .docx / .md / .txt（收到「${extension || "(无后缀)"}」）；其他格式请先用 parse_document 抽取正文再传 textFile。`,
        { context: { filePath, extension } },
      );
    }
    if (text.trim().length === 0) {
      throw createCoreError(CoreErrorType.InvalidInput, "文档里没有可扫描的正文文本（可能是扫描件或纯图片）。", {
        context: { filePath },
      });
    }
    return {
      text,
      textPath: persistReviewText(text, resolveKnowledgeDir()),
      sourcePath: input.sourcePath?.trim() || filePath,
      extractedParts,
    };
  }

  const textFile = input.textFile?.trim();
  if (textFile) {
    if (!existsSync(textFile)) {
      throw createCoreError(CoreErrorType.InvalidInput, `textFile 不存在：${textFile}`, {
        context: { textFile },
      });
    }
    return { text: readFileSync(textFile, "utf8"), textPath: textFile, sourcePath: input.sourcePath?.trim() || null, extractedParts: ["正文"] };
  }

  const text = input.text ?? "";
  if (text.length === 0) {
    throw createCoreError(CoreErrorType.InvalidInput, "缺少被审正文：请传 file_path、text 或 textFile。", {
      context: {},
    });
  }
  if (text.length > MAX_INLINE_TEXT_CHARS) {
    throw createCoreError(
      CoreErrorType.InvalidInput,
      `内联正文过长（${text.length} > ${MAX_INLINE_TEXT_CHARS} 字符）：请改用 file_path 或先把纯文本落盘再传 textFile。`,
      { context: { length: text.length, limit: MAX_INLINE_TEXT_CHARS } },
    );
  }
  return {
    text,
    textPath: persistReviewText(text, resolveKnowledgeDir()),
    sourcePath: input.sourcePath?.trim() || null,
    extractedParts: ["正文"],
  };
}

/* ── handler ─────────────────────────────────────────────────────── */

const proofreadScanHandler: ToolHandler = async (input) => {
  const parsed = ProofreadScanInputSchema.parse(input) as ProofreadScanInput;
  const { text, textPath, sourcePath, extractedParts } = resolveInput(parsed);

  const knowledgeDir = resolveKnowledgeDir();
  const whitelist = loadTerminologyWhitelist(knowledgeDir);
  const scan = scanDeterministic(text, whitelist);
  const issues = finalizeIssues(text, scan.hits);

  const summary = {
    total: issues.length,
    error: issues.filter((issue) => issue.severity === "error").length,
    warning: issues.filter((issue) => issue.severity === "warning").length,
    info: issues.filter((issue) => issue.severity === "info").length,
    unlocated: 0,
  };

  const notices: string[] = [];
  notices.push(
    `扫描范围：${extractedParts.join("、")}；确定性规则（错别字表、标点、单位大小写、全角字母数字）。语义问题（语法/术语用词/中英文空格/称谓与数值一致性）不在本工具内。`,
  );
  if (!whitelist) {
    notices.push(`术语白名单缓存不可读（${join(knowledgeDir, "terminology.json")}）：本次未做专业词过滤。`);
  } else if (scan.whitelistFiltered > 0) {
    notices.push(`术语白名单过滤了 ${scan.whitelistFiltered} 处候选词。`);
  }
  for (const [wrong, rest] of scan.typoTruncated) {
    notices.push(`「${wrong}」全文另有 ${rest} 处未逐条列出（同一错词最多列 ${MAX_TYPO_PER_WORD} 处）。`);
  }
  if (summary.total === 0) {
    notices.push("未发现确定性校对问题（只代表上述规则无命中，不代表文档没有语义问题）。");
  }
  if (!textPath) {
    notices.push("正文快照未落盘（超过 2MB 上限）：问题条可读但无法点击定位。");
  }

  const output: ProofreadScanOutput = {
    action: "issues",
    stale: false,
    textPath,
    sourcePath,
    issues,
    summary,
    notice: notices.join(" "),
  };
  return ProofreadScanOutputSchema.parse(output);
};

const PROOFREAD_SCAN_DESCRIPTION = [
  "基础校对的确定性扫描器：一次调用完成错别字表（218 组）、连续/半角标点、单位大小写、全角字母数字扫描，并返回可直接点击定位的审查结果卡片。",
  "",
  "用法（基础校对技能优先走它，不要自己逐条比对 references 里的词表）：",
  "  1. 对 .docx 直接传 file_path（工具自己解包正文与页眉页脚，不必先调 parse_document）；纯文本传 file_path/text/textFile。",
  "  2. 工具只报确定性命中（已按术语白名单过滤）；语法、术语用词、中英文空格、称谓与数值一致性等语义问题，由你在需要时另行用 ReportReviewIssues 补充。",
  "  3. 结论按返回的 summary（error/warning/info 计数）转述，不要改写或编造条目；同一错词超过 3 处只在 notice 里汇总。",
].join("\n");

export const proofreadScanToolEntry: ToolEntry = {
  capability:
    "Deterministically scan a document for typos, punctuation, unit case and CJK/Latin spacing issues, returning located review issues for the review result card",
  metadata: {
    name: PROOFREAD_SCAN_TOOL_NAME,
    description: PROOFREAD_SCAN_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 30000,
    maxOutputBytes: 512 * 1024,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: proofreadScanHandler,
  inputSchema: ProofreadScanInputJsonSchema,
  outputSchema: ProofreadScanOutputJsonSchema,
  runtimeInputSchema: ProofreadScanInputSchema,
  runtimeOutputSchema: ProofreadScanOutputSchema,
  permission: {
    permission: "read",
    reason: "ProofreadScan 只读取用户指定的文档与本地术语白名单并做确定性扫描，不联网、不写工作区",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: 64 * 1024,
    maxModelBytes: 256 * 1024,
    strategy: "artifact",
    preview: { maxBytes: 8 * 1024, direction: "head" },
    artifact: { enabled: true, retention: "session" },
  },
  timeout: { defaultMs: 30000, maxMs: 60000, allowCallOverride: false },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "ProofreadScan was cancelled before it returned results",
  },
  trace: {
    required: true,
    propagateToAdapters: false,
    recordInput: "summary",
    recordOutput: "summary",
  },
  formatModelContent: (output: unknown): string => {
    const result = output as ProofreadScanOutput;
    const lines = [
      `确定性校对：共 ${result.summary.total} 条 — error ${result.summary.error}，warning ${result.summary.warning}，info ${result.summary.info}`,
    ];
    for (const issue of result.issues.slice(0, 80)) {
      const position = `第${issue.line}行${issue.occurrences > 1 ? `（第 ${issue.matchedOccurrence}/${issue.occurrences} 处）` : ""}`;
      lines.push(
        `- [${issue.severity}] ${issue.code} ${position} 「${issue.quoted}」 ${issue.message}` +
          `${issue.suggestion ? ` → ${issue.suggestion}` : ""}`,
      );
    }
    if (result.issues.length > 80) {
      lines.push(`…另有 ${result.issues.length - 80} 条（详见结构化结果）`);
    }
    if (result.notice) lines.push(`注意：${result.notice}`);
    if (result.textPath) lines.push(`正文快照：${result.textPath}`);
    return lines.join("\n");
  },
};
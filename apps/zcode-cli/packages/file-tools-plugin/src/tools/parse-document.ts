/**
 * parse_document 工具：Office/PDF → 规范文本产物（@firecrawl/anydoc，napi 原生，随安装包分发）。
 *
 * 规范文本写入用户数据目录的 extracted-text/ 下，路径由源文件哈希 + parser + 版本决定；
 * 相同输入复用缓存，不重复解析。审查工具只接收 textPath（作为 textFile），保证行号与偏移一致。
 * 扫描件 PDF 由 anydoc 报 needsOcr —— 工具把它翻成给人/模型的执行指引（改用 ocr_scan）。
 */
import { existsSync, unlinkSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { z } from "zod";
import { assertReadableFile, wrapFileContent } from "@zcode/plugin-guard";
import {
  describeExtractedText,
  resolveExtractedTextArtifact,
  writeExtractedTextArtifact,
  type ExtractedTextArtifactRef,
  type ExtractedTextHeading,
} from "@zcode/shared/extracted-text";

import { loadAnydoc } from "../native.js";

export const PARSE_DOCUMENT_DESCRIPTION = [
  "Extract text from a local Office/PDF document (docx/doc/xlsx/xls/pptx/ppt/odt/rtf/csv/epub/pdf) with the bundled offline engine, write the raw text to a canonical artifact file, and return textPath, sourcePath, sha1, charCount, lineCount, headings, tableCount, parser and parserVersion.",
  "Short documents also return markdown wrapped in <file_content>; long documents return only a preview plus headings/line numbers so they do not flood the context — read textPath by line ranges when needed.",
  "Review tools (KnowledgeCheck / ReportReviewIssues) must reuse the returned textPath as textFile; do not rewrite the extracted text.",
  "Tables are preserved. For scanned/image-only PDFs it reports that OCR is needed: call ocr_scan (it also returns a canonical textPath).",
].join(" ");

/** 纯文本后缀直读：比 anydoc 快，且这些格式它未必更好。 */
const PLAIN_TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".json",
  ".log",
  ".yml",
  ".yaml",
  ".html",
  ".htm",
  ".xml",
]);

/** 短于该阈值返回内联 markdown，长文只给预览 + 目录，避免整篇文档反复灌进模型上下文。 */
const INLINE_MARKDOWN_MAX_CHARS = 6000;
const PREVIEW_MAX_CHARS = 1200;
/** 与 file-tools-plugin/package.json 的 @firecrawl/anydoc 版本保持一致；升级依赖时同步更新，旧缓存自动失效。 */
const ANYDOC_PARSER_VERSION = "0.2.4";
const PLAIN_TEXT_PARSER_VERSION = "1";

export const parseDocumentInputSchema = z.object({
  file_path: z
    .string()
    .min(1)
    .describe("Absolute path to the document to parse. Use the returned textPath as textFile for review tools."),
});

interface ParseDocumentOutput {
  /** 短文档内联返回（<file_content> 包裹）；长文档不返回，避免上下文膨胀 */
  markdown?: string;
  /** 长文档前 N 字符预览（<file_content> 包裹） */
  preview?: string;
  /** 规范文本文件绝对路径：后续审查工具直接作为 textFile 传入 */
  textPath: string;
  sourcePath: string;
  sha1: string;
  charCount: number;
  lineCount: number;
  headings: ExtractedTextHeading[];
  tableCount: number;
  parser: "anydoc" | "plain-text";
  parserVersion: string;
  cacheHit: boolean;
  note?: string;
}

function needsOcrMessage(error: unknown): string | null {
  if (error && typeof error === "object" && (error as { code?: unknown }).code === "needsOcr") {
    const pages = (error as { pages?: unknown }).pages;
    const pageText = Array.isArray(pages) ? `（需要 OCR 的页：${pages.join(", ")}）` : "";
    return `该 PDF 是扫描件/无文本层${pageText}，请改用 ocr_scan 抽取文字（它同样返回规范 textPath）；也可用 Read 的 pages 模式直接把页面当图片读给模型。`;
  }
  return null;
}

function buildOutput(input: {
  text: string;
  ref: ExtractedTextArtifactRef;
  sourcePath: string;
  parser: "anydoc" | "plain-text";
  parserVersion: string;
  cacheHit: boolean;
}): ParseDocumentOutput {
  const meta = describeExtractedText(input.text);
  const output: ParseDocumentOutput = {
    textPath: input.ref.textPath,
    sourcePath: input.sourcePath,
    sha1: input.ref.sha1,
    charCount: meta.charCount,
    lineCount: meta.lineCount,
    headings: meta.headings,
    tableCount: meta.tableCount,
    parser: input.parser,
    parserVersion: input.parserVersion,
    cacheHit: input.cacheHit,
    note: "后续 KnowledgeCheck / ReportReviewIssues 请直接传 textPath 作为 textFile，不要改写抽取文本；若文档包含标准引用（如 GB、DL、NB 等），必须立即调用 KnowledgeCheck(action=\"standards\", textFile=textPath, sourcePath=sourcePath) 核对。",
  };
  if (input.text.length <= INLINE_MARKDOWN_MAX_CHARS) {
    output.markdown = wrapFileContent(input.text);
  } else {
    output.preview = wrapFileContent(input.text.slice(0, PREVIEW_MAX_CHARS));
    output.note =
      "正文较长，只返回预览与标题行号；后续审查工具请直接传 textPath 作为 textFile，需要阅读全文时按 headings 的行号用 Read 分段读取；若文档包含标准引用（如 GB、DL、NB 等），必须立即调用 KnowledgeCheck(action=\"standards\", textFile=textPath, sourcePath=sourcePath) 核对。";
  }
  return output;
}

export async function parseDocument(
  input: z.infer<typeof parseDocumentInputSchema>,
): Promise<ParseDocumentOutput> {
  assertReadableFile(input.file_path);
  const extension = extname(input.file_path).toLowerCase();
  const bytes = await readFile(input.file_path);

  if (PLAIN_TEXT_EXTENSIONS.has(extension)) {
    const parser = "plain-text" as const;
    const parserVersion = PLAIN_TEXT_PARSER_VERSION;
    const ref = resolveExtractedTextArtifact({ sourceBytes: bytes, parser, parserVersion });
    const text = bytes.toString("utf-8");
    const written = writeExtractedTextArtifact({ ref, text });
    return buildOutput({
      text,
      ref,
      sourcePath: input.file_path,
      parser,
      parserVersion,
      cacheHit: written.cacheHit,
    });
  }

  const parser = "anydoc" as const;
  const parserVersion = ANYDOC_PARSER_VERSION;
  const ref = resolveExtractedTextArtifact({ sourceBytes: bytes, parser, parserVersion });
  if (existsSync(ref.textPath)) {
    try {
      const cached = await readFile(ref.textPath, "utf8");
      if (cached.trim().length > 0) {
        return buildOutput({
          text: cached,
          ref,
          sourcePath: input.file_path,
          parser,
          parserVersion,
          cacheHit: true,
        });
      }
    } catch {
      /* 缓存不可读时重新解析并覆盖重建 */
    }
    try {
      unlinkSync(ref.textPath);
    } catch {
      /* ignore */
    }
  }

  let text: string;
  try {
    const anydoc = loadAnydoc();
    text = await anydoc.toMarkdownBytes(new Uint8Array(bytes));
  } catch (error) {
    const ocrGuide = needsOcrMessage(error);
    if (ocrGuide) {
      throw Object.assign(new Error(ocrGuide), { code: "NEEDS_OCR" });
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/unknown|unsupported|format|识别/i.test(message)) {
      throw new Error(
        `暂不支持解析「${extension || "(无后缀)"}」格式的文件（支持 pdf/office/纯文本），请转成 pdf 或 md 后重试。`,
      );
    }
    throw new Error(`解析失败：${message}`);
  }

  if (text.trim().length === 0) {
    throw Object.assign(
      new Error("解析结果为空：可能是扫描件或纯图片内容，请改用 ocr_scan。"),
      { code: "NEEDS_OCR" },
    );
  }

  const written = writeExtractedTextArtifact({ ref, text });
  return buildOutput({
    text,
    ref,
    sourcePath: input.file_path,
    parser,
    parserVersion,
    cacheHit: written.cacheHit,
  });
}

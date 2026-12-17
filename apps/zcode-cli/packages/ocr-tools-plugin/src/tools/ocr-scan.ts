/**
 * ocr_scan 工具：图片 / 扫描件 PDF → 文本。
 *
 * 推理与栅格化在 office-engines Python（office_skill_lib.ocr，PP-OCR ONNX 最小管线）。
 * 本文件只做入参校验与结果包装，对外契约与历史版本一致。
 * 见 docs/已完成/已完成-OCR栈轻量化方案.md。
 */
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { z } from "zod";
import { assertReadableFile, wrapFileContent } from "@zcode/plugin-guard";
import {
  describeExtractedText,
  resolveExtractedTextArtifact,
  writeExtractedTextArtifact,
  type ExtractedTextHeading,
} from "@zcode/shared/extracted-text";

import { EngineUnavailableError, runOcrCli } from "../ocr-python.js";

export const OCR_SCAN_DESCRIPTION = [
  "Recognize text from a local image or scanned PDF with the bundled offline OCR engine (PP-OCR, Chinese+English).",
  "Use it when Read on a PDF/page yields no text layer or garbage, when the user attaches a scan/photo/screenshot,",
  "or when parse_document reports the PDF needs OCR. Writes the raw OCR text to a canonical text artifact and returns textPath/sourcePath/sha1/charCount/lineCount/headings, plus an average confidence.",
  "Short text is returned inline wrapped in <file_content>; long text returns only a preview — pass textPath as textFile to KnowledgeCheck / ReportReviewIssues.",
  "If confidence is low, Read the image yourself (Read with the image path) to verify visually.",
].join(" ");

export const ocrScanInputSchema = z.object({
  file_path: z.string().min(1).describe("Absolute path to an image (png/jpg/bmp/tiff/webp) or a PDF file."),
  max_pages: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Max PDF pages to OCR (default 20; the first N pages)."),
});

interface OcrScanOutput {
  status: "success" | "failed";
  /** 短正文内联返回（<file_content> 包裹）；长文仅返回 preview */
  text?: string;
  preview?: string;
  confidence: number;
  pages: number;
  note?: string;
  /** 规范文本文件绝对路径：后续审查工具直接作为 textFile 传入 */
  textPath?: string;
  sourcePath?: string;
  sha1?: string;
  charCount?: number;
  lineCount?: number;
  headings?: ExtractedTextHeading[];
  tableCount?: number;
  parser?: "ocr";
  parserVersion?: string;
  cacheHit?: boolean;
}

const INLINE_TEXT_MAX_CHARS = 6000;
const PREVIEW_MAX_CHARS = 1200;

async function buildOcrSuccess(input: {
  filePath: string;
  rawText: string;
  confidence: number;
  pages: number;
  maxPages: number;
  note?: string;
}): Promise<OcrScanOutput> {
  const bytes = await readFile(input.filePath);
  const parser = "ocr" as const;
  const parserVersion = `ppocr-1-max${input.maxPages}`;
  const ref = resolveExtractedTextArtifact({ sourceBytes: bytes, parser, parserVersion });
  const written = writeExtractedTextArtifact({ ref, text: input.rawText });
  const meta = describeExtractedText(input.rawText);
  const output: OcrScanOutput = {
    status: "success",
    confidence: input.confidence,
    pages: input.pages,
    textPath: ref.textPath,
    sourcePath: input.filePath,
    sha1: ref.sha1,
    charCount: meta.charCount,
    lineCount: meta.lineCount,
    headings: meta.headings,
    tableCount: meta.tableCount,
    parser,
    parserVersion,
    cacheHit: written.cacheHit,
    ...(input.note ? { note: input.note } : {}),
  };
  if (input.rawText.length <= INLINE_TEXT_MAX_CHARS) {
    output.text = wrapFileContent(input.rawText);
  } else {
    output.preview = wrapFileContent(input.rawText.slice(0, PREVIEW_MAX_CHARS));
    output.note = `正文较长，只返回预览；后续审查工具请直接传 textPath 作为 textFile。${input.note ? ` ${input.note}` : ""}`;
  }
  if (!output.note) output.note = "后续审查工具请直接传 textPath 作为 textFile，不要改写抽取文本。";
  return output;
}

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp"]);
const PDF_EXT = ".pdf";

function isImage(path: string): boolean {
  return IMAGE_EXT.has(extname(path).toLowerCase());
}

function isPdf(path: string): boolean {
  return extname(path).toLowerCase() === PDF_EXT;
}

export async function ocrScan(input: z.infer<typeof ocrScanInputSchema>): Promise<OcrScanOutput> {
  const extension = extname(input.file_path).toLowerCase();
  if (!isImage(input.file_path) && !isPdf(input.file_path)) {
    return {
      status: "failed",
      text: "",
      confidence: 0,
      pages: 0,
      note: `不支持 OCR 的文件类型「${extension || "(无后缀)"}；支持 png/jpg/jpeg/bmp/tif/tiff/webp/pdf`,
    };
  }
  assertReadableFile(input.file_path);

  try {
    if (isPdf(input.file_path)) {
      const result = await runOcrCli([
        "pdf",
        input.file_path,
        "--max-pages",
        String(input.max_pages ?? 20),
      ]);
      if (result.status !== "success") {
        return {
          status: "failed",
          text: "",
          confidence: 0,
          pages: 0,
          note: result.message ?? result.error ?? "OCR 失败",
        };
      }
      return await buildOcrSuccess({
        filePath: input.file_path,
        rawText: String(result.text ?? ""),
        confidence: Number(result.confidence ?? 0),
        pages: Number(result.pages ?? 0),
        maxPages: input.max_pages ?? 20,
        ...(result.note ? { note: String(result.note) } : {}),
      });
    }

    const result = await runOcrCli(["image", input.file_path]);
    if (result.status !== "success") {
      return {
        status: "failed",
        text: "",
        confidence: 0,
        pages: 0,
        note: result.message ?? result.error ?? "OCR 失败",
      };
    }
    return await buildOcrSuccess({
      filePath: input.file_path,
      rawText: String(result.text ?? "").trim(),
      confidence: Number(result.confidence ?? 0),
      pages: 1,
      maxPages: 1,
    });
  } catch (error) {
    if (error instanceof EngineUnavailableError) {
      return {
        status: "failed",
        text: "",
        confidence: 0,
        pages: 0,
        note: error.message,
      };
    }
    throw error;
  }
}

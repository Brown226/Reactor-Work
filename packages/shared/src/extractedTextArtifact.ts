/**
 * 规范抽取文本产物：parse_document / ocr_scan 把正文写入用户数据目录，
 * 审查工具只消费同一份 textPath，保证行号与字符偏移一致。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { USER_DATA_DIR_NAME } from "./user-data-dir.js";

export const EXTRACTED_TEXT_DIR_NAME = "extracted-text";
const EXTRACTED_TEXT_MAX_FILES = 500;
const EXTRACTED_TEXT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface ExtractedTextHeading {
  level: number;
  text: string;
  /** 1-based 行号，便于 Read 按行分段阅读 */
  line: number;
}

export interface ExtractedTextArtifactRef {
  textPath: string;
  sha1: string;
}

export interface ExtractedTextMeta {
  charCount: number;
  lineCount: number;
  headings: ExtractedTextHeading[];
  tableCount: number;
}

/** 与 core `resolveKnowledgeDir` 同口径：`<用户数据目录>/knowledge`，测试可用环境变量覆盖。 */
export function resolveKnowledgeCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["REACTOR_KNOWLEDGE_DIR"]?.trim();
  if (override) return override;
  return join(homedir(), USER_DATA_DIR_NAME, "knowledge");
}

/** 产物路径由源文件哈希 + 解析器/版本决定：同文件同解析器直接复用，不重复解析。 */
export function resolveExtractedTextArtifact(input: {
  sourceBytes: Uint8Array;
  parser: string;
  parserVersion: string;
  env?: NodeJS.ProcessEnv;
}): ExtractedTextArtifactRef {
  const source = Buffer.from(input.sourceBytes);
  const sha1 = createHash("sha1").update(source).digest("hex");
  const key = createHash("sha1")
    .update(`${sha1}|${input.parser}|${input.parserVersion}`)
    .digest("hex")
    .slice(0, 20);
  return {
    textPath: join(resolveKnowledgeCacheDir(input.env), EXTRACTED_TEXT_DIR_NAME, `${key}.md`),
    sha1,
  };
}

/** 统计正文元信息；标题按 GFM/ATX 行解析，表格按分隔行计数，忽略代码块。 */
export function describeExtractedText(text: string): ExtractedTextMeta {
  const lines = text.length > 0 ? text.split(/\r?\n/) : [];
  const headings: ExtractedTextHeading[] = [];
  let tableCount = 0;
  let inFence = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      headings.push({
        level: heading[1]?.length ?? 1,
        text: (heading[2] ?? "").replace(/#+\s*$/, "").trim(),
        line: index + 1,
      });
    }
    if (/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)) tableCount += 1;
  }
  return { charCount: text.length, lineCount: lines.length, headings, tableCount };
}

function pruneExtractedTextArtifacts(dir: string): void {
  try {
    const now = Date.now();
    const entries = readdirSync(dir)
      .filter((name) => name.endsWith(".md"))
      .map((name) => {
        const full = join(dir, name);
        try {
          return { full, mtimeMs: statSync(full).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((entry): entry is { full: string; mtimeMs: number } => entry !== null)
      .sort((left, right) => right.mtimeMs - left.mtimeMs);
    let kept = 0;
    for (const entry of entries) {
      const expired = entry.mtimeMs > 0 && now - entry.mtimeMs > EXTRACTED_TEXT_MAX_AGE_MS;
      if (expired || kept >= EXTRACTED_TEXT_MAX_FILES) {
        try {
          unlinkSync(entry.full);
        } catch {
          /* 清理失败不影响本次落盘 */
        }
        continue;
      }
      kept += 1;
    }
  } catch {
    /* 目录不可读时忽略清理 */
  }
}

/** 写入规范文本产物（原子写 + 清理旧文件）；已存在同 key 文件时复用。 */
export function writeExtractedTextArtifact(input: {
  ref: ExtractedTextArtifactRef;
  text: string;
}): { cacheHit: boolean } {
  const dir = dirname(input.ref.textPath);
  mkdirSync(dir, { recursive: true });
  if (existsSync(input.ref.textPath)) return { cacheHit: true };
  const temporary = `${input.ref.textPath}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, input.text, "utf8");
    renameSync(temporary, input.ref.textPath);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      /* ignore */
    }
    throw new Error(`无法写入规范文本文件：${error instanceof Error ? error.message : String(error)}`);
  }
  pruneExtractedTextArtifacts(dir);
  return { cacheHit: false };
}

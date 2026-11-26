// ============================================================
// Skill 正文读取与请求匹配：启动 adapter 与实时目录端口共用。
// 单独成文件是为了让 live/ 不必回头导入 index.ts（index 会导出 live 的工厂）。
// ============================================================

import { open, readFile, stat } from "node:fs/promises";
import type { SkillContent, SkillMetadata, SkillOperationOptions, SkillRoot } from "@zcode/contracts";
import { scanSkillFilesUnderRoot } from "./scan.js";

export const DEFAULT_MAX_SKILL_BYTES = 100_000;

export function matchesSkillRequest(skill: SkillMetadata, requestName: string): boolean {
  return skill.name === requestName || skill.qualifiedName === requestName;
}

/** 扫描一个 skill 根的 SKILL.md；实时目录与启动发现共用同一套过滤规则。 */
export async function scanSkillRoot(root: {
  path: string;
  source: SkillRoot["source"];
}): Promise<string[]> {
  return await scanSkillFilesUnderRoot(root.path, {
    followSymbolicLinks: root.source !== "plugin",
    stopAtSkill: root.source === "plugin",
  });
}

/** 读命中项的正文；实时目录的端口与启动 adapter 共用同一份截断规则。 */
export async function readSkillContent(
  metadata: SkillMetadata,
  maxBytes = DEFAULT_MAX_SKILL_BYTES,
): Promise<SkillContent> {
  const info = await stat(metadata.path);
  const truncated = info.size > maxBytes;
  const buffer = truncated
    ? await readFirstBytes(metadata.path, maxBytes)
    : await readFile(metadata.path);
  const rawContent = buffer.toString("utf8");
  const content = stripFrontmatter(rawContent).trim();
  return {
    metadata,
    content,
    baseDirectory: metadata.directory,
    bytesRead: buffer.byteLength,
    sizeBytes: info.size,
    truncated,
  };
}

export function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

export function throwIfAborted(options: SkillOperationOptions | undefined): void {
  if (options?.signal?.aborted) {
    throw new Error("Skill operation cancelled");
  }
}

function stripFrontmatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/, "");
  if (!normalized.startsWith("---")) return content;
  const lines = normalized.split(/\r?\n/);
  const endIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (endIndex <= 0) return content;
  return lines.slice(endIndex + 1).join("\n");
}

async function readFirstBytes(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(Math.max(0, maxBytes));
    const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

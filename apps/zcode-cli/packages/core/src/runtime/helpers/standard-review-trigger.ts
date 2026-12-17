import { readFileSync } from "node:fs";
import { KNOWLEDGE_CHECK_TOOL_NAME } from "@zcode/contracts";
import { systemReminderAttachmentEntry } from "../../agent/message-history.js";
import { findStandardReferences } from "../../tool/handlers/knowledge-check.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "../methods/turn-loop-state.js";
import { commitTurnRequestEntries } from "../methods/turn-output-token-continuation.js";

export interface DocumentExtractionArtifact {
  textPath: string;
  sourcePath: string | null;
}

interface ToolResultLike {
  toolName: string;
  success: boolean;
  output?: unknown;
}

/** MCP 插件工具名带 marketplace/server 前缀，只认尾部真正的工具名。 */
export function isDocumentExtractionToolName(toolName: string): boolean {
  return /(?:^|__)(?:parse_document|ocr_scan)$/iu.test(toolName.trim());
}

/**
 * 从 parse_document / ocr_scan 的 MCP 结果里取规范正文路径。
 *
 * MCP 结果是 `{ content: [{ type: "text", text: JSON.stringify(payload) }] }`；测试或内部
 * 调用也可能直接给 payload/JSON 字符串，统一兼容，避免绑定单一传输形态。
 */
export function extractDocumentExtractionArtifact(
  output: unknown,
): DocumentExtractionArtifact | null {
  const candidates: unknown[] = [];
  if (typeof output === "string") {
    candidates.push(output);
  } else if (output && typeof output === "object") {
    const record = output as Record<string, unknown>;
    if (Array.isArray(record.content)) {
      for (const block of record.content) {
        if (
          block &&
          typeof block === "object" &&
          typeof (block as { text?: unknown }).text === "string"
        ) {
          candidates.push((block as { text: string }).text);
        }
      }
    }
    if (typeof record.text === "string") candidates.push(record.text);
    if (record.structuredContent && typeof record.structuredContent === "object") {
      candidates.push(record.structuredContent);
    }
  }

  for (const candidate of candidates) {
    let payload: unknown = candidate;
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (!trimmed.startsWith("{")) continue;
      try {
        payload = JSON.parse(trimmed) as unknown;
      } catch {
        continue;
      }
    }
    if (!payload || typeof payload !== "object") continue;
    const record = payload as Record<string, unknown>;
    if (typeof record.textPath !== "string" || record.textPath.trim().length === 0) continue;
    return {
      textPath: record.textPath.trim(),
      sourcePath:
        typeof record.sourcePath === "string" && record.sourcePath.trim().length > 0
          ? record.sourcePath.trim()
          : null,
    };
  }
  return null;
}

export function buildAutoStandardReviewReminder(input: {
  textPath: string;
  sourcePath: string | null;
  references: readonly { quoted: string }[];
}): string {
  const examples = [...new Set(input.references.map((item) => item.quoted).filter(Boolean))].slice(
    0,
    5,
  );
  const args: { action: "standards"; textFile: string; sourcePath?: string } = {
    action: "standards",
    textFile: input.textPath,
  };
  if (input.sourcePath) args.sourcePath = input.sourcePath;
  return [
    `检测到当前文档包含 ${input.references.length} 处标准引用${
      examples.length > 0 ? `（例如：${examples.join("、")}）` : ""
    }。`,
    `请立即调用 KnowledgeCheck 做确定性核对，参数：${JSON.stringify(args)}。`,
    "这是系统自动触发的核对步骤，不要跳过；把返回的已废止、未注年代号、编号不存在等问题纳入分析；若返回 stale=true，如实提示用户先同步标准库，不要臆测。",
  ].join("\n");
}

/**
 * 文档解析完成后，若正文含标准引用，自动给下一轮模型请求注入核对提醒。
 *
 * 真正触发时机绑定在 parse_document / ocr_scan 成功之后：用户照常上传文件、自然提问，
 * 不需要记得点按钮或手动要求「查标准」。同一轮同一 textPath 只提醒一次。
 */
export function maybeInjectAutoStandardReviewReminder(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  results: readonly ToolResultLike[],
): void {
  if (!runtime.registry.get(KNOWLEDGE_CHECK_TOOL_NAME)) return;
  if (state.toolDisallowlist?.includes(KNOWLEDGE_CHECK_TOOL_NAME)) return;

  for (const result of results) {
    if (!result.success || !isDocumentExtractionToolName(result.toolName)) continue;
    const artifact = extractDocumentExtractionArtifact(result.output);
    if (!artifact) continue;

    const seen = (state.autoStandardReviewTextPaths ??= new Set<string>());
    if (seen.has(artifact.textPath)) continue;
    seen.add(artifact.textPath);

    let text: string;
    try {
      text = readFileSync(artifact.textPath, "utf8");
    } catch {
      continue;
    }
    const references = findStandardReferences(text);
    if (references.length === 0) continue;

    const body = buildAutoStandardReviewReminder({
      textPath: artifact.textPath,
      sourcePath: artifact.sourcePath,
      references,
    });
    commitTurnRequestEntries(runtime, state.turnRequestState, [
      systemReminderAttachmentEntry("tool_hook_context", body),
    ]);
    runtime.logger?.debug("Auto standard review reminder injected", {
      event: "standard_review.auto_triggered",
      module: "core.runtime",
      referenceCount: references.length,
      sourcePath: artifact.sourcePath ?? undefined,
      textPath: artifact.textPath,
    });
  }
}
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildAutoStandardReviewReminder,
  extractDocumentExtractionArtifact,
  isDocumentExtractionToolName,
  maybeInjectAutoStandardReviewReminder,
} from "../src/runtime/helpers/standard-review-trigger.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";
import type { RegularTurnLoopState } from "../src/runtime/methods/turn-loop-state.js";

function mcpParseOutput(payload: Record<string, unknown>): unknown {
  return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

test("工具名：识别带插件前缀的 parse_document / ocr_scan", () => {
  assert.equal(
    isDocumentExtractionToolName("mcp__plugin_file-tools_file-tools__parse_document"),
    true,
  );
  assert.equal(isDocumentExtractionToolName("parse_document"), true);
  assert.equal(isDocumentExtractionToolName("mcp__plugin_ocr-tools__ocr_scan"), true);
  assert.equal(isDocumentExtractionToolName("Read"), false);
  assert.equal(isDocumentExtractionToolName("docx_patch"), false);
});

test("结果解析：兼容 MCP content 包装与裸 JSON 字符串", () => {
  const fromMcp = extractDocumentExtractionArtifact(
    mcpParseOutput({ textPath: "C:/tmp/a.md", sourcePath: "C:/docs/a.docx" }),
  );
  assert.deepEqual(fromMcp, { textPath: "C:/tmp/a.md", sourcePath: "C:/docs/a.docx" });

  const fromString = extractDocumentExtractionArtifact(
    JSON.stringify({ textPath: "C:/tmp/b.md" }),
  );
  assert.deepEqual(fromString, { textPath: "C:/tmp/b.md", sourcePath: null });
  assert.equal(extractDocumentExtractionArtifact({ content: [{ type: "text", text: "not json" }] }), null);
});

test("提醒文案：带标准示例与精确 KnowledgeCheck 参数", () => {
  const body = buildAutoStandardReviewReminder({
    textPath: "C:/tmp/a.md",
    sourcePath: "C:/docs/a.docx",
    references: [{ quoted: "GB 50116-2013" }, { quoted: "GB/T 8163-2018" }],
  });
  assert.match(body, /包含 2 处标准引用/);
  assert.match(body, /GB 50116-2013、GB\/T 8163-2018/);
  assert.match(body, /KnowledgeCheck/);
  assert.match(body, /"textFile":"C:\/tmp\/a.md"/);
  assert.match(body, /"sourcePath":"C:\/docs\/a\.docx"/);
  assert.match(body, /stale=true/);
});

test("自动触发：解析文档含标准引用时注入一次提醒，无引用不注入", () => {
  const dir = mkdtempSync(join(tmpdir(), "standard-trigger-"));
  try {
    const withStandard = join(dir, "with-standard.md");
    const withoutStandard = join(dir, "without-standard.md");
    writeFileSync(withStandard, "1.2 设计依据\n《火灾自动报警系统设计规范》GB 50116-2013。\n", "utf8");
    writeFileSync(withoutStandard, "这是一份普通的会议纪要，没有引用任何标准。\n", "utf8");

    const added: unknown[] = [];
    const runtime = {
      registry: { get: (name: string) => (name === "KnowledgeCheck" ? {} : undefined) },
      messageHistory: { addEntries: (entries: unknown[]) => added.push(...entries) },
    } as unknown as AgentRuntimeInternal;
    const state = {
      turnRequestState: { entries: [], outputTokenContinuationCount: 0 },
    } as unknown as RegularTurnLoopState;

    const makeResult = (textPath: string, sourcePath: string) => ({
      toolName: "mcp__plugin_file-tools_file-tools__parse_document",
      success: true,
      output: mcpParseOutput({ textPath, sourcePath }),
    });

    maybeInjectAutoStandardReviewReminder(runtime, state, [
      makeResult(withoutStandard, "C:/docs/plain.docx"),
    ]);
    assert.equal(state.turnRequestState.entries.length, 0, "无标准引用不应注入提醒");

    maybeInjectAutoStandardReviewReminder(runtime, state, [
      makeResult(withStandard, "C:/docs/review.docx"),
    ]);
    assert.equal(added.length, 1);
    assert.equal(state.turnRequestState.entries.length, 1);
    const entry = state.turnRequestState.entries[0] as {
      kind: string;
      content?: string;
      metadata?: { source?: string };
    };
    assert.equal(entry.kind, "attachment");
    assert.match(String(entry.content ?? ""), /KnowledgeCheck/);
    assert.match(String(entry.content ?? ""), /GB 50116-2013/);
    assert.equal(entry.metadata?.source, "tool_hook_context");

    // 同一轮重复解析同一文件不重复提醒。
    maybeInjectAutoStandardReviewReminder(runtime, state, [
      makeResult(withStandard, "C:/docs/review.docx"),
    ]);
    assert.equal(state.turnRequestState.entries.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
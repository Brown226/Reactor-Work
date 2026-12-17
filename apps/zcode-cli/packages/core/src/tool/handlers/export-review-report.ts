/**
 * ExportReviewReport —— 审查结论 → `.docx` / `.xlsx` 报告（工具入口）。
 *
 * 设计取舍：
 * - **报告是交付物，格式要稳定**，所以排版固定（docx：标题 + 元信息 + 总体评价 + 问题表 + 注释；
 *   xlsx：问题清单 + 摘要），不把版式交给模型。
 * - 但「格式稳定」指的是**结构**，版式必须由样式表决定 —— 早期版本只固定了结构，字体字号留在
 *   Word 默认值上，报告长得如何取决于读者装了哪个版本的 Word。样式表在 `src/report/docx-style.ts`，
 *   详见 `docs/已完成/已完成-文档产出-规范-v1.md`。
 * - **内容全部来自输入**，工具只做机械转换 —— 不解析、不改写、不补内容。
 * - 写入位置默认落在**被审文件同目录**：报告是给人拿去交付的，放在源文件旁边最容易找到；
 *   路径可由 `outputPath` 覆盖。
 * - docx 与 xlsx 的信息口径必须一致（措辞共用 `src/report/report-content.ts`）：收报告的人
 *   可能只看其中一种，不能让「结论状态」只存在于 xlsx。
 *
 * 实现拆在 `src/report/`：`report-content.ts`（措辞与元信息）、`docx-style.ts`（样式表）、
 * `report-docx.ts` / `report-xlsx.ts`（两个渲染器）。这里只保留入口、入参校验与写盘。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import {
  CoreErrorType,
  ExportReviewReportInputJsonSchema,
  ExportReviewReportInputSchema,
  ExportReviewReportOutputJsonSchema,
  ExportReviewReportOutputSchema,
  createCoreError,
  type ExportReviewReportInput,
  type ExportReviewReportOutput,
} from "@zcode/contracts";

import { buildDocxReport } from "../../report/report-docx.js";
import { buildXlsxReport } from "../../report/report-xlsx.js";
import { countBySeverity, resolveReportPath } from "../../report/report-content.js";

import type { ToolEntry, ToolHandler } from "../types.js";

// 纯函数与渲染器从 `src/report/` 引出：测试与调用方一直从本模块取，保持导出面不变。
export {
  CONCLUSION_LABEL,
  EXCEL_CELL_LIMIT,
  ISSUE_TABLE_HEADERS,
  OTHER_DIMENSION,
  REPORT_DISCLAIMER,
  SEVERITY_LABEL,
  basisMetaLines,
  countBySeverity,
  coverageDisclaimer,
  docxIssueParts,
  emptyIssuesStatement,
  groupIssuesByDimension,
  issueDimension,
  issueEvidenceText,
  issueLocationText,
  issuePriorityLabel,
  issueRowValues,
  problemStatsLine,
  reportAppendixLines,
  reportMetaRows,
  resolveReportPath,
  sanitizeReportText,
} from "../../report/report-content.js";
export { buildDocxReport } from "../../report/report-docx.js";
export { buildXlsxReport } from "../../report/report-xlsx.js";

function formatLocalTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

const exportReviewReportHandler: ToolHandler = async (input, context) => {
  const parsed = ExportReviewReportInputSchema.parse(input) as ExportReviewReportInput;
  if (parsed.issues.length > 5_000) {
    throw createCoreError(
      CoreErrorType.InvalidInput,
      "问题条数超过 5000：请分批导出（按章节/子目录拆成多份报告，或把 info 级条目移出问题表），不要合并成一份",
      { context: { issueCount: parsed.issues.length } },
    );
  }
  // 报告里的「审查日期」按用户本地时区展示，不能用 toISOString() 输出 UTC。
  const generatedAt = formatLocalTimestamp(new Date());
  const target = resolveReportPath(parsed, context.workingDirectory ?? process.cwd());
  const buffer =
    parsed.format === "docx"
      ? await buildDocxReport(parsed, generatedAt)
      : await buildXlsxReport(parsed, generatedAt);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, buffer);
  return {
    path: target,
    format: parsed.format,
    bytes: buffer.byteLength,
    issueCount: parsed.issues.length,
    bySeverity: countBySeverity(parsed.issues),
  } satisfies ExportReviewReportOutput;
};

const EXPORT_REVIEW_REPORT_DESCRIPTION = [
  "Export a review-findings report as .docx (delivery format) or .xlsx (issue details) into the workspace.",
  "Pass the issues you already produced — this tool only formats them, it does not re-analyse anything.",
  "Default output path is next to the reviewed file: <name>-审查报告-<timestamp>.<ext>.",
  "",
  "The .docx follows the 《报告审查意见》 layout: title (+ optional subtitle) → 基本信息表 → 一、总体评价 →",
  "二、三… per-dimension sections (each with a 3-column table: 序号 | 问题（含原文定位）| 处理建议) →",
  "附：数据核实清单 → 处理建议 → 附：审查方法与边界.",
  "",
  "Fields that drive the sections:",
  "- `title` / `subtitle`: 主标题固定写「报告审查意见」，副标题写「——《被审文档名（领域/部门）》」，与对标件一致.",
  "- `issues[].dimension` (optional): 审查维度 (e.g. 数据一致性 / 逻辑与结构 / 文字硬伤 / 体例与格式 / 内容完善).",
  "  If omitted, the tool derives it from the Chinese prefix of `code` (e.g. `数据一致性-001` → 数据一致性).",
  "  Keep the same prefix for issues in the same dimension — that is what groups them into one section.",
  "- `issues[].priority` (optional): inline tag such as 高 / 中 / 必改 / 应改; default is derived from severity",
  "  (error→高, warning→中, info→提示).",
  "- `summary`: 总体评价（优点、核心矛盾、一句话结论）.",
  "- `verificationChecklist`: 数据核实清单（需撰写人逐条核实的条目，渲染为 □ 列表）.",
  "- `closingAdvice`: 处理建议（修改的先后顺序，如「先核数、后改文」）.",
  "- `methodology`: 审查方法与边界（查了什么、哪些没查 / 查不了）— 放在附录小字区.",
  "- `scope`: 审查范围.",
  "",
  "You MUST state `conclusion` (passed / no_reference / partial / not_checked): when `issues` is empty the wording",
  "depends entirely on it — no_reference and not_checked must never read as \"no problems found\".",
  "Pass `coverage` (referenceCount / extractedChars / extractionStatus) and, for standards checks,",
  "`basis` from KnowledgeCheck (standardsStamp + uncoveredFamilies) so the report can prove which library version",
  "it was judged against and which standard systems the library does not cover.",
  "IMPORTANT: `basis.uncoveredFamilies` is a list of short standard-system short names only (e.g. [\"DL\",\"NB\"]),",
  "never a sentence or explanation. If the knowledge base is unavailable or you cannot give such a list, omit `basis`",
  "and describe the limitation in `methodology` instead.",
  "Keep `location` short (章节/页/行) and `quoted` verbatim — the report renders them as table columns and long",
  "cells make the table unreadable. `quoted` is optional: absence/structure/content findings have no snippet to quote,",
  "so leave it out and give `location` (the table prints the location instead).",
].join("\n");

export const exportReviewReportToolEntry: ToolEntry = {
  capability: "Render review findings into a .docx or .xlsx report file inside the workspace",
  metadata: {
    name: "ExportReviewReport",
    description: EXPORT_REVIEW_REPORT_DESCRIPTION,
    readOnly: false,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 60000,
    maxOutputBytes: 64 * 1024,
    sideEffectScope: "workspace",
    riskLevel: "medium",
    needsApproval: true,
  },
  handler: exportReviewReportHandler,
  inputSchema: ExportReviewReportInputJsonSchema,
  outputSchema: ExportReviewReportOutputJsonSchema,
  runtimeInputSchema: ExportReviewReportInputSchema,
  runtimeOutputSchema: ExportReviewReportOutputSchema,
  formatModelContent: (output: unknown): string => {
    const result = output as ExportReviewReportOutput;
    return [
      `报告已生成：${result.path}`,
      `格式 ${result.format}，${result.bytes} 字节；问题 ${result.issueCount} 条` +
        `（必须修改 ${result.bySeverity.error}／建议修改 ${result.bySeverity.warning}／提示 ${result.bySeverity.info}）`,
    ].join("\n");
  },  permission: {
    permission: "edit",
    reason: "ExportReviewReport writes a report file into the workspace",
    riskLevel: "medium",
    sideEffectScope: "workspace",
    needsApproval: true,
    patternSources: ["path"],
    alwaysAllowPatternSources: ["path"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: 64 * 1024,
    maxModelBytes: 16 * 1024,
    strategy: "truncate",
    preview: { maxBytes: 16 * 1024, direction: "head" },
  },
  timeout: { defaultMs: 60000, maxMs: 120000, allowCallOverride: false },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "ExportReviewReport was cancelled before the report was written",
  },
  trace: {
    required: true,
    propagateToAdapters: false,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

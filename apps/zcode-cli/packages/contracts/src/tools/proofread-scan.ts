/**
 * ProofreadScan —— 基础校对的**确定性扫描器**（文件审查板块）。
 *
 * 为什么要有它：错别字表（218 组）、标点、单位大小写、中英文混排这些规则本来就是确定性
 * 的，之前却写在 SKILL.md + references 里让模型肉眼逐句比对——长文档慢、易漏，而且每次
 * 都要把 10KB 规则读进上下文。这个工具把确定性部分一次算完，直接产出与
 * `ReportReviewIssues` 同形的结果（`action: "issues"` / `issues[]` / `textPath`），
 * 前端因此复用同一套审查卡片与「点击问题 → 原文高亮」。
 *
 * 输入三选一：`file_path`（.docx 直接解包正文与页眉页脚；.md/.txt 直读）或 `text` / `textFile`。
 * 工具只报**确定性**命中的问题；语法、术语用词、称谓与数值一致性属于语义层，不由它判断。
 */
import { z } from "zod";

import { toToolJsonSchema } from "./json-schema.js";
import { ReportReviewIssuesOutputSchema } from "./report-review-issues.js";

export const PROOFREAD_SCAN_TOOL_NAME = "ProofreadScan";

export const ProofreadScanInputSchema = z
  .object({
    file_path: z
      .string()
      .min(1)
      .optional()
      .describe(
        "被校对文件的绝对路径：支持 .docx（直接解包 word/document.xml 与页眉页脚，无需先调 parse_document）以及 .md/.txt 纯文本。与 text / textFile 三选一。",
      ),
    text: z
      .string()
      .optional()
      .describe("已抽取的纯文本（短正文）。与 file_path / textFile 三选一。"),
    textFile: z
      .string()
      .optional()
      .describe("已抽取的纯文本文件的绝对路径（长文档）。与 file_path / text 三选一。"),
    sourcePath: z
      .string()
      .optional()
      .describe("可选：正文来源文件的绝对路径（仅用于回显与报告标注）"),
  })
  .strict();

export type ProofreadScanInput = z.infer<typeof ProofreadScanInputSchema>;

export const ProofreadScanInputJsonSchema = toToolJsonSchema(ProofreadScanInputSchema);

/** 与 ReportReviewIssues 同形：前端复用同一套审查卡片与定位通道。 */
export const ProofreadScanOutputSchema = ReportReviewIssuesOutputSchema;

export type ProofreadScanOutput = z.infer<typeof ProofreadScanOutputSchema>;

export const ProofreadScanOutputJsonSchema = toToolJsonSchema(ProofreadScanOutputSchema);
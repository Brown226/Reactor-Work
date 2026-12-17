/**
 * ExportReviewReport 回归（`npx tsx --test packages/core/test/export-review-report.test.ts`）。
 *
 * 这里**真的生成文件**再验结构，因为报告的两个失败模式都不是类型能挡住的：
 *  ① Excel/Word 对非法字符（控制字符）与超长单元格是"写坏了才算"——生成时不报错，打开才说文件损坏；
 *  ② 默认输出路径派生错（例如把扩展名也算进 stem）会静默写出 `xx.docx-审查报告.docx`。
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { readZipEntries } from "@zcode/shared/testing/zipEntries";

import {
  basisMetaLines,
  buildDocxReport,
  buildXlsxReport,
  countBySeverity,
  coverageDisclaimer,
  emptyIssuesStatement,
  exportReviewReportToolEntry,
  resolveReportPath,
  sanitizeReportText,
} from "../src/tool/handlers/export-review-report.js";
import type { ExportReviewReportInput } from "@zcode/contracts";

/** 用共享的最小 ZIP 读取器解包测试产物，替代缺失的 adm-zip 依赖。 */
function readZipText(buffer: Buffer | Uint8Array, name: string): string {
  const entry = readZipEntries(Buffer.from(buffer), (entryName) => entryName === name).get(name);
  assert.ok(entry, `缺少 zip 条目：${name}`);
  return entry.toString("utf8");
}
function zipEntryNames(buffer: Buffer | Uint8Array): string[] {
  return [...readZipEntries(Buffer.from(buffer), () => true).keys()];
}

const ISSUES: ExportReviewReportInput["issues"] = [
  {
    severity: "error",
    code: "标准引用-001",
    quoted: "GB/T 9123-2010",
    message: "已废止（钢制管法兰盖）；库中现行版本：GB/T 9124.1-2019",
    suggestion: "GB/T 9124.1-2019（钢制管法兰第1部分：PN系列）",
    line: 43,
  },
  {
    severity: "warning",
    code: "标准引用-002",
    quoted: "GB 12238",
    message: "引用未注年代号，库中同编号有 2 个条目，现行为 GB/T 12238-2008",
    line: 22,
  },
  { severity: "info", code: "标准引用-003", quoted: "GB 12955-2024", message: "即将实施" },
];

const BASE: ExportReviewReportInput = {
  format: "docx",
  title: "循环水处理系统工艺设计说明",
  issues: ISSUES,
  conclusion: "passed",
  scope: "正文 + 表格；未含图纸",
  summary: "共 3 条问题，其中 1 条必须修改。",
};

test("空问题表：三种真相必须分开措辞，不能一句「未发现问题」覆盖（P0-2）", () => {
  const withCoverage = (overrides: Partial<ExportReviewReportInput>): ExportReviewReportInput => ({
    ...BASE,
    issues: [],
    ...overrides,
  });
  const passed = emptyIssuesStatement(withCoverage({ conclusion: "passed", coverage: { referenceCount: 18 } }));
  assert.match(passed, /未发现问题/);
  assert.match(passed, /18 条/, "查了且通过要写清核对了几条引用");
  const none = emptyIssuesStatement(
    withCoverage({ conclusion: "no_reference", coverage: { referenceCount: 0 } }),
  );
  assert.match(none, /未检出/);
  assert.ok(!/未发现问题/.test(none), "没有引用不等于没有问题");
  assert.match(none, /0 条引用/);
  const unchecked = emptyIssuesStatement(
    withCoverage({ conclusion: "not_checked", coverage: { extractionStatus: "failed" } }),
  );
  assert.match(unchecked, /未完成/);
  assert.ok(!/未发现问题/.test(unchecked));
  const partial = emptyIssuesStatement(withCoverage({ conclusion: "partial" }));
  assert.match(partial, /仅覆盖部分范围/);
});

test("依据快照：库版本与覆盖缺口必须写进报告（P1-1/P1-2）", async () => {
  const input: ExportReviewReportInput = {
    ...BASE,
    conclusion: "passed",
    coverage: { referenceCount: 18 },
    basis: {
      standardsStamp: {
        maxUpdatedAt: "2026-09-22T14:25:38.502Z",
        fetchedAt: "2026-09-23T01:40:54.766Z",
        count: 13445,
      },
      ruleLibraries: ["消防类审点库"],
      uncoveredFamilies: ["DL", "NB"],
    },
  };
  const lines = basisMetaLines(input);
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /标准库快照/);
  assert.match(lines[0]!, /13445/);
  assert.match(lines[0]!, /2026-09-22/);
  const disclaimer = coverageDisclaimer(input);
  assert.ok(disclaimer !== null);
  assert.match(disclaimer!, /数据边界/);
  assert.match(disclaimer!, /DL/);
  assert.equal(coverageDisclaimer({ ...BASE, conclusion: "passed", basis: { uncoveredFamilies: [] } }), null);
  // 知识库不可用时若把整句塞进 uncoveredFamilies，应输出通顺的直述句，而不是「未覆盖 … 等标准体系」病句。
  const sentenceNote = coverageDisclaimer({
    ...BASE,
    conclusion: "passed",
    basis: { uncoveredFamilies: ["标准库缓存不可用，未完成标准版本时效性核对"] },
  });
  assert.equal(sentenceNote, "数据边界：标准库缓存不可用，未完成标准版本时效性核对。");
  assert.equal(basisMetaLines({ ...BASE, conclusion: "passed" }).length, 0);

  // docx 与 xlsx 都要带上这些信息：判定的可追溯性不能只在一种格式里有。
  const dir = mkdtempSync(join(tmpdir(), "review-basis-"));
  try {
    const docxPath = join(dir, "r.docx");
    await writeFile(docxPath, await buildDocxReport(input, "2026-09-23 10:00:00"));
    const documentXml = readZipText(readFileSync(docxPath), "word/document.xml");
    assert.match(documentXml, /标准库快照/);
    assert.match(documentXml, /数据边界/);

    const xlsxPath = join(dir, "r.xlsx");
    await writeFile(xlsxPath, await buildXlsxReport(input, "2026-09-23 10:00:00"));
    const xlsxBuffer = readFileSync(xlsxPath);
    // ExcelJS 把字符串统一放 sharedStrings.xml，工作表 XML 里只有引用索引。
    const shared = readZipText(xlsxBuffer, "xl/sharedStrings.xml");
    assert.match(shared, /结论状态/);
    assert.match(shared, /已核对，未发现问题/);
    assert.match(shared, /数据边界/);
    assert.match(shared, /标准库快照/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("净化：控制字符必须去掉、超长必须截断（否则 Office 打开报文件损坏）", () => {
  assert.equal(sanitizeReportText("正常\u0000文本\u0007"), "正常文本");
  assert.equal(sanitizeReportText("保留\t制表\n换行"), "保留\t制表\n换行");
  const long = "字".repeat(50);
  const clipped = sanitizeReportText(long, 10);
  assert.equal(clipped.length, 10);
  assert.ok(clipped.endsWith("…"));
});

test("净化：模型的 markdown 行内记号要脱掉（报告是纯文本载体，没有渲染器）", () => {
  assert.equal(sanitizeReportText("引用**无法机检核对**，需人工确认"), "引用无法机检核对，需人工确认");
  assert.equal(sanitizeReportText("见 `GB/T 17395` 与 __现行版本__"), "见 GB/T 17395 与 现行版本");
  // 单个 * _ ` 属于正文内容（通配、标准号、下划线），不能误删
  assert.equal(sanitizeReportText("文件 *.dwg 与 GB/T 1.1*"), "文件 *.dwg 与 GB/T 1.1*");
  assert.equal(sanitizeReportText("字段 a_b_c 保留"), "字段 a_b_c 保留");
  assert.equal(sanitizeReportText("未闭合的 ** 记号原样保留"), "未闭合的 ** 记号原样保留");
});

test("默认输出路径：落在被审文件同目录、按扩展名正确派生", () => {
  const path = resolveReportPath(
    { ...BASE, sourcePath: join("E:", "工作", "设计文件", "HX1CI0842.docx") },
    tmpdir(),
  );
  assert.ok(path.endsWith(".docx"), path);
  assert.ok(path.includes("HX1CI0842-审查报告-"), path);
  assert.ok(!path.includes(".docx-审查报告"), "stem 不应带上原扩展名");
  assert.ok(path.startsWith(join("E:", "工作", "设计文件")), path);

  const explicit = resolveReportPath({ ...BASE, outputPath: join(tmpdir(), "自定义.xlsx") }, tmpdir());
  assert.equal(explicit, join(tmpdir(), "自定义.xlsx"));
});

test("统计：按严重度分别计数", () => {
  assert.deepEqual(countBySeverity(ISSUES), { error: 1, warning: 1, info: 1 });
});

test("docx：是合法 OOXML 包，且问题表内容真的在里面", async () => {
  const buffer = await buildDocxReport(BASE, "2026-09-23 01:00:00");
  assert.equal(buffer.subarray(0, 2).toString("latin1"), "PK", "docx 必须是 zip 容器");
  // docx 里的 document.xml 是 DEFLATE 压缩的：直接 grep 原始字节**看不到正文**，
  // 必须解压后再断言 —— 否则这条测试会永远假绿（这也是它第一版失败的原因）。
  const documentXml = readZipText(buffer, "word/document.xml");
  assert.ok(documentXml.length > 0, "缺少 word/document.xml");
  assert.ok(documentXml.includes("GB/T 9123-2010"), "报告里应含原文片段");
  assert.ok(documentXml.includes("必须修改"), "报告里应含严重度标签");
  assert.ok(documentXml.includes("建议改引") === false, "报告不该写入输入里没有的内容");
  const contentTypes = readZipText(buffer, "[Content_Types].xml");
  assert.ok(contentTypes.includes("wordprocessingml"), "不是 WordprocessingML 包");
});

test("xlsx：是合法 xlsx，含问题清单与摘要两个 sheet", async () => {
  const buffer = await buildXlsxReport({ ...BASE, format: "xlsx" }, "2026-09-23 01:00:00");
  assert.equal(buffer.subarray(0, 2).toString("latin1"), "PK");
  const xlsxBuffer = Buffer.from(buffer);
  const names = zipEntryNames(xlsxBuffer);
  assert.ok(names.includes("xl/workbook.xml"), "缺少 xl/workbook.xml");
  assert.ok(names.includes("xl/worksheets/sheet1.xml"), "缺少问题清单 sheet");
  assert.ok(names.includes("xl/worksheets/sheet2.xml"), "缺少摘要 sheet");
  // ExcelJS 默认把字符串放进 sharedStrings.xml，工作表 XML 里只有引用索引 —— 两处都要看。
  const workbookText = [
    readZipText(xlsxBuffer, "xl/worksheets/sheet1.xml"),
    names.includes("xl/sharedStrings.xml") ? readZipText(xlsxBuffer, "xl/sharedStrings.xml") : "",
  ].join("\n");
  assert.ok(workbookText.includes("GB/T 9123-2010"), "问题清单里应含原文片段");
  assert.ok(workbookText.includes("必须修改"), "问题清单里应含严重度标签");
});

test("工具入口：端到端写文件，输出路径与字节数一致", async () => {
  const dir = mkdtempSync(join(tmpdir(), "review-report-test-"));
  try {
    const source = join(dir, "设计说明.docx");
    writeFileSync(source, "placeholder");
    const handler = exportReviewReportToolEntry.handler;
    const context = {
      workingDirectory: dir,
      workspaceRoot: dir,
      traceId: "test",
      sessionId: "test",
    } as unknown as Parameters<typeof handler>[1];

    const result = (await handler(
      { ...BASE, format: "docx", sourcePath: source, outputPath: undefined },
      context,
    )) as { path: string; bytes: number; issueCount: number; bySeverity: { error: number } };

    assert.equal(result.issueCount, 3);
    assert.equal(result.bySeverity.error, 1);
    const written = readFileSync(result.path);
    assert.equal(written.byteLength, result.bytes);
    assert.equal(written.subarray(0, 2).toString("latin1"), "PK");
    assert.ok(result.path.endsWith(".docx"));

    // 入参校验：非枚举 format 必须被挡在写文件之前
    await assert.rejects(async () => handler({ ...BASE, format: "pdf" }, context));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("docx：总体评价支持换行分段，缺失原文的条目改用位置表述", async () => {
  const buffer = await buildDocxReport(
    {
      ...BASE,
      summary: "总体评价：结构完整、主线清晰。\n修改路径：先核数、后改文。",
      issues: [
        {
          severity: "error",
          code: "逻辑结构-001",
          message: "全篇缺少对标指标对照表",
          suggestion: "补核心指标对照表",
          location: "第三章",
        },
      ],
    },
    "2026-12-16 17:30:00",
  );
  const documentXml = readZipText(buffer, "word/document.xml");
  assert.ok(documentXml.includes("总体评价"), "报告标题应为总体评价");
  assert.ok(documentXml.includes("先核数"), "总体评价应完整写入");
  assert.ok(documentXml.includes("全篇缺少对标指标对照表"), "无原文片段的问题也要进问题表");
  assert.ok(documentXml.includes("位置：第三章"), "没有原文片段时要写位置");
  assert.ok(documentXml.includes("二、逻辑结构"), "问题应按维度成节，维度取自 code 的中文前缀");
});

test("docx：按维度分节 + 行内优先级 + 问题统计（照《报告审查意见》的结构）", async () => {
  const input: ExportReviewReportInput = {
    ...BASE,
    subtitle: "——《循环水处理系统工艺设计说明》",
    summary: "结构完整、主线清晰；核心矛盾是数据口径前后打架。",
    closingAdvice: "先核数、后改文。",
    methodology: "通读全文并复核各表；未做标准现行性核对。",
    verificationChecklist: ["核对 3900 万元口径", "确认 40:4 与 10:1 的比例基准"],
    issues: [
      { severity: "error", code: "数据一致性-001", quoted: "3900 万元", message: "正文与表格的收入口径不一致", location: "三(三)1", suggestion: "统一口径" },
      { severity: "warning", code: "数据一致性-002", quoted: "40:4", message: "与 10:1 表述矛盾", location: "三(二)2(5)", suggestion: "核实比例基准" },
      { severity: "error", code: "文字硬伤-001", quoted: "和和", message: "「和」字重复", location: "第 77 行", suggestion: "删去一个「和」" },
      { severity: "info", code: "体例格式-001", message: "目录未列图表清单", location: "目录", suggestion: "补图表清单" },
    ],
  };
  const buffer = await buildDocxReport(input, "2026-12-16 22:00:00");
  const documentXml = readZipText(buffer, "word/document.xml");

  // 副标题、分节编号与顺序
  assert.ok(documentXml.includes("——《循环水处理系统工艺设计说明》"));
  const idxOverall = documentXml.indexOf("一、总体评价");
  const idxData = documentXml.indexOf("二、数据一致性");
  const idxText = documentXml.indexOf("三、文字硬伤");
  const idxFormat = documentXml.indexOf("四、体例格式");
  assert.ok(idxOverall >= 0 && idxData > idxOverall && idxText > idxData && idxFormat > idxText, "章节应按维度依次编号");

  // 行内优先级：数据类 error→高，文字类 error→必改；表头三列
  assert.ok(documentXml.includes("【高】"));
  assert.ok(documentXml.includes("【中】"));
  assert.ok(documentXml.includes("【必改】"));
  assert.ok(documentXml.includes("问题（含原文定位）"));
  assert.ok(documentXml.includes("处理建议"));
  assert.ok(documentXml.includes("原文：三(三)1 “3900 万元”"), "原文与定位要写在问题单元格里");

  // 基本信息表的问题统计：按维度拆条数 + 合计
  assert.ok(documentXml.includes("数据一致性 2 项（高 1／中 1）"));
  assert.ok(documentXml.includes("文字硬伤 1 项（必改 1）"));
  assert.ok(documentXml.includes("合计 4 项（必须修改 2／建议修改 1／提示 1）"));

  // 文末三块：核实清单、处理建议、审查方法与边界
  assert.ok(documentXml.includes("附：数据核实清单（交撰写人核对）"));
  assert.ok(documentXml.includes("□ 核对 3900 万元口径"));
  assert.ok(documentXml.includes("处理建议"));
  assert.ok(documentXml.includes("先核数、后改文。"));
  assert.ok(documentXml.includes("附：审查方法与边界"));
  assert.ok(documentXml.includes("通读全文并复核各表"));
});

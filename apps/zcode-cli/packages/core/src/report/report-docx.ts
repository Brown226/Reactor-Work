/**
 * 报告 `.docx` 渲染 —— 标题 + 基本信息表 + 总体评价 + 按维度分节的三列小表 + 核实清单 + 处理建议 + 审查方法与边界。
 *
 * 版式对标《报告审查意见》：A4 纵向、1 英寸页边距；标题 18pt 黑体居中、副标题楷体；
 * 每个审查维度一章节一张小表（序号｜问题（含原文定位）｜处理建议），严重度用行内【高】【中】；
 * 文末依次是「附：数据核实清单（交撰写人核对）」「处理建议」「附：审查方法与边界」。
 *
 * 三条硬规矩（`docs/已完成/已完成-文档产出-规范-v1.md`）：
 * ① 排版只走样式表，生成器不写内联字体字号 —— 否则渲染结果由读者本机 Word 决定；
 * ② 表格必须显式给 `tblGrid` / `tcW` / `tblLayout=fixed`，宽度分配不能交给 Word 自动算法；
 * ③ 内容全部来自输入，这里只做机械转换，不解析、不改写、不补内容。
 */
import {
  AlignmentType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  PageNumber,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";

import type { ExportReviewReportInput, ReviewReportIssue } from "@zcode/contracts";

import {
  REPORT_CELL_VERTICAL_ALIGN,
  REPORT_HEADER_SHADE,
  REPORT_META_TABLE_WIDTHS,
  REPORT_STYLE_IDS,
  REPORT_TABLE_PROPERTIES,
  reportDocumentStyles,
  reportSectionProperties,
} from "./docx-style.js";
import {
  REPORT_DISCLAIMER,
  docxIssueParts,
  emptyIssuesStatement,
  groupIssuesByDimension,
  reportAppendixLines,
  reportMetaRows,
  sanitizeReportText,
} from "./report-content.js";

/** 单元格正文用 4000 字符上限：报告不是日志，超长的原文片段应当回去截断输入而不是撑爆版面。 */
const CELL_TEXT_LIMIT = 4_000;

/** 两张表的表头（docx 版）。 */
const META_TABLE_HEADERS = ["项目", "内容"] as const;
const ISSUE_TABLE_HEADERS = ["序号", "问题（含原文定位）", "处理建议"] as const;

const SEVERITY_STYLE: Record<ReviewReportIssue["severity"], string> = {
  error: REPORT_STYLE_IDS.severityError,
  warning: REPORT_STYLE_IDS.severityWarning,
  info: REPORT_STYLE_IDS.severityInfo,
};

const CN_NUMERALS = [
  "一",
  "二",
  "三",
  "四",
  "五",
  "六",
  "七",
  "八",
  "九",
  "十",
  "十一",
  "十二",
  "十三",
  "十四",
  "十五",
  "十六",
  "十七",
  "十八",
  "十九",
  "二十",
];

function chineseNumeral(value: number): string {
  return CN_NUMERALS[value - 1] ?? String(value);
}

function dxa(width: number) {
  return { size: width, type: WidthType.DXA };
}

function text(paragraphStyle: string, value: string, runStyle?: string): Paragraph {
  return new Paragraph({
    style: paragraphStyle,
    children: [new TextRun({ text: sanitizeReportText(value, CELL_TEXT_LIMIT), style: runStyle })],
  });
}

/** 元信息表：带表头（项目｜内容）与全框线的两列表，照《报告审查意见》的「审查对象 / 审查范围 / 问题统计 / 审查日期」。 */
function metaTable(input: ExportReviewReportInput, generatedAt: string): Table {
  const widths = REPORT_META_TABLE_WIDTHS;
  const header = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: META_TABLE_HEADERS.map(
      (label, index) =>
        new TableCell({
          width: dxa(widths[index] ?? 0),
          shading: REPORT_HEADER_SHADE.shading,
          verticalAlign: REPORT_CELL_VERTICAL_ALIGN,
          children: [text(REPORT_STYLE_IDS.tableHeader, label)],
        }),
    ),
  });
  const rows = reportMetaRows(input, generatedAt).map(
    ([label, value]) =>
      new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            width: dxa(widths[0] ?? 0),
            verticalAlign: REPORT_CELL_VERTICAL_ALIGN,
            children: [text(REPORT_STYLE_IDS.metaLabel, label)],
          }),
          new TableCell({
            width: dxa(widths[1] ?? 0),
            verticalAlign: REPORT_CELL_VERTICAL_ALIGN,
            children: [text(REPORT_STYLE_IDS.metaValue, value)],
          }),
        ],
      }),
  );
  return new Table({
    rows: [header, ...rows],
    layout: REPORT_TABLE_PROPERTIES.layout,
    columnWidths: widths,
    borders: REPORT_TABLE_PROPERTIES.borders,
    margins: REPORT_TABLE_PROPERTIES.margins,
    width: REPORT_TABLE_PROPERTIES.width,
  });
}

/** 问题单元格：行内优先级标签（着严重度色）+ 问题说明 + 灰色证据句（原文 / 位置）。 */
function problemParagraph(issue: ReviewReportIssue, parts: ReturnType<typeof docxIssueParts>): Paragraph {
  const children: TextRun[] = [
    new TextRun({ text: sanitizeReportText(parts.tag, 50), style: SEVERITY_STYLE[issue.severity] }),
    new TextRun({ text: sanitizeReportText(` ${parts.message}`, CELL_TEXT_LIMIT) }),
  ];
  if (parts.evidence) {
    children.push(
      new TextRun({
        text: sanitizeReportText(` ${parts.evidence}`, CELL_TEXT_LIMIT),
        style: REPORT_STYLE_IDS.evidence,
      }),
    );
  }
  return new Paragraph({ style: REPORT_STYLE_IDS.tableBody, children });
}

/** 单个维度的问题表：三列，表头行加底纹并跨页重复，每行 `cantSplit` 保证一条问题不会被页码切开。 */
function issuesTable(issues: ReviewReportIssue[], dimension: string): Table {
  const widths = REPORT_TABLE_PROPERTIES.columnWidths;
  const header = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: ISSUE_TABLE_HEADERS.map(
      (label, index) =>
        new TableCell({
          width: dxa(widths[index] ?? 0),
          shading: REPORT_HEADER_SHADE.shading,
          verticalAlign: REPORT_CELL_VERTICAL_ALIGN,
          children: [text(REPORT_STYLE_IDS.tableHeader, label)],
        }),
    ),
  });
  const rows = issues.map((issue, index) => {
    const parts = docxIssueParts(issue, index, dimension);
    return new TableRow({
      cantSplit: true,
      children: [
        new TableCell({
          width: dxa(widths[0] ?? 0),
          verticalAlign: REPORT_CELL_VERTICAL_ALIGN,
          children: [text(REPORT_STYLE_IDS.tableMeta, parts.index)],
        }),
        new TableCell({
          width: dxa(widths[1] ?? 0),
          verticalAlign: REPORT_CELL_VERTICAL_ALIGN,
          children: [problemParagraph(issue, parts)],
        }),
        new TableCell({
          width: dxa(widths[2] ?? 0),
          verticalAlign: REPORT_CELL_VERTICAL_ALIGN,
          children: [text(REPORT_STYLE_IDS.tableBody, parts.suggestion)],
        }),
      ],
    });
  });
  return new Table({
    rows: [header, ...rows],
    layout: REPORT_TABLE_PROPERTIES.layout,
    columnWidths: widths,
    borders: REPORT_TABLE_PROPERTIES.borders,
    margins: REPORT_TABLE_PROPERTIES.margins,
    width: REPORT_TABLE_PROPERTIES.width,
  });
}

function headerBlock(title: string): Header {
  return new Header({
    children: [
      new Paragraph({
        style: REPORT_STYLE_IDS.footer,
        alignment: AlignmentType.RIGHT,
        children: [new TextRun({ text: sanitizeReportText(title, 200) })],
      }),
    ],
  });
}

/** 页码字段必须让 Word 打开时更新，否则「共 Y 页」会停在生成时的缓存值。 */
function footerBlock(): Footer {
  return new Footer({
    children: [
      new Paragraph({
        style: REPORT_STYLE_IDS.footer,
        children: [
          new TextRun({ text: "第 " }),
          new TextRun({ children: [PageNumber.CURRENT] }),
          new TextRun({ text: " 页 / 共 " }),
          new TextRun({ children: [PageNumber.TOTAL_PAGES] }),
          new TextRun({ text: " 页" }),
        ],
      }),
    ],
  });
}

/** 多段正文（总体评价 / 处理建议）：按换行拆段，每行一段。 */
function summaryParagraphs(value: string): Paragraph[] {
  return sanitizeReportText(value, CELL_TEXT_LIMIT)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => new Paragraph({ text: line }));
}

/** 生成 `.docx`：标题 + 基本信息 + 总体评价 + 分维度问题表 + 核实清单 + 处理建议 + 审查方法与边界。 */
export async function buildDocxReport(
  input: ExportReviewReportInput,
  generatedAt: string,
): Promise<Buffer> {
  const children: Array<Paragraph | Table> = [];

  children.push(new Paragraph({ heading: HeadingLevel.TITLE, text: sanitizeReportText(input.title, 300) }));
  if (input.subtitle?.trim()) {
    children.push(
      new Paragraph({
        style: REPORT_STYLE_IDS.subtitle,
        children: [new TextRun({ text: sanitizeReportText(input.subtitle.trim(), 300) })],
      }),
    );
  }
  children.push(metaTable(input, generatedAt));

  let sectionNo = 0;
  if (input.summary?.trim()) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, text: `${chineseNumeral(++sectionNo)}、总体评价` }));
    children.push(...summaryParagraphs(input.summary));
  }

  if (input.issues.length === 0) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, text: `${chineseNumeral(++sectionNo)}、审查结论` }));
    children.push(new Paragraph({ text: emptyIssuesStatement(input) }));
  } else {
    for (const group of groupIssuesByDimension(input.issues)) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          text: `${chineseNumeral(++sectionNo)}、${group.dimension}`,
        }),
      );
      children.push(issuesTable(group.issues, group.dimension));
    }
  }

  const checklist = input.verificationChecklist?.map((item) => item.trim()).filter((item) => item.length > 0) ?? [];
  if (checklist.length > 0) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, text: "附：数据核实清单（交撰写人核对）" }));
    for (const item of checklist) {
      children.push(new Paragraph({ text: sanitizeReportText(`□ ${item}`, CELL_TEXT_LIMIT) }));
    }
  }

  if (input.closingAdvice?.trim()) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, text: "处理建议" }));
    children.push(...summaryParagraphs(input.closingAdvice));
  }

  const appendixLines = reportAppendixLines(input).flatMap((line) => line.split(/\r?\n/));
  if (appendixLines.some((line) => line.trim().length > 0)) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, text: "附：审查方法与边界" }));
    for (const line of appendixLines) {
      const trimmed = line.trim();
      if (trimmed.length > 0) {
        children.push(new Paragraph({ style: REPORT_STYLE_IDS.note, text: sanitizeReportText(trimmed, CELL_TEXT_LIMIT) }));
      }
    }
  }

  children.push(new Paragraph({ style: REPORT_STYLE_IDS.note, text: REPORT_DISCLAIMER }));

  const document = new Document({
    title: input.title,
    subject: "文件审查报告",
    creator: "睿核智伴",
    lastModifiedBy: "睿核智伴",
    keywords: "睿核智伴,审查报告",
    description: sanitizeReportText(input.summary ?? input.scope ?? REPORT_DISCLAIMER, 1_000),
    // 页码是域：不置 updateFields，Word 打开时「共 Y 页」可能是旧值。
    features: { updateFields: true },
    styles: reportDocumentStyles(),
    sections: [
      {
        properties: reportSectionProperties(),
        headers: { default: headerBlock(input.title) },
        footers: { default: footerBlock() },
        children,
      },
    ],
  });
  return Buffer.from(await Packer.toBuffer(document));
}
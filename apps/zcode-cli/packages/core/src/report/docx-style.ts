/**
 * 报告 `.docx` 的样式表 —— 版式对标《报告审查意见》：A4 纵向、1 英寸页边距，
 * 黑体标题 + 宋体正文 10.5pt（1.5 倍行距）+ 9pt 表格，浅蓝表头 #DCE6F1、0.5pt #999999 框线。
 *
 * 生成器（`report-docx.ts`）只准在这里挑样式名，**不写内联字体字号**：
 * 只要 `word/document.xml` 里出现 `w:rFonts` / `w:sz` / `w:b`，就说明有人绕过了样式表，
 * 排版会退回「由读者本机 Word 默认值决定」——`test/document-style.test.ts` 里有这条断言。
 *
 * 为什么样式定义不能直接放进 `@zcode/shared`：那一层必须保持零依赖（UI 也要用），
 * 而这里要 import `docx`。所以共享的是**值**，映射各写一份。
 * 报告专用值（黑体标题、浅蓝表头、1 英寸页边距）只在本文件覆盖，不动共享令牌，
 * 免得别的 docx 导出跟着变。
 */
import {
  AlignmentType,
  BorderStyle,
  LineRuleType,
  PageOrientation,
  ShadingType,
  TableLayoutType,
  VerticalAlignTable,
  WidthType,
  type IBaseParagraphStyleOptions,
  type ISectionPropertiesOptions,
  type ITableBordersOptions,
  type IStylesOptions,
} from "docx";
import {
  DOCUMENT_STYLE_TOKENS as T,
  columnWidthsFromPercents,
  contentWidthTwips,
  halfPointsFromPt,
  lineUnitsFromMultiple,
  lineWidthFromPt,
  twipsFromMm,
  twipsFromPt,
  type DocumentFontStack,
} from "@zcode/shared";

/** 文档里只准出现这些样式名。字符样式用于给单元格内的局部文字上色。 */
export const REPORT_STYLE_IDS = {
  subtitle: "ReactorSubtitle",
  metaLabel: "ReactorMetaLabel",
  metaValue: "ReactorMetaValue",
  tableHeader: "ReactorTableHeader",
  tableBody: "ReactorTableBody",
  tableMeta: "ReactorTableMeta",
  note: "ReactorNote",
  footer: "ReactorFooter",
  code: "ReactorCode",
  evidence: "ReactorEvidence",
  suggest: "ReactorSuggest",
  severityError: "ReactorSeverityError",
  severityWarning: "ReactorSeverityWarning",
  severityInfo: "ReactorSeverityInfo",
} as const;

/** 报告专用版式：A4 纵向 + 四边 1 英寸（25.4mm）页边距。 */
export const REPORT_PAGE = {
  widthMm: T.page.widthMm,
  heightMm: T.page.heightMm,
  marginTopMm: 25.4,
  marginBottomMm: 25.4,
  marginLeftMm: 25.4,
  marginRightMm: 25.4,
} as const;

/** 报告专用字体栈：标题/表头黑体，副标题楷体；西文数字统一 Times New Roman。 */
const REPORT_FONT = {
  heading: { ascii: "Times New Roman", eastAsia: "黑体" } as DocumentFontStack,
  subtitle: { ascii: "Times New Roman", eastAsia: "楷体" } as DocumentFontStack,
};

/** 表头底纹：浅蓝 #DCE6F1。 */
const REPORT_HEADER_FILL = "DCE6F1";
/** 框线：全框统一 0.5pt #999999。 */
const REPORT_RULE_COLOR = "999999";
const REPORT_RULE_PT = 0.5;
/** 正文 1.5 倍行距、表格内 1.15 倍行距。 */
const REPORT_BODY_LINE = 1.5;
const REPORT_TABLE_LINE = 1.15;
/** 单元格内边距：上下 2pt、左右 4pt。 */
const REPORT_TABLE_VERTICAL_PT = 2;
const REPORT_TABLE_HORIZONTAL_PT = 4;

/**
 * docx 问题表的列配比（合计 100）—— 三列小表：序号 / 问题（含原文定位）/ 处理建议。
 * 约等于对标件的 700 / 4300 / 4026 twips（7.8% / 47.6% / 44.6%）。
 * 列少而挤的根因就是没有这一项 —— 交给 Word 自动分配，它会把序号列压成竖排两行。
 */
export const REPORT_TABLE_COLUMNS = [
  { key: "index", percent: 8 },
  { key: "problem", percent: 47 },
  { key: "suggestion", percent: 45 },
] as const;

/** 三列小表在 A4 纵向里已经宽裕，不再需要横版。 */
export const REPORT_LANDSCAPE = false;

function fontOf(stack: DocumentFontStack) {
  // hint=eastAsia：中西文混排时让标点等歧义字符走中文字体，不然会出现「。”」用了西文字形。
  return { ascii: stack.ascii, hAnsi: stack.ascii, eastAsia: stack.eastAsia, cs: stack.ascii, hint: "eastAsia" };
}

/** 单元格段落：零段距、表格行距（1.15 倍）—— 表格的呼吸感由单元格内边距给，不由段距给。 */
const CELL_PARAGRAPH = {
  spacing: { before: 0, after: 0, line: lineUnitsFromMultiple(REPORT_TABLE_LINE), lineRule: LineRuleType.AUTO },
};

function headingStyle(sizePt: number, beforePt: number, afterPt: number): IBaseParagraphStyleOptions {
  // 注意：内置样式（Title/Heading1..）由库自己带 id 与 name，且 `{ id, name }` 是**先**展开、
  // options 是**后**展开 —— 这里多传一个 id 会把 styleId 覆盖成空，样式就废了。
  return {
    run: { font: fontOf(REPORT_FONT.heading), size: halfPointsFromPt(sizePt), bold: true, color: T.color.text },
    paragraph: {
      spacing: {
        before: twipsFromPt(beforePt),
        after: twipsFromPt(afterPt),
        line: lineUnitsFromMultiple(REPORT_BODY_LINE),
        lineRule: LineRuleType.AUTO,
      },
      keepNext: true,
    },
  };
}

/** 报告正文与业务样式：标题层级 + 副标题 + 元信息 + 表格 + 注释 + 页脚。 */
export function reportDocumentStyles(): IStylesOptions {
  return {
    default: {
      // docDefaults 是这一层的地基：不写它，字体字号就由读者本机 Word 决定。
      document: {
        run: { font: fontOf(T.font.body), size: halfPointsFromPt(T.sizePt.body), color: T.color.text },
        paragraph: {
          spacing: {
            after: twipsFromPt(5),
            line: lineUnitsFromMultiple(REPORT_BODY_LINE),
            lineRule: LineRuleType.AUTO,
          },
        },
      },
      title: {
        run: {
          font: fontOf(REPORT_FONT.heading),
          size: halfPointsFromPt(T.sizePt.reportTitle),
          bold: true,
          color: T.color.text,
        },
        paragraph: {
          alignment: AlignmentType.CENTER,
          spacing: {
            before: 0,
            after: twipsFromPt(4),
            line: lineUnitsFromMultiple(1.2),
            lineRule: LineRuleType.AUTO,
          },
        },
      },
      heading1: headingStyle(T.sizePt.heading1, 10, 6),
      heading2: headingStyle(T.sizePt.heading2, T.spacing.heading2BeforePt, T.spacing.heading2AfterPt),
      heading3: headingStyle(T.sizePt.heading3, T.spacing.heading3BeforePt, T.spacing.heading3AfterPt),
    },
    paragraphStyles: [
      {
        id: REPORT_STYLE_IDS.subtitle,
        name: "Reactor Work Subtitle",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { font: fontOf(REPORT_FONT.subtitle), size: halfPointsFromPt(12), color: T.color.text },
        paragraph: {
          alignment: AlignmentType.CENTER,
          spacing: {
            before: 0,
            after: twipsFromPt(10),
            line: lineUnitsFromMultiple(1.2),
            lineRule: LineRuleType.AUTO,
          },
        },
      },
      {
        id: REPORT_STYLE_IDS.metaLabel,
        name: "Reactor Work Meta Label",
        basedOn: "Normal",
        next: REPORT_STYLE_IDS.metaValue,
        quickFormat: true,
        run: { size: halfPointsFromPt(T.sizePt.tableBody), color: T.color.text },
        paragraph: { ...CELL_PARAGRAPH },
      },
      {
        id: REPORT_STYLE_IDS.metaValue,
        name: "Reactor Work Meta Value",
        basedOn: "Normal",
        next: REPORT_STYLE_IDS.metaLabel,
        quickFormat: true,
        run: { size: halfPointsFromPt(T.sizePt.tableBody), color: T.color.text },
        paragraph: { ...CELL_PARAGRAPH },
      },
      {
        id: REPORT_STYLE_IDS.tableHeader,
        name: "Reactor Work Table Header",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: {
          font: fontOf(REPORT_FONT.heading),
          size: halfPointsFromPt(T.sizePt.tableHeader),
          bold: true,
          color: T.color.text,
        },
        paragraph: { ...CELL_PARAGRAPH, alignment: AlignmentType.CENTER },
      },
      {
        id: REPORT_STYLE_IDS.tableBody,
        name: "Reactor Work Table Body",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { size: halfPointsFromPt(T.sizePt.tableBody), color: T.color.text },
        paragraph: { ...CELL_PARAGRAPH },
      },
      {
        id: REPORT_STYLE_IDS.tableMeta,
        name: "Reactor Work Table Meta",
        basedOn: REPORT_STYLE_IDS.tableBody,
        next: "Normal",
        quickFormat: true,
        run: { size: halfPointsFromPt(T.sizePt.tableBody), color: T.color.subtle },
        paragraph: { ...CELL_PARAGRAPH, alignment: AlignmentType.CENTER },
      },
      {
        // 注释块：附录里的数据边界等「不读会误判结论」的说明，不提升成正文大字，
        // 用浅底 + 左侧竖线做视觉隔离。
        id: REPORT_STYLE_IDS.note,
        name: "Reactor Work Note",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { size: halfPointsFromPt(T.sizePt.note), color: T.color.subtle },
        paragraph: {
          spacing: { before: twipsFromPt(4), after: twipsFromPt(4), line: 240, lineRule: LineRuleType.AUTO },
          shading: { type: ShadingType.CLEAR, color: "auto", fill: T.color.noteShade },
          border: { left: { style: BorderStyle.SINGLE, size: lineWidthFromPt(2), color: T.color.ruleStrong, space: 6 } },
          indent: { left: twipsFromPt(6) },
        },
      },
      {
        id: REPORT_STYLE_IDS.footer,
        name: "Reactor Work Footer",
        basedOn: "Normal",
        next: "Normal",
        run: { size: halfPointsFromPt(T.sizePt.footer), color: T.color.subtle },
        paragraph: { alignment: AlignmentType.CENTER, ...CELL_PARAGRAPH },
      },
    ],
    characterStyles: [
      {
        id: REPORT_STYLE_IDS.severityError,
        name: "Reactor Work Severity Error",
        basedOn: "DefaultParagraphFont",
        run: { bold: true, color: T.color.error },
      },
      {
        id: REPORT_STYLE_IDS.severityWarning,
        name: "Reactor Work Severity Warning",
        basedOn: "DefaultParagraphFont",
        run: { bold: true, color: T.color.warning },
      },
      {
        id: REPORT_STYLE_IDS.severityInfo,
        name: "Reactor Work Severity Info",
        basedOn: "DefaultParagraphFont",
        run: { color: T.color.info },
      },
      {
        id: REPORT_STYLE_IDS.evidence,
        name: "Reactor Work Evidence",
        basedOn: "DefaultParagraphFont",
        run: { color: T.color.subtle },
      },
      {
        id: REPORT_STYLE_IDS.suggest,
        name: "Reactor Work Suggest",
        basedOn: "DefaultParagraphFont",
        run: { color: T.color.success },
      },
      {
        id: REPORT_STYLE_IDS.code,
        name: "Reactor Work Code",
        basedOn: "DefaultParagraphFont",
        run: { font: fontOf(T.font.mono), color: T.color.subtle },
      },
    ],
  };
}

/** 页面：A4 纵向，四边 1 英寸页边距。 */
export function reportSectionProperties(): ISectionPropertiesOptions {
  return {
    page: {
      size: {
        width: twipsFromMm(T.page.widthMm),
        height: twipsFromMm(T.page.heightMm),
        orientation: REPORT_LANDSCAPE ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
      },
      margin: {
        top: twipsFromMm(REPORT_PAGE.marginTopMm),
        right: twipsFromMm(REPORT_PAGE.marginRightMm),
        bottom: twipsFromMm(REPORT_PAGE.marginBottomMm),
        left: twipsFromMm(REPORT_PAGE.marginLeftMm),
        header: twipsFromMm(10),
        footer: twipsFromMm(10),
      },
    },
  };
}

/**
 * 问题表的列宽（twip）。
 *
 * 必须同时给 `tblGrid`（`columnWidths`）与每个单元格的 `tcW`，并显式
 * `tblLayout=fixed`：三者缺一，Word 都会回到自动分配。
 */
export function reportTableColumnWidths(): number[] {
  return columnWidthsFromPercents(
    contentWidthTwips(REPORT_PAGE, REPORT_LANDSCAPE),
    REPORT_TABLE_COLUMNS.map((column) => column.percent),
  );
}

/** 全框线：0.5pt #999999 单线（含内线）—— 对标件的统一浅灰框。 */
export function reportTableBorders(): ITableBordersOptions {
  const rule = { style: BorderStyle.SINGLE, size: lineWidthFromPt(REPORT_RULE_PT), color: REPORT_RULE_COLOR };
  return {
    top: rule,
    bottom: rule,
    left: rule,
    right: rule,
    insideHorizontal: rule,
    insideVertical: rule,
  };
}

/** 单元格内边距：上下各 2pt，左右各 4pt。 */
export function reportTableCellMargins() {
  return {
    top: twipsFromPt(REPORT_TABLE_VERTICAL_PT),
    bottom: twipsFromPt(REPORT_TABLE_VERTICAL_PT),
    left: twipsFromPt(REPORT_TABLE_HORIZONTAL_PT),
    right: twipsFromPt(REPORT_TABLE_HORIZONTAL_PT),
  };
}

/** 表格骨架本身（不含行）：固定布局 + 列宽 + 线 + 内边距。 */
export const REPORT_TABLE_PROPERTIES = {
  layout: TableLayoutType.FIXED,
  borders: reportTableBorders(),
  margins: reportTableCellMargins(),
  columnWidths: reportTableColumnWidths(),
  width: { size: 100, type: WidthType.PERCENTAGE },
} as const;

/** 单元格垂直居中（顶对齐在多行中文里会让短单元格显得漂浮）。 */
export const REPORT_CELL_VERTICAL_ALIGN = VerticalAlignTable.CENTER;

/** 元信息表（项 / 值）两列宽度：约 2200 / 6826 twips（24.4% / 75.6%），带表头与全框线。 */
export const REPORT_META_TABLE_WIDTHS = columnWidthsFromPercents(
  contentWidthTwips(REPORT_PAGE, REPORT_LANDSCAPE),
  [24, 76],
);

/** 表头行底纹：只在表头行用，正文行不铺底（否则整表像被涂过）。 */
export const REPORT_HEADER_SHADE = {
  shading: { type: ShadingType.CLEAR, color: "auto", fill: REPORT_HEADER_FILL },
} as const;
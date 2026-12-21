import type { DocKind } from "#office/contract.ts";
import type { ParsedDocument } from "#office/domain/model.ts";
import type { PdfAssets } from "#office/adapters/parse/pdf.ts";

// One line per format, tagged `kind:<format>`: scripts/build.mjs keeps only the plugin's formats,
// so a plugin bundles only the parsers it uses.
// 解析器改为首次解析时才动态加载：MCP server 启动时不再提前求值 pdfjs/exceljs 等重模块，
// 降低内网慢机/杀毒扫描环境下的连接耗时。

export type ParseFormat = (
  bytes: Uint8Array,
  path: string,
  pdfAssets: PdfAssets,
) => Promise<ParsedDocument>;

type ParseLoader = () => Promise<ParseFormat>;

export const PARSER_LOADERS: Partial<Record<DocKind, ParseLoader>> = {
  docx: () => import("#office/adapters/parse/docx.ts").then((module) => module.parseDocx), // kind:docx
  pdf: () => import("#office/adapters/parse/pdf.ts").then((module) => module.parsePdf), // kind:pdf
  pptx: () => import("#office/adapters/parse/pptx.ts").then((module) => module.parsePptx), // kind:pptx
  xlsx: () => import("#office/adapters/parse/xlsx.ts").then((module) => module.parseXlsx), // kind:xlsx
};

export async function loadParser(kind: DocKind): Promise<ParseFormat | undefined> {
  return PARSER_LOADERS[kind]?.();
}
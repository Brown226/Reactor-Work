/**
 * DOCX 纯文本抽取（ZIP + WordprocessingML）：ProofreadScan 与 file-tools 的 parse_document 共用。
 * 只依赖 Node 内建 zlib，core 进 SEA 单产物、file-tools 插件打包都不需要额外依赖。
 */
import { inflateRawSync } from "node:zlib";
/* ── 最小 ZIP 读取（只解 word/*.xml；docx 的条目都是 deflate 或 stored） ───────── */

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** 从 zip 包里只取出 `select` 命中的条目（按原始字节，不解压无关的图片/字体）。 */
export function readZipEntries(
  buffer: Buffer,
  select: (name: string) => boolean,
): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let eocd = -1;
  const lowerBound = Math.max(0, buffer.length - 0xffff - 22);
  for (let index = buffer.length - 22; index >= lowerBound; index -= 1) {
    if (buffer.readUInt32LE(index) === EOCD_SIGNATURE) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip 结构损坏：找不到中央目录结尾记录");

  const total = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  let cursor = centralOffset;
  for (let index = 0; index < total; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw new Error("zip 中央目录损坏");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    cursor += 46 + nameLength + extraLength + commentLength;

    if (!select(name)) continue;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new Error(`zip 条目头损坏：${name}`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) {
      entries.set(name, Buffer.from(compressed));
    } else if (method === 8) {
      entries.set(name, inflateRawSync(compressed));
    } else {
      throw new Error(`zip 条目压缩方式不受支持（method=${method}）：${name}`);
    }
  }
  return entries;
}

/* ── DOCX → 纯文本（正文段落 + 页眉页脚；表格单元格即段落，天然按文档顺序） ──── */

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, entity: string) => {
    if (entity.startsWith("#")) {
      const code =
        entity[1] === "x" || entity[1] === "X"
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
      return whole;
    }
    return XML_ENTITIES[entity] ?? whole;
  });
}

/** 提取一个 WordprocessingML 部件里所有段落的纯文本（只收 `<w:t>`，`w:tab`/`w:br` 转空白）。 */
export function extractParagraphTexts(xml: string): string[] {
  const paragraphs: string[] = [];
  const paragraphRe = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g;
  let paragraph: RegExpExecArray | null;
  while ((paragraph = paragraphRe.exec(xml)) !== null) {
    const inner = paragraph[1] ?? "";
    let text = "";
    const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g;
    let token: RegExpExecArray | null;
    while ((token = tokenRe.exec(inner)) !== null) {
      if (token[0].startsWith("<w:tab")) text += "\t";
      else if (token[0].startsWith("<w:br")) text += "\n";
      else text += decodeXmlEntities(token[1] ?? "");
    }
    if (text.trim().length > 0) paragraphs.push(text);
  }
  return paragraphs;
}

export interface ExtractedDocument {
  text: string;
  /** 包含的部件：document / 页眉页脚数量，用于 notice 说明扫描范围 */
  parts: string[];
}

const EXTRA_DOCX_PARTS: ReadonlyArray<{ entry: string; label: string }> = [
  { entry: "word/footnotes.xml", label: "脚注" },
  { entry: "word/endnotes.xml", label: "尾注" },
  { entry: "word/comments.xml", label: "批注" },
];

export function extractDocxText(buffer: Buffer): ExtractedDocument {
  const entries = readZipEntries(buffer, (name) =>
    /^word\/(document\.xml|header\d*\.xml|footer\d*\.xml|footnotes\.xml|endnotes\.xml|comments\.xml)$/u.test(
      name,
    ),
  );
  const documentBytes = entries.get("word/document.xml");
  if (!documentBytes) {
    throw new Error("不是有效的 .docx：缺少 word/document.xml");
  }
  const sections: string[] = [];
  const parts: string[] = ["正文"];
  sections.push(extractParagraphTexts(documentBytes.toString("utf8")).join("\n"));

  const headerNames = [...entries.keys()].filter((name) => /^word\/header\d*\.xml$/u.test(name)).sort();
  const footerNames = [...entries.keys()].filter((name) => /^word\/footer\d*\.xml$/u.test(name)).sort();
  const headerLines = headerNames.flatMap((name) =>
    extractParagraphTexts((entries.get(name) ?? Buffer.alloc(0)).toString("utf8")),
  );
  if (headerLines.length > 0) {
    sections.push(["== 页眉 ==", ...headerLines].join("\n"));
    parts.push("页眉");
  }
  const footerLines = footerNames.flatMap((name) =>
    extractParagraphTexts((entries.get(name) ?? Buffer.alloc(0)).toString("utf8")),
  );
  if (footerLines.length > 0) {
    sections.push(["== 页脚 ==", ...footerLines].join("\n"));
    parts.push("页脚");
  }
  for (const extra of EXTRA_DOCX_PARTS) {
    const bytes = entries.get(extra.entry);
    if (!bytes) continue;
    const lines = extractParagraphTexts(bytes.toString("utf8"));
    if (lines.length === 0) continue;
    sections.push([`== ${extra.label} ==`, ...lines].join("\n"));
    parts.push(extra.label);
  }
  return { text: sections.join("\n\n"), parts };
}

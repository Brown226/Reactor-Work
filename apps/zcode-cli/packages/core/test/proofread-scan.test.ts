/**
 * ProofreadScan 的回归（确定性校对扫描器）。
 *
 * 守三件事：
 *  1. 内置错别字表共 218 组，错词不重复、改正词有效；
 *  2. 扫描命中位置、原文片段、occurrence 与建议都精确，不重不漏（重叠长词优先、同一错词最多 3 处）；
 *  3. docx 解包（正文 + 表格 + 页眉页脚）与术语白名单过滤按约定工作。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateRawSync } from "node:zlib";

import { persistReviewText } from "../src/tool/handlers/knowledge-check.js";
import { PROOFREAD_TYPO_DICTIONARY } from "../src/tool/handlers/proofread-dictionary.js";
import {
  extractDocxText,
  proofreadScanToolEntry,
} from "../src/tool/handlers/proofread-scan.js";

/* ── 测试用最小 zip 写入器（stored / deflate，CRC 不参与本工具的读取） ── */

function buildZip(entries: Record<string, string>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, "utf8");
    const raw = Buffer.from(content, "utf8");
    const compressed = deflateRawSync(raw);
    const method = 8;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBytes, compressed);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const centralBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuffer, eocd]);
}

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function docx(parts: {
  body: string;
  header?: string;
  footnotes?: string;
  endnotes?: string;
  comments?: string;
}): Buffer {
  const files: Record<string, string> = {
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document ${W_NS}><w:body>${parts.body}</w:body></w:document>`,
  };
  if (parts.header) {
    files["word/header1.xml"] = `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${W_NS}>${parts.header}</w:hdr>`;
  }
  if (parts.footnotes) {
    files["word/footnotes.xml"] = `<?xml version="1.0" encoding="UTF-8"?><w:footnotes ${W_NS}>${parts.footnotes}</w:footnotes>`;
  }
  if (parts.endnotes) {
    files["word/endnotes.xml"] = `<?xml version="1.0" encoding="UTF-8"?><w:endnotes ${W_NS}>${parts.endnotes}</w:endnotes>`;
  }
  if (parts.comments) {
    files["word/comments.xml"] = `<?xml version="1.0" encoding="UTF-8"?><w:comments ${W_NS}>${parts.comments}</w:comments>`;
  }
  return buildZip(files);
}

async function runScan(input: Record<string, unknown>) {
  return (await proofreadScanToolEntry.handler(input)) as {
    issues: Array<{
      code: string;
      severity: string;
      quoted: string;
      line: number;
      startOffset: number;
      endOffset: number;
      occurrences: number;
      matchedOccurrence: number;
      suggestion: string | null;
      message: string;
    }>;
    summary: { total: number; error: number; warning: number; info: number; unlocated: number };
    notice: string | null;
    textPath: string | null;
  };
}

function withKnowledgeDir(run: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "reactor-proofread-"));
  const previous = process.env["REACTOR_KNOWLEDGE_DIR"];
  process.env["REACTOR_KNOWLEDGE_DIR"] = dir;
  return Promise.resolve()
    .then(() => run(dir))
    .finally(() => {
      if (previous === undefined) delete process.env["REACTOR_KNOWLEDGE_DIR"];
      else process.env["REACTOR_KNOWLEDGE_DIR"] = previous;
      rmSync(dir, { recursive: true, force: true });
    });
}

/* ── 词表对账 ─────────────────────────────────────────────────── */

test("内置错别字表：218 组、错词不重复、改正词非空且不等同原词", () => {
  assert.equal(PROOFREAD_TYPO_DICTIONARY.length, 218);
  const seen = new Set<string>();
  for (const [wrong, right] of PROOFREAD_TYPO_DICTIONARY) {
    assert.ok(wrong.length > 0, "错词不能为空");
    assert.ok(right.length > 0, `「${wrong}」缺少改正词`);
    assert.notEqual(wrong, right, `「${wrong}」的改正词与原词相同`);
    assert.ok(!seen.has(wrong), `错词重复：${wrong}`);
    seen.add(wrong);
  }
});

/* ── 规则命中 ─────────────────────────────────────────────────── */

test("确定性扫描：错别字、标点、单位、全角字母都能命中且偏移精确", async () => {
  await withKnowledgeDir(async () => {
    const text = [
      "1 总则",
      "请使用帐号登录，并检查。。",
      "设备功率为 KW，压力 5Mpa，参见 ＡＢ１２ 条款。",
      "中文，正常；中文,半角。",
      "采用CEH物项编码。",
    ].join("\n");
    const result = await runScan({ text });
    const byCode = (code: string) => result.issues.filter((issue) => issue.code === code);

    const typo = byCode("错别字-001");
    assert.equal(typo.length, 1);
    assert.equal(typo[0]!.quoted, "帐号");
    assert.equal(typo[0]!.suggestion, "账号");
    assert.equal(typo[0]!.severity, "error");
    assert.equal(text.slice(typo[0]!.startOffset, typo[0]!.endOffset), "帐号");

    const repeat = byCode("标点-001");
    assert.equal(repeat.length, 1);
    assert.equal(repeat[0]!.quoted, "。。");
    assert.equal(repeat[0]!.suggestion, "。");

    const halfWidth = byCode("标点-002");
    assert.equal(halfWidth.length, 1);
    assert.equal(halfWidth[0]!.quoted, ",");
    assert.equal(halfWidth[0]!.suggestion, "，");
    assert.equal(halfWidth[0]!.line, 4);

    const units = byCode("单位-001");
    assert.deepEqual(units.map((issue) => issue.quoted).sort(), ["KW", "Mpa"]);
    assert.deepEqual(units.map((issue) => issue.suggestion).sort(), ["MPa", "kW"]);

    const fullWidth = byCode("混排-001");
    assert.equal(fullWidth.length, 1);
    assert.equal(fullWidth[0]!.suggestion, "AB12");

    // 中英文空格是版式偏好，不进确定性结果（避免几百条 warning 淹没真正的问题）
    assert.equal(byCode("混排-002").length, 0);

    // 每条问题的偏移都必须能原样切回原文
    for (const issue of result.issues) {
      assert.equal(text.slice(issue.startOffset, issue.endOffset), issue.quoted);
    }
    assert.equal(result.summary.unlocated, 0);
  });
});

test("重叠错词只报长词：幅射剂量 不重复报 幅射；同一错词最多 3 处并汇总到 notice", async () => {
  await withKnowledgeDir(async () => {
    const text = "幅射剂量需评估。" + "帐号、".repeat(4);
    const result = await runScan({ text });
    const typo = result.issues.filter((issue) => issue.code === "错别字-001");
    assert.ok(typo.some((issue) => issue.quoted === "幅射剂量" && issue.suggestion === "辐射剂量"));
    assert.ok(!typo.some((issue) => issue.quoted === "幅射"), "长词命中时不应再报其子串");
    const account = typo.filter((issue) => issue.quoted === "帐号");
    assert.equal(account.length, 3, "同一错词最多 3 处");
    assert.deepEqual(account.map((issue) => issue.matchedOccurrence), [1, 2, 3]);
    assert.match(result.notice ?? "", /「帐号」全文另有 1 处/u);
  });
});

test("术语白名单命中时不上报，并在 notice 里计数", async () => {
  await withKnowledgeDir(async (dir) => {
    writeFileSync(
      join(dir, "terminology.json"),
      JSON.stringify({ items: [{ term: "帐号", aliases: [] }] }),
      "utf8",
    );
    const result = await runScan({ text: "请使用帐号登录。" });
    assert.equal(result.issues.filter((issue) => issue.code === "错别字-001").length, 0);
    assert.match(result.notice ?? "", /白名单过滤了 1 处/u);
  });
});

/* ── DOCX ─────────────────────────────────────────────────────── */

test("docx：正文（含拆分 run、表格）与页眉页脚一并提取并扫描", async () => {
  const body = [
    "<w:p><w:r><w:t>请使用</w:t></w:r><w:r><w:t>帐号</w:t></w:r><w:r><w:t>登录。</w:t></w:r></w:p>",
    "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>设备 KW</w:t></w:r></w:p></w:tc>",
    "<w:tc><w:p><w:r><w:t>数量 2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
  ].join("");
  const header = "<w:p><w:r><w:t>文件编号：ABC-001 帐号</w:t></w:r></w:p>";
  const dir = mkdtempSync(join(tmpdir(), "reactor-proofread-docx-"));
  const file = join(dir, "sample.docx");
  writeFileSync(file, docx({ body, header }));

  try {
    const extracted = extractDocxText(readFileSync(file));
    assert.match(extracted.text, /请使用帐号登录。/u);
    assert.match(extracted.text, /设备 KW/u);
    assert.match(extracted.text, /== 页眉 ==\n文件编号：ABC-001 帐号/u);
    assert.deepEqual(extracted.parts, ["正文", "页眉"]);

    await withKnowledgeDir(async () => {
      const result = await runScan({ file_path: file });
      const typo = result.issues.filter((issue) => issue.code === "错别字-001");
      assert.equal(typo.length, 2, "正文 1 处 + 页眉 1 处");
      assert.ok(typo.some((issue) => issue.quoted === "帐号" && issue.matchedOccurrence === 2));
      assert.ok(result.issues.some((issue) => issue.code === "单位-001" && issue.quoted === "KW"));
      assert.ok(result.textPath && result.textPath.endsWith(".md") && existsSync(result.textPath));
      assert.ok(result.notice && /页眉/u.test(result.notice));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("docx：脚注、尾注与批注随正文一并提取并纳入扫描范围", () => {
  const buffer = docx({
    body: "<w:p><w:r><w:t>正文内容</w:t></w:r></w:p>",
    footnotes: "<w:p><w:r><w:t>脚注 帐号</w:t></w:r></w:p>",
    endnotes: "<w:p><w:r><w:t>尾注 帐号</w:t></w:r></w:p>",
    comments: "<w:p><w:r><w:t>批注 帐号</w:t></w:r></w:p>",
  });
  const extracted = extractDocxText(buffer);
  assert.match(extracted.text, /== 脚注 ==\n脚注 帐号/u);
  assert.match(extracted.text, /== 尾注 ==\n尾注 帐号/u);
  assert.match(extracted.text, /== 批注 ==\n批注 帐号/u);
  assert.deepEqual(extracted.parts, ["正文", "脚注", "尾注", "批注"]);
});

test("正文快照清理：超过保留期的旧快照在下次落盘时移除，新快照保留", () => {
  const dir = mkdtempSync(join(tmpdir(), "reactor-snapshot-"));
  try {
    const target = join(dir, "review-text");
    mkdirSync(target, { recursive: true });
    const oldFile = join(target, "old.md");
    writeFileSync(oldFile, "old snapshot", "utf8");
    const oldTime = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    utimesSync(oldFile, oldTime, oldTime);

    const kept = persistReviewText("fresh snapshot", dir);
    assert.ok(kept && existsSync(kept));
    assert.equal(existsSync(oldFile), false, "超过 30 天的旧快照应被清理");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
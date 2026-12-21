/**
 * parse_document 回归（`npx tsx --test apps/zcode-cli/packages/file-tools-plugin/test/parse-document.test.ts`）。
 * 守规范文本产物契约：textPath 可读、内容为未包裹的原始正文、元信息与缓存命中一致。
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseDocument, parseDocumentInputSchema } from "../src/tools/parse-document.js";

const REPO_ROOT = fileURLToPath(new URL("../../../../..", import.meta.url));
const FIXTURE_DIR = join(REPO_ROOT, "docs", "09-资料与数据", "审查板块原始数据", "标准库测试文档");

async function writeTempFile(name: string, content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "file-tools-test-"));
  const filePath = join(dir, name);
  await writeFile(filePath, content, "utf8");
  return filePath;
}

function withTempKnowledgeDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "file-tools-knowledge-"));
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

test("parse_document：纯文本写出规范文本产物，短文档内联返回", () =>
  withTempKnowledgeDir(async () => {
    const raw = ["# 标题", "你好，审查。", "", "| 列 A | 列 B |", "| --- | --- |", "| 1 | 2 |"].join("\n");
    const filePath = await writeTempFile("note.md", raw);
    const result = await parseDocument({ file_path: filePath });
    assert.equal(result.parser, "plain-text");
    assert.equal(result.parserVersion, "1");
    assert.equal(result.markdown, `<file_content>${raw}</file_content>`);
    assert.equal(result.charCount, raw.length);
    assert.equal(result.lineCount, 6);
    assert.deepEqual(result.headings, [{ level: 1, text: "标题", line: 1 }]);
    assert.equal(result.tableCount, 1);
    assert.equal(result.cacheHit, false);
    assert.match(result.sha1, /^[0-9a-f]{40}$/);
    assert.ok(existsSync(result.textPath), "规范文本文件必须落盘");
    assert.equal(readFileSync(result.textPath, "utf8"), raw, "规范文件保存未包裹的原始正文");
    assert.match(result.note ?? "", /textPath/);

    const again = await parseDocument({ file_path: filePath });
    assert.equal(again.textPath, result.textPath, "同文件同解析器复用同一份规范文本");
    assert.equal(again.cacheHit, true);
  }));

test("parse_document：长文档只返回预览与标题行号，不把全文塞回上下文", () =>
  withTempKnowledgeDir(async () => {
    const raw = `# 长文档\n${"设计说明。".repeat(2000)}`;
    const filePath = await writeTempFile("long.md", raw);
    const result = await parseDocument({ file_path: filePath });
    assert.equal(result.markdown, undefined);
    assert.ok(result.preview?.startsWith("<file_content># 长文档"));
    assert.deepEqual(result.headings[0], { level: 1, text: "长文档", line: 1 });
    assert.equal(result.charCount, raw.length);
    assert.equal(readFileSync(result.textPath, "utf8"), raw);
    assert.match(result.note ?? "", /textPath/);
  }));

test("parse_document：不存在的文件给人话报错", async () => {
  const missing = join(tmpdir(), "file-tools-missing", "a.docx");
  await assert.rejects(parseDocument({ file_path: missing }), /文件不存在或不可读/);
});

test("parse_document：真实 docx 走 anydoc 并写出规范文本", () =>
  withTempKnowledgeDir(async () => {
    const docx = join(FIXTURE_DIR, "HX1CI084200B25A43GNACFC (15251CI-JPS502).docx");
    let bytes: Buffer;
    try {
      bytes = await readFile(docx);
    } catch {
      return;
    }
    assert.ok(bytes.length > 1000);
    const result = await parseDocument({ file_path: docx });
    assert.equal(result.parser, "anydoc");
    assert.match(result.parserVersion, /^\d/);
    assert.ok(result.charCount > 1000, `docx 解析字符数应上千，实际 ${result.charCount}`);
    assert.ok(existsSync(result.textPath));
    const raw = readFileSync(result.textPath, "utf8");
    assert.equal(raw.length, result.charCount);
    assert.match(raw, /设计依据|标准|规范/);
    assert.ok(result.markdown?.startsWith("<file_content>") || result.preview?.startsWith("<file_content>"));
    assert.ok(result.headings.length > 0 || result.tableCount > 0 || result.lineCount > 10);
  }));

test("parse_document：空解析结果引导 ocr_scan（needsOCR 码）", () =>
  withTempKnowledgeDir(async () => {
    const emptyPath = await writeTempFile("empty.docx", "");
    try {
      await parseDocument({ file_path: emptyPath });
      assert.fail("应当抛错");
    } catch (error) {
      const code = (error as { code?: string }).code;
      assert.match(error instanceof Error ? error.message : String(error), /解析失败|不支持|空/);
      if (code !== undefined) assert.equal(code, "NEEDS_OCR");
    }
  }));

test("parse_document：输入 schema 拒绝空路径", () => {
  assert.equal(parseDocumentInputSchema.safeParse({ file_path: "" }).success, false);
  assert.equal(parseDocumentInputSchema.safeParse({ file_path: "/tmp/a.docx" }).success, true);
});

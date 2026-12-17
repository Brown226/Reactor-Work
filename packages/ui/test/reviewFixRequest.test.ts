/**
 * 「对已采纳的问题做修改」指令的组装（`npx tsx --test packages/ui/test/reviewFixRequest.test.ts`）。
 *
 * 这条指令是**用户拍板的意志**传达到执行端的唯一通道：条目少了，用户以为改了却没改；
 * 片段抄错，工具就定位不到；工具名写错，模型会拿别的办法（重写文档）去凑。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildReviewFixPrompt,
  canAdoptReviewIssue,
  groupReviewMarksBySource,
} from "../src/review/reviewFixRequest.js";
import { useReviewMarksStore, type ReviewMark } from "../src/store/reviewMarksStore.js";

function mark(overrides: Partial<ReviewMark> = {}): ReviewMark {
  return {
    key: "text:10:PUNCT-001",
    code: "标点-001",
    title: "标点",
    severity: "warning",
    quoted: "退出安装向导。、",
    matchedOccurrence: 1,
    message: "句末「。」之后多出一个顿号",
    suggestion: "删除多余的「、」",
    line: 91,
    sourcePath: "E:/docs/说明书.docx",
    textPath: "/tmp/review-text/abc.md",
    markedAt: 1,
    ...overrides,
  };
}

test("指令包含工具名、逐条片段与建议，并明确「保持格式、另存副本」", () => {
  const prompt = buildReviewFixPrompt([mark()]);
  assert.ok(prompt);
  assert.match(prompt, /docx_patch/);
  assert.match(prompt, /保持原有格式/);
  assert.match(prompt, /另存为副本/);
  assert.match(prompt, /E:\/docs\/说明书\.docx/);
  assert.match(prompt, /退出安装向导。、/);
  assert.match(prompt, /删除多余的「、」/);
  assert.match(prompt, /第 91 行/);
  assert.match(prompt, /共 1 条/);
});

test("多条按用户拍板顺序编号；多次出现的片段带上第几次", () => {
  const prompt = buildReviewFixPrompt([
    mark({ markedAt: 1, code: "标点-001" }),
    mark({
      key: "text:99:CONSISTENCY",
      markedAt: 2,
      code: "一致性",
      quoted: "DN200",
      matchedOccurrence: 3,
      suggestion: null,
    }),
  ]);
  assert.ok(prompt);
  assert.match(prompt, /共 2 条/);
  assert.ok(prompt.indexOf("退出安装向导。、") < prompt.indexOf("DN200"), "顺序 = 拍板顺序");
  assert.match(prompt, /第 3 次出现/);
  // 没有建议时不许编一个改法：明确让模型按描述最小改动、拿不准就跳过
  assert.match(prompt, /无法确定时跳过并说明/);
});

test("采纳准入：只允许有可执行建议的 .docx 条目，其它文件给出跳过说明", () => {
  assert.equal(canAdoptReviewIssue(mark()), true);
  assert.equal(canAdoptReviewIssue(mark({ sourcePath: "E:/说明.pdf" })), false);
  assert.equal(canAdoptReviewIssue(mark({ suggestion: "需人工确认" })), false);
  assert.equal(canAdoptReviewIssue(mark({ quoted: "" })), false);

  const prompt = buildReviewFixPrompt([mark({ sourcePath: "E:/说明.pdf" })]);
  assert.ok(prompt);
  assert.doesNotMatch(prompt, /逐条用 `docx_patch`/);
  assert.match(prompt, /不要对它使用 `docx_patch`/);
});

test("采纳标记按会话 scope 隔离：切换 scope 清空上一会话标记，同 scope 保留", () => {
  const store = useReviewMarksStore.getState();
  store.ensureScope("session-a");
  store.toggle(mark() as never, 1);
  assert.equal(Object.keys(useReviewMarksStore.getState().marks).length, 1);
  useReviewMarksStore.getState().ensureScope("session-a");
  assert.equal(Object.keys(useReviewMarksStore.getState().marks).length, 1);
  useReviewMarksStore.getState().ensureScope("session-b");
  assert.equal(Object.keys(useReviewMarksStore.getState().marks).length, 0);
  useReviewMarksStore.getState().clear();
});

test("批量采纳：一次提交完成全部采纳/取消，混合状态只补未采纳项", () => {
  const store = useReviewMarksStore.getState();
  store.ensureScope("session-batch");
  const a = mark({ key: "batch:a", markedAt: 0 });
  const b = mark({ key: "batch:b", markedAt: 0 });
  store.toggle(a as never, 50);
  store.toggleMany([a, b] as never, 100);
  const mixed = useReviewMarksStore.getState().marks;
  assert.equal(mixed["batch:a"]!.markedAt, 50, "已采纳项不重复改写时间");
  assert.equal(mixed["batch:b"]!.markedAt, 100);
  store.toggleMany([a, b] as never, 200);
  assert.equal(Object.keys(useReviewMarksStore.getState().marks).length, 0);
  store.clear();
});
test("采纳标记按 scope 落 sessionStorage，重载后可恢复", () => {
  const memory = new Map<string, string>();
  const previousWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    sessionStorage: {
      getItem: (key: string) => (memory.has(key) ? (memory.get(key) as string) : null),
      setItem: (key: string, value: string) => {
        memory.set(key, value);
      },
      removeItem: (key: string) => {
        memory.delete(key);
      },
    },
  };
  try {
    const store = useReviewMarksStore.getState();
    store.ensureScope("session-persist");
    store.toggle(mark({ key: "persist:a" }) as never, 10);
    assert.equal(useReviewMarksStore.getState().marks["persist:a"]?.markedAt, 10);
    const raw = memory.get("reactor:review-marks:session-persist");
    assert.ok(raw && raw.includes("persist:a"));
    useReviewMarksStore.getState().ensureScope("session-other");
    assert.equal(Object.keys(useReviewMarksStore.getState().marks).length, 0);
    useReviewMarksStore.getState().ensureScope("session-persist");
    assert.equal(useReviewMarksStore.getState().marks["persist:a"]?.markedAt, 10);
    useReviewMarksStore.getState().clear();
    assert.equal(memory.has("reactor:review-marks:session-persist"), false);
  } finally {
    useReviewMarksStore.getState().clear();
    useReviewMarksStore.getState().ensureScope("session-after-persist");
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = previousWindow;
  }
});

test("跨文件分组；没有标记时不生成指令", () => {
  const groups = groupReviewMarksBySource([
    mark({ key: "a", sourcePath: "E:/a.docx" }),
    mark({ key: "b", sourcePath: "E:/b.docx" }),
    mark({ key: "c", sourcePath: "E:/a.docx" }),
  ]);
  assert.deepEqual(
    groups.map((group) => [group.sourcePath, group.marks.length]),
    [
      ["E:/a.docx", 2],
      ["E:/b.docx", 1],
    ],
  );
  assert.equal(buildReviewFixPrompt([]), null);
});

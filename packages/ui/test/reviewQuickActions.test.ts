/**
 * 办公档常驻审查卡片的纯数据回归（`npx tsx --test packages/ui/test/reviewQuickActions.test.ts`）。
 *
 * 审查档并入办公档后，这 6 张卡固定出现在办公档草稿区，不再有独立模式兜底。
 * 卡片必须与「固定菜单」的语义一致：综合审查为默认入口，其余 5 个专项齐全、自带 review 池标签、
 * 每张硬绑定 `review-skills` 的技能。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { reviewQuickActionPrompts } from "../src/v4/reviewQuickActionPrompts.js";

test("审查卡片：综合审查默认入口 + 5 个专项，全部标记为 review 池", () => {
  assert.equal(reviewQuickActionPrompts.length, 6);
  assert.ok(reviewQuickActionPrompts.every((card) => card.mode === "review"));
  assert.deepEqual(
    reviewQuickActionPrompts.map((card) => card.id),
    [
      "review-type-comprehensive",
      "review-type-proofread",
      "review-type-consistency",
      "review-type-compare",
      "review-type-contract",
      "review-type-standard-ref",
    ],
  );
});

test("审查卡片：每张都带 $<skill> 引用，且与 skill 字段一致", () => {
  for (const card of reviewQuickActionPrompts) {
    for (const prompt of [card.prompt.cn, card.prompt.en]) {
      assert.ok(
        prompt?.startsWith(`$${card.skill} `),
        `${card.id} 的提示词未以 $${card.skill} 开头`,
      );
    }
  }
});

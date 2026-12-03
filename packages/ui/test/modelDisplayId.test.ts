/**
 * 模型展示名截断（`npx tsx --test test/modelDisplayId.test.ts`，需在 packages/ui 目录下执行）。
 *
 * 覆盖企业服务端 `模型名@模型ID` 下发标识的展示规则：
 * 1. 展示层只取 @ 之前的可读名，避免把 UUID 尾串露给用户；
 * 2. 普通模型 ID（无 @）原样返回；
 * 3. @ 出现在开头或没有可读前缀时保留原值，不显示成空。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { formatModelDisplayId } from "../src/lib/providerSettingsFormTypes.js";

test("截掉企业服务端拼的 @模型ID 尾串", () => {
  assert.equal(
    formatModelDisplayId("step-5@65c75412-0746-4788-9452-eb7a6caa5af4"),
    "step-5",
  );
  assert.equal(
    formatModelDisplayId("step-3.7-flash@6d6713b9-3413-4f07-8412-f757930c9576"),
    "step-3.7-flash",
  );
});

test("普通模型 ID 原样返回", () => {
  assert.equal(formatModelDisplayId("gpt-4o"), "gpt-4o");
  assert.equal(formatModelDisplayId("claude-sonnet-4-5"), "claude-sonnet-4-5");
});

test("没有可读前缀时保留原值，不显示成空", () => {
  assert.equal(formatModelDisplayId("@abc-123"), "@abc-123");
  assert.equal(formatModelDisplayId("@"), "@");
});

test("多个 @ 时只截最后一个之后的部分", () => {
  assert.equal(formatModelDisplayId("vendor/model@team@uuid-1"), "vendor/model@team");
});

/**
 * 壁纸自动轮换的纯逻辑回归（`npx tsx --test packages/ui/test/backgroundRotation.test.ts`）。
 *
 * 只测不依赖位图资源的 `backgroundRotation.ts`：`backgroundTheme.ts` 顶部 import 了
 * `.jpg` 资源，Node 直接加载会报 ERR_MODULE_NOT_FOUND，故归一化逻辑不在这里覆盖。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  BACKGROUND_ROTATION_HOUR_OPTIONS,
  BACKGROUND_ROTATION_POOL,
  nextRotationPreset,
  rotationIntervalMs,
} from "../src/lib/backgroundRotation.js";

test("间隔选项：关闭 + 1/3/6/12/24 小时", () => {
  assert.deepEqual([...BACKGROUND_ROTATION_HOUR_OPTIONS], [0, 1, 3, 6, 12, 24]);
});

test("轮换池只含 6 张风景壁纸，不含渐变族与 none", () => {
  assert.equal(BACKGROUND_ROTATION_POOL.length, 6);
  for (const id of BACKGROUND_ROTATION_POOL) {
    assert.ok(!["none", "mist", "sky", "dusk", "dune", "basalt"].includes(id), `非法入池：${id}`);
  }
});

test("下一张按池顺序循环，池外取值从第一张开始", () => {
  const first = BACKGROUND_ROTATION_POOL[0]!;
  const second = BACKGROUND_ROTATION_POOL[1]!;
  const last = BACKGROUND_ROTATION_POOL[BACKGROUND_ROTATION_POOL.length - 1]!;
  assert.equal(nextRotationPreset(first), second);
  assert.equal(nextRotationPreset(last), first);
  assert.equal(nextRotationPreset("none"), first);
  assert.equal(nextRotationPreset("mist"), first);
});

test("间隔换算成毫秒；负数按 0 处理", () => {
  assert.equal(rotationIntervalMs(1), 3_600_000);
  assert.equal(rotationIntervalMs(24), 86_400_000);
  assert.equal(rotationIntervalMs(-3), 0);
});

/**
 * 组织策略里「电脑控制」字段的纯逻辑回归。
 *
 * 为什么值得钉：`computerUseAllowed` 是端侧唯一决定电脑控制能否使用/显示的开关，
 * 缺字段、老服务端、类型不对都必须 fail-closed（禁止）。写反就是一次不会报错的静默放权。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_REACTOR_DESKTOP_POLICY,
  normalizeReactorDesktopPolicy,
} from "../src/desktopPolicy.js";

test("默认策略：电脑控制禁止", () => {
  assert.equal(DEFAULT_REACTOR_DESKTOP_POLICY.computerUseAllowed, false);
});

test("normalizeReactorDesktopPolicy：缺字段默认禁止", () => {
  assert.equal(normalizeReactorDesktopPolicy({}).computerUseAllowed, false);
  assert.equal(normalizeReactorDesktopPolicy(null).computerUseAllowed, false);
});

test("normalizeReactorDesktopPolicy：只有显式 true 才允许", () => {
  assert.equal(
    normalizeReactorDesktopPolicy({ computerUseAllowed: true }).computerUseAllowed,
    true,
  );
  for (const value of [false, "true", 1, {}, [], undefined]) {
    assert.equal(
      normalizeReactorDesktopPolicy({ computerUseAllowed: value }).computerUseAllowed,
      false,
      `computerUseAllowed=${JSON.stringify(value)} 应按禁止处理`,
    );
  }
});

test("默认策略：浏览器控制禁止", () => {
  assert.equal(DEFAULT_REACTOR_DESKTOP_POLICY.browserUseAllowed, false);
});

test("normalizeReactorDesktopPolicy：浏览器控制缺字段默认禁止，只有显式 true 才允许", () => {
  assert.equal(normalizeReactorDesktopPolicy({}).browserUseAllowed, false);
  assert.equal(normalizeReactorDesktopPolicy(null).browserUseAllowed, false);
  assert.equal(normalizeReactorDesktopPolicy({ browserUseAllowed: true }).browserUseAllowed, true);
  for (const value of [false, "true", 1, {}, [], undefined]) {
    assert.equal(
      normalizeReactorDesktopPolicy({ browserUseAllowed: value }).browserUseAllowed,
      false,
      `browserUseAllowed=${JSON.stringify(value)} 应按禁止处理`,
    );
  }
});

test("浏览器控制与电脑控制相互独立", () => {
  const a = normalizeReactorDesktopPolicy({ browserUseAllowed: true, computerUseAllowed: false });
  assert.equal(a.browserUseAllowed, true);
  assert.equal(a.computerUseAllowed, false);
  const b = normalizeReactorDesktopPolicy({ browserUseAllowed: false, computerUseAllowed: true });
  assert.equal(b.browserUseAllowed, false);
  assert.equal(b.computerUseAllowed, true);
});

test("插件可用性：默认不限制，缺字段/坏数据都不放大限制", () => {
  assert.deepEqual(DEFAULT_REACTOR_DESKTOP_POLICY.blockedPlugins, []);
  assert.deepEqual(normalizeReactorDesktopPolicy({}).blockedPlugins, []);
  assert.deepEqual(normalizeReactorDesktopPolicy(null).blockedPlugins, []);
  assert.deepEqual(
    normalizeReactorDesktopPolicy({ blockedPlugins: "not-array" }).blockedPlugins,
    [],
  );
});

test("插件可用性：只收非空字符串，去重保序", () => {
  const p = normalizeReactorDesktopPolicy({
    blockedPlugins: ["a@x", "", "b@x", "a@x", 42, null, "c@x"],
  });
  assert.deepEqual(p.blockedPlugins, ["a@x", "b@x", "c@x"]);
});

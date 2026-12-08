/**
 * 组织策略里「开发能力」字段的纯逻辑回归。
 *
 * 为什么值得钉：`developmentAllowed` 决定端侧是否渲染终端/Git/命令详情等开发面板，
 * 后续执行侧也据此收紧工具面。缺字段、老服务端、类型不对都必须 fail-closed（按办公账号处理）；
 * 写反就是一次不会报错的静默放权。
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_REACTOR_DESKTOP_POLICY,
  normalizeReactorDesktopPolicy,
} from "../src/desktopPolicy.js";

test("默认策略：开发能力关闭", () => {
  assert.equal(DEFAULT_REACTOR_DESKTOP_POLICY.developmentAllowed, false);
});

test("normalizeReactorDesktopPolicy：缺字段默认关闭", () => {
  assert.equal(normalizeReactorDesktopPolicy({}).developmentAllowed, false);
  assert.equal(normalizeReactorDesktopPolicy(null).developmentAllowed, false);
});

test("normalizeReactorDesktopPolicy：只有显式 true 才允许", () => {
  assert.equal(
    normalizeReactorDesktopPolicy({ developmentAllowed: true }).developmentAllowed,
    true,
  );
  for (const value of [false, "true", 1, {}, [], undefined]) {
    assert.equal(
      normalizeReactorDesktopPolicy({ developmentAllowed: value }).developmentAllowed,
      false,
      `developmentAllowed=${JSON.stringify(value)} 应按办公账号处理`,
    );
  }
});

test("开发能力与可用界面档位独立解析", () => {
  const policy = normalizeReactorDesktopPolicy({
    developmentAllowed: true,
    allowedInterfaceModes: ["office", "coding"],
  });
  assert.equal(policy.developmentAllowed, true);
  assert.deepEqual(policy.allowedInterfaceModes, ["office", "coding"]);

  const officeOnly = normalizeReactorDesktopPolicy({
    developmentAllowed: false,
    allowedInterfaceModes: ["office"],
  });
  assert.equal(officeOnly.developmentAllowed, false);
  assert.deepEqual(officeOnly.allowedInterfaceModes, ["office"]);
});

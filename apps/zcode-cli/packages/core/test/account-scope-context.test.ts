/**
 * 办公账号能力边界段的回归测试。
 *
 * 守的边界：`developmentAllowed !== true` 时上下文注入能力边界说明，模型一开始就不越权；
 * 开发者账号与无策略场景不注入（行为与改造前一致）。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { resolveAccountScope } from "../src/permission/service.js";
import { buildAccountScopeSection } from "../src/context/sections/account-scope.js";

function source(developmentAllowed: boolean | undefined) {
  return {
    current: () =>
      developmentAllowed === undefined
        ? null
        : ({
            developmentAllowed,
            commandBlacklist: [],
            egressAllowlist: [],
            quota: { monthlyTokenLimit: null, alertThresholds: [] },
            allowedInterfaceModes: [],
            computerUseAllowed: false,
            managedMcp: { servers: [] },
          } as never),
  };
}

test("账号能力：办公账号解析为 office，开发者与无策略解析为 developer", () => {
  assert.equal(resolveAccountScope(source(false)), "office");
  assert.equal(resolveAccountScope(source(true)), "developer");
  assert.equal(resolveAccountScope(source(undefined)), "developer");
  assert.equal(resolveAccountScope(undefined), "developer");
});

test("能力边界段：进 system、声明不支持的能力", () => {
  const section = buildAccountScopeSection();
  assert.equal(section.source, "account_scope");
  assert.equal(section.injectionTarget, "system");
  assert.equal(section.cacheHint, "stable");
  assert.match(section.content, /本系统不支持/);
  assert.match(section.content, /不部署、发布/);
});

test("能力边界段：不暴露账号分级", () => {
  const content = buildAccountScopeSection().content;
  // 对外统一说「系统不支持」，不能出现开发者/办公账号的区分，也不能引导联系管理员开通。
  for (const banned of ["开发者账号", "办公账号", "developer account", "office account", "联系管理员", "管理员开通"]) {
    assert.ok(!content.includes(banned), `不应出现「${banned}」`);
  }
});

test("能力边界段：同时说明可正常使用的能力，避免误伤四件套", () => {
  const content = buildAccountScopeSection().content;
  for (const capability of ["docx", "xlsx", "pptx", "pdf", "知识库", "工程软件连接器"]) {
    assert.ok(content.includes(capability), `${capability} 应保留`);
  }
});

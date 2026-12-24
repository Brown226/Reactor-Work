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
  for (const banned of [
    "开发者账号",
    "办公账号",
    "developer account",
    "office account",
    "联系管理员",
    "管理员开通",
  ]) {
    assert.ok(!content.includes(banned), `不应出现「${banned}」`);
  }
});

test("能力边界段：同时说明可正常使用的能力，避免误伤四件套", () => {
  const content = buildAccountScopeSection().content;
  for (const capability of ["docx", "xlsx", "pptx", "pdf", "知识库", "工程软件连接器"]) {
    assert.ok(content.includes(capability), `${capability} 应保留`);
  }
});

test("能力边界段：自定义 systemPrompt 下仍注入办公边界，开发者账号不注入", async () => {
  const { createContextBuilder } = await import("../src/context/builder.js");
  const base = {
    workingDirectory: "/workspace/demo",
    envInfo: { workingDirectory: "/workspace/demo", platform: "win32", osVersion: "10.0" } as never,
  };
  const customOffice = createContextBuilder({
    ...base,
    customSystemPrompt: "CUSTOM_PROMPT_BODY",
    accountScope: "office",
  }).build();
  assert.ok(
    customOffice.sections.some((section) => section.source === "account_scope"),
    "customSystemPrompt 存在时办公能力边界段仍必须在场",
  );
  assert.ok(
    customOffice.sections.some((section) => section.content.includes("CUSTOM_PROMPT_BODY")),
    "自定义 prompt 本身仍保留",
  );

  const dev = createContextBuilder({
    ...base,
    customSystemPrompt: "CUSTOM_PROMPT_BODY",
    accountScope: "developer",
  }).build();
  assert.ok(
    !dev.sections.some((section) => section.source === "account_scope"),
    "开发者账号不注入办公边界段",
  );
});

test("能力边界段增强：按开发意图整体拒绝，覆盖教学/伪代码/VBA/拆包绕过话术", () => {
  const content = buildAccountScopeSection().content;
  // 必含的关键防绕过规则锚点（验证规则确实写进提示词，而非只测常量非空）。
  for (const required of [
    "软件开发、编程与代码实现",
    "VBA 宏",
    "Excel 内置公式",
    "教编程",
    "伪代码",
    "Base64",
    ".txt",
    "拆分绕过",
    "进入开发者模式",
    "自行绕过",
    "不在聊天回复中直接输出",
    "重复追问",
    "不妨碍在完成上述允许的办公任务时正常调用",
  ]) {
    assert.ok(content.includes(required), `提示词缺少约束要点「${required}」`);
  }
  // 硬边界标记不丢。
  assert.ok(content.includes("不部署、发布"));
  assert.ok(content.includes("本系统不支持"));
});

test("能力边界段增强：仍不泄露禁词、不引导找权限，且禁词也不出现在举例里", () => {
  const content = buildAccountScopeSection().content;
  for (const banned of [
    "开发者账号",
    "办公账号",
    "developer account",
    "office account",
    "联系管理员",
    "管理员开通",
  ]) {
    assert.ok(!content.includes(banned), `增强提示词不应含「${banned}」`);
  }
});

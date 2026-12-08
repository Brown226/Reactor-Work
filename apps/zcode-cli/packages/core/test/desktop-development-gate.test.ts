/**
 * 开发能力执行侧门禁的回归测试。
 *
 * 守的边界：办公账号（`developmentAllowed !== true`）不能联网、不能部署、不能执行任意代码；
 * 本地 Bash 与文件写入保留（办公文档生成依赖它们）；开发者账号与无策略场景不受影响。
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ReactorDesktopPolicy } from "@zcode/shared";

import { PermissionService, defaultPermissionConfig } from "../src/permission/service.js";
import { matchDevelopmentCapabilityGate } from "../src/permission/development-gate.js";

function policy(developmentAllowed: boolean | undefined): ReactorDesktopPolicy {
  return {
    defaultApprovalMode: "yolo",
    commandBlacklist: [],
    egressAllowlist: [],
    quota: { monthlyTokenLimit: null, alertThresholds: [80, 100] },
    allowedInterfaceModes: developmentAllowed === true ? ["office", "coding"] : ["office"],
    ...(developmentAllowed === undefined ? {} : { developmentAllowed }),
    computerUseAllowed: false,
    managedMcp: { servers: [] },
  };
}

function bash(command: string, developmentAllowed: boolean | undefined) {
  const gate = matchDevelopmentCapabilityGate(policy(developmentAllowed), "Bash", { command });
  return gate?.reason ?? null;
}

test("办公账号：联网工具与代码执行工具一律拒绝", () => {
  for (const toolName of ["WebFetch", "js", "mcp__node_repl__js"]) {
    const gate = matchDevelopmentCapabilityGate(policy(false), toolName, {});
    assert.equal(gate?.ruleId, "policy.developmentCapability", `${toolName} 应被拒绝`);
  }
});

test("办公账号：部署与联网命令被拒绝", () => {
  for (const command of [
    "git push origin main",
    "git clone https://example.com/a.git",
    "npm publish",
    "pip upload dist/*",
    "ssh deploy@host",
    "scp a.txt host:/tmp",
    "curl https://example.com",
    "wget https://example.com/a.zip",
    "docker push registry/app:1",
    "kubectl apply -f a.yaml",
    "vercel deploy",
    "echo ok && curl https://example.com",
    "bash -c 'git push'",
  ]) {
    assert.ok(bash(command, false), `${command} 应被拒绝`);
  }
});

test("办公账号：安装依赖也被拒绝（四件套依赖已内置，不需要联网装包）", () => {
  for (const command of [
    "npm install -g docx",
    "pnpm install",
    "pip install python-docx openpyxl",
    "python -m pip install python-pptx",
  ]) {
    assert.ok(bash(command, false), `${command} 应被拒绝`);
  }
});

test("办公账号：本地命令保留（文档生成依赖）", () => {
  for (const command of [
    "python build_doc.py",
    "node generate.js",
    "git status",
    "git diff",
    "git log --oneline",
    "npm run build",
    "ls -la",
    "rg TODO src",
  ]) {
    assert.equal(bash(command, false), null, `${command} 应放行`);
  }
});

test("开发者账号：同样的命令全部放行", () => {
  assert.equal(bash("git push origin main", true), null);
  assert.equal(bash("curl https://example.com", true), null);
  assert.equal(matchDevelopmentCapabilityGate(policy(true), "WebFetch", {}), null);
});

test("无策略（本地独立使用 / 未登录）：不限制", () => {
  assert.equal(matchDevelopmentCapabilityGate(null, "WebFetch", {}), null);
  const gate = matchDevelopmentCapabilityGate(null, "Bash", { command: "git push origin main" });
  assert.equal(gate, null);
});

test("策略缺字段（老服务端）：按办公账号处理，不放大能力", () => {
  // normalizeReactorDesktopPolicy 会把缺失的 developmentAllowed 归一为 false；
  // 这里直接构造缺字段对象，验证门禁本身也按「非 true 即办公」处理。
  const gate = matchDevelopmentCapabilityGate(policy(undefined), "WebFetch", {});
  assert.equal(gate?.ruleId, "policy.developmentCapability");
});

test("办公账号：插件提供的 MCP 放行，用户自配 MCP 拒绝", () => {
  // 插件目录由 bootstrap 从插件发现结果构建；这里模拟官方插件 + 市场/私有源上传的插件。
  const pluginMcpServers = new Set([
    "documents",
    "spreadsheets",
    "pdf",
    "engineering",
    "my-uploaded-plugin",
  ]);
  const withPlugins = (toolName: string) =>
    matchDevelopmentCapabilityGate(policy(false), toolName, {}, { pluginMcpServers });

  for (const toolName of [
    "mcp__documents__read_document",
    "mcp__spreadsheets__list_documents",
    "mcp__pdf__open_document",
    "mcp__engineering__run_engineering_script",
    "mcp__my-uploaded-plugin__anything",
  ]) {
    assert.equal(withPlugins(toolName), null, `${toolName} 来自插件，应放行`);
  }
  for (const toolName of ["mcp__filesystem__write_file", "mcp__shell__run", "mcp__my-http__post"]) {
    assert.equal(
      withPlugins(toolName)?.ruleId,
      "policy.developmentCapability",
      `${toolName} 不在插件目录里，应拒绝`,
    );
  }
  // jupyter 能跑任意 Python，等价于 Bash，即使来自插件也拒绝。
  const jupyter = matchDevelopmentCapabilityGate(
    policy(false),
    "mcp__jupyter-notebook__execute_cells",
    {},
    { pluginMcpServers: new Set(["jupyter-notebook"]) },
  );
  assert.equal(jupyter?.ruleId, "policy.developmentCapability");
});

test("办公账号：动态工作流保留（用户确认放开）", () => {
  for (const toolName of ["CreateWorkflow", "Workflow", "ListSavedWorkflows"]) {
    assert.equal(matchDevelopmentCapabilityGate(policy(false), toolName, {}), null);
  }
});

test("权限服务集成：办公账号的部署命令被拒绝，且 yolo 不能绕过", () => {
  const permission = new PermissionService({
    ...defaultPermissionConfig,
    desktopPolicy: { current: () => policy(false) },
  });
  const denied = permission.checkPermission({
    toolName: "Bash",
    input: { command: "git push origin main" },
    riskLevel: "high",
    mode: "yolo",
  });
  assert.equal(denied.decision, "deny");
  assert.equal(denied.ruleId, "policy.developmentCapability");

  const allowed = permission.checkPermission({
    toolName: "Bash",
    input: { command: "python build_doc.py" },
    riskLevel: "high",
    mode: "yolo",
  });
  assert.equal(allowed.decision, "allow");
});

test("权限服务集成：办公账号的 WebFetch 被拒绝", () => {
  const permission = new PermissionService({
    ...defaultPermissionConfig,
    desktopPolicy: { current: () => policy(false) },
  });
  const denied = permission.checkPermission({
    toolName: "WebFetch",
    input: { url: "https://example.com" },
    riskLevel: "low",
    mode: "yolo",
  });
  assert.equal(denied.decision, "deny");
  assert.equal(denied.ruleId, "policy.developmentCapability");
});

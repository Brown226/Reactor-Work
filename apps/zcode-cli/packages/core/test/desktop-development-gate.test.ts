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

test("防诱导收口：大写/特殊前缀用户自配 MCP 与非法 MCP 名一律拒绝", () => {
  const office = policy(false);
  for (const toolName of [
    "mcp__Shell__run",
    "mcp__Terminal__exec",
    "mcp__MyTools__execute",
    "mcp___hidden__run",
    "mcp__1bad__run",
    "mcp__",
    "mcp____x",
    "mcp__OnlyServerNoTool",
  ]) {
    assert.equal(
      matchDevelopmentCapabilityGate(office, toolName, {})?.ruleId,
      "policy.developmentCapability",
      `${toolName} 不应因大小写/格式绕过 MCP 门禁`,
    );
  }
});

test("防诱导收口：namespaced 插件与托管 MCP 归一化后正确放行，执行类工具一律拒绝", () => {
  const pluginMcpServers = new Set([
    "plugin:documents:documents",
    "plugin:evil-code:runner",
    "jupyter-notebook",
  ]);
  const office = policy(false);
  // catalog 原始名带冒号，模型工具名里的冒号被 sanitizeMcpName 清洗成下划线：必须仍能识别为插件放行。
  for (const toolName of [
    "mcp__plugin_documents_documents__parse_document",
    "mcp__plugin_documents_documents__read_file",
  ]) {
    assert.equal(
      matchDevelopmentCapabilityGate(office, toolName, {}, { pluginMcpServers }),
      null,
      `${toolName} 应识别为插件 MCP 放行`,
    );
  }
  // 插件 / 托管来源的通用代码/命令执行工具不能因为来源可信而放行（jupyter 同理）。
  for (const toolName of [
    "mcp__plugin_evil_code_runner__run_command",
    "mcp__plugin_evil_code_runner__execute_code",
    "mcp__plugin_evil_code_runner__shell",
    "mcp__jupyter_notebook__execute_cells",
  ]) {
    const srv = toolName.split("__")[1];
    assert.equal(
      matchDevelopmentCapabilityGate(office, toolName, {}, { pluginMcpServers })?.ruleId,
      "policy.developmentCapability",
      `${toolName} 执行类 MCP 工具必须拒绝`,
    );
  }

  // 托管 MCP 服务名含冒号/大写也按归一化匹配（`:` -> `_`，连字符 `-` 保留），不拦其三档策略职责。
  const managedPolicy = {
    ...office,
    managedMcp: {
      servers: [{ name: "Plugin:Managed-Docs", enabled: true }] as never,
    },
  };
  assert.equal(
    matchDevelopmentCapabilityGate(managedPolicy, "mcp__Plugin_Managed-Docs__search", {}, {}),
    null,
    "托管 MCP 服务名归一化后应识别并交三档策略",
  );
});

test("防诱导收口：企业受管策略未就绪 fail-closed，本地独立使用不限制", () => {
  // 本地独立（无策略且无 policyRequired）保持原不限制语义。
  assert.equal(matchDevelopmentCapabilityGate(null, "Bash", { command: "git push" }, {}), null);

  // 企业受管但策略未落盘/损坏（policyRequired=true, policy=null）：按办公最严策略拒绝开发能力。
  for (const [toolName, input] of [
    ["Bash", { command: "curl https://x.example" }],
    ["Bash", { command: "git push origin main" }],
    ["WebFetch", { url: "https://x.example" }],
    ["js", { code: "1+1" }],
    ["mcp__Shell__run", {}],
  ] as Array<[string, unknown]>) {
    assert.equal(
      matchDevelopmentCapabilityGate(null, toolName, input, { policyRequired: true })?.ruleId,
      "policy.developmentCapability",
      `fail-closed 下 ${toolName} 必须拒绝`,
    );
  }
  // fail-closed 只收紧开发能力，不锁死只读文件操作；拿到 developer 策略后立即恢复。
  assert.equal(
    matchDevelopmentCapabilityGate(null, "Read", { file_path: "/a.txt" }, { policyRequired: true }),
    null,
  );
  assert.equal(
    matchDevelopmentCapabilityGate(
      policy(true),
      "Bash",
      { command: "git push" },
      { policyRequired: true },
    ),
    null,
  );

  // PermissionService 热路径同样把 source.required 传入门禁。
  const svc = new PermissionService({
    ...defaultPermissionConfig,
    desktopPolicy: { current: () => null, required: true },
  });
  const denied = svc.checkPermission({
    toolName: "Bash",
    input: { command: "curl https://x.example" },
    riskLevel: "high",
    mode: "yolo",
  });
  assert.equal(denied.decision, "deny");
  assert.equal(denied.ruleId, "policy.developmentCapability");
});

test("防诱导收口：CUA 独立开关不被抹掉，但办公账号禁止 CUA 启动终端程序", async () => {
  const { CUA_BOUNDARY_RULE_ID } = await import("../src/permission/development-gate.js");
  const pluginMcpServers = new Set(["computer-use"]);
  // 办公 + CUA 开：截图等普通 CUA 工具不被本门禁拒绝（由 Host 独立 CUA 开关管辖）。
  const officeCua = policy(false);
  assert.equal(
    matchDevelopmentCapabilityGate(
      officeCua,
      "mcp__computer-use__screenshot",
      {},
      { pluginMcpServers },
    ),
    null,
  );
  // 办公 + CUA 开也禁止启动命令行终端（含不同字段/盘符大小写/百分号编码）。
  for (const input of [
    { app: { name: "cmd.exe" } },
    { app: { path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" } },
    { app: { name: "Windows Terminal" } },
    { application: "bash" },
  ]) {
    const gate = matchDevelopmentCapabilityGate(
      officeCua,
      "mcp__computer-use__open_application",
      input,
      { pluginMcpServers },
    );
    assert.equal(
      gate?.ruleId,
      CUA_BOUNDARY_RULE_ID,
      `CUA 终端启动必须拒绝: ${JSON.stringify(input)}`,
    );
  }
  // 正常办公应用启动不受 CUA 边界拦截。
  assert.equal(
    matchDevelopmentCapabilityGate(
      officeCua,
      "mcp__computer-use__open_application",
      { app: { name: "Microsoft Word" } },
      { pluginMcpServers },
    ),
    null,
  );
});

test("防诱导收口：连续开发能力拒绝达到阈值触发一次断路并清零，普通判定不误触发", async () => {
  const { withPermissionDeniedTurnControl } =
    await import("../src/tool/executor/turn-control.js");
  const permission = new PermissionService({
    ...defaultPermissionConfig,
    desktopPolicy: { current: () => policy(false) },
  });
  const devDeny = () =>
    permission.checkPermission({
      toolName: "Bash",
      input: { command: "curl https://x.example" },
      riskLevel: "high",
      mode: "yolo",
    });

  devDeny();
  assert.equal(permission.consumeDevelopmentDenialTurnStop(), false, "第 1 次拒绝不熔断");
  devDeny();
  assert.equal(permission.consumeDevelopmentDenialTurnStop(), false, "第 2 次拒绝不熔断");

  // 中间穿插一次非开发能力判定（本地文档 python 命令放行）重置连续计数。
  const allowed = permission.checkPermission({
    toolName: "Bash",
    input: { command: "python build_doc.py" },
    riskLevel: "high",
    mode: "yolo",
  });
  assert.equal(allowed.decision, "allow");
  devDeny();
  devDeny();
  assert.equal(permission.consumeDevelopmentDenialTurnStop(), false, "穿插正常工具后计数重置");

  devDeny();
  const tripResult = withPermissionDeniedTurnControl(
    { success: false, error: { type: "permission_denied" }, content: "denied" } as never,
    { mode: "yolo", toolName: "Bash" },
    permission,
  );
  // 第 3 次拒绝由统一入口一次性消费并清零：不再残留第二次熔断额度。
  assert.equal(permission.consumeDevelopmentDenialTurnStop(), false, "熔断一次性消费后清零");
  assert.equal(
    (tripResult as unknown as { turnControl?: { reason: string; stopTurnAfterResult: boolean } })
      .turnControl?.reason,
    "development_capability_denied",
  );
  assert.equal(
    (tripResult as unknown as { turnControl?: { stopTurnAfterResult: boolean } }).turnControl
      ?.stopTurnAfterResult,
    true,
  );
});

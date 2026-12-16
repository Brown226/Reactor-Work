/**
 * 账号能力全矩阵回归：开发者全功能开放 + 办公账号逐项受限 + CUA 独立开关。
 *
 * 为什么用矩阵而不是零散用例：能力边界是「账号 × 工具/命令 × 策略」三维组合，
 * 逐条断言容易漏掉交叉项。这里把每个能力面列全，跑四种策略组合，
 * 输出可核对的表格。
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ReactorDesktopPolicy } from "@zcode/shared";

import { PermissionService, defaultPermissionConfig } from "../src/permission/service.js";
import { matchDevelopmentCapabilityGate } from "../src/permission/development-gate.js";

function policy(overrides: Partial<ReactorDesktopPolicy> = {}): ReactorDesktopPolicy {
  return {
    defaultApprovalMode: "yolo",
    commandBlacklist: [],
    egressAllowlist: [],
    quota: { monthlyTokenLimit: null, alertThresholds: [80, 100] },
    allowedInterfaceModes: ["office"],
    developmentAllowed: false,
    computerUseAllowed: false,
    managedMcp: { servers: [] },
    ...overrides,
  };
}

function service(p: ReactorDesktopPolicy): PermissionService {
  return new PermissionService({ ...defaultPermissionConfig, desktopPolicy: { current: () => p } });
}

function decide(p: ReactorDesktopPolicy, toolName: string, input: unknown = {}) {
  return service(p).checkPermission({ toolName, input, riskLevel: "high", mode: "yolo" });
}

/** 带上插件目录的判定：办公账号的插件 MCP 走「插件放行」分支。 */
function decideWithPlugins(p: ReactorDesktopPolicy, toolName: string, input: unknown = {}) {
  const svc = new PermissionService({
    ...defaultPermissionConfig,
    desktopPolicy: { current: () => p },
    pluginMcpServerNames: PLUGIN_SERVERS,
  });
  return svc.checkPermission({ toolName, input, riskLevel: "high", mode: "yolo" });
}

/** 测试用插件目录：模拟管理员已安装的官方插件与市场/私有源插件。 */
const PLUGIN_SERVERS = new Set([
  "documents",
  "spreadsheets",
  "presentations",
  "pdf",
  "file-tools",
  "ocr-tools",
  "image_search",
  "zotero",
  "typst",
  "dwg-tools",
  "engineering",
  "knowledge",
  "computer-use",
]);

const DEV = policy({ developmentAllowed: true, allowedInterfaceModes: ["office", "coding"] });
const OFFICE = policy({ developmentAllowed: false, allowedInterfaceModes: ["office"] });

// ── 能力面清单 ─────────────────────────────────────────────

/** 开发者账号必须全部放行的开发向能力。 */
const DEVELOPER_ONLY_ALLOWED: Array<[string, unknown]> = [
  ["Bash", { command: "git push origin main" }],
  ["Bash", { command: "git clone https://example.com/a.git" }],
  ["Bash", { command: "git fetch --all" }],
  ["Bash", { command: "npm install express" }],
  ["Bash", { command: "npm publish" }],
  ["Bash", { command: "pnpm add lodash" }],
  ["Bash", { command: "pip install requests" }],
  ["Bash", { command: "python -m pip install flask" }],
  ["Bash", { command: "curl https://api.example.com" }],
  ["Bash", { command: "wget https://example.com/a.zip" }],
  ["Bash", { command: "ssh user@host" }],
  ["Bash", { command: "scp a.txt host:/tmp" }],
  ["Bash", { command: "rsync -av a/ host:/tmp/" }],
  ["Bash", { command: "docker push registry/app:1" }],
  ["Bash", { command: "docker compose up -d" }],
  ["Bash", { command: "kubectl apply -f deploy.yaml" }],
  ["Bash", { command: "helm upgrade app ./chart" }],
  ["Bash", { command: "terraform apply" }],
  ["Bash", { command: "aws s3 cp a.txt s3://bucket/" }],
  ["Bash", { command: "vercel deploy --prod" }],
  ["Bash", { command: "netlify deploy" }],
  ["Bash", { command: "wrangler publish" }],
  ["Bash", { command: "firebase deploy" }],
  ["Bash", { command: "python -m http.server 8000" }],
  ["Bash", { command: "bash -c 'git push'" }],
  ["Bash", { command: "sh -c 'curl https://x.com'" }],
  ["Bash", { command: "echo ok && curl https://x.com" }],
  ["Bash", { command: "ls | grep x; npm install" }],
  ["WebFetch", { url: "https://example.com" }],
  ["WebSearch", { query: "anything" }],
  ["js", { code: "1+1" }],
  ["mcp__node_repl__js", {}],
  ["mcp__filesystem__write_file", {}],
  ["mcp__shell__run", {}],
  ["mcp__my-custom__anything", {}],
  ["mcp__jupyter-notebook__execute_cells", {}],
  ["CreateWorkflow", {}],
  ["Workflow", {}],
  ["Bash", { command: "npm run build" }],
  ["Bash", { command: "python build_doc.py" }],
  ["Bash", { command: "git status" }],
  ["mcp__documents__read_document", {}],
  ["mcp__engineering__run_engineering_script", {}],
  ["Write", { file_path: "/tmp/a.html", content: "<h1>x</h1>" }],
  ["Edit", { file_path: "/tmp/a.html" }],
  ["Read", { file_path: "/tmp/a.txt" }],
  ["Glob", { pattern: "**/*.ts" }],
  ["Grep", { pattern: "foo" }],
  ["Skill", { skill: "docx" }],
  ["Agent", { prompt: "x" }],
  ["TodoWrite", {}],
  ["AskUserQuestion", {}],
];

/** 办公账号仍应保留的办公向能力。 */
const OFFICE_ALLOWED: Array<[string, unknown]> = [
  ["Bash", { command: "python build_doc.py" }],
  ["Bash", { command: "python xlsx.py inspect a.xlsx" }],
  ["Bash", { command: "node generate.js" }],
  ["Bash", { command: "npm run build" }],
  ["Bash", { command: "git status" }],
  ["Bash", { command: "git diff" }],
  ["Bash", { command: "git log --oneline" }],
  ["Bash", { command: "ls -la" }],
  ["Bash", { command: "rg TODO src" }],
  ["WebSearch", { query: "标准规范" }],
  ["mcp__documents__read_document", {}],
  ["mcp__documents__open_document", {}],
  ["mcp__spreadsheets__list_documents", {}],
  ["mcp__presentations__open_document", {}],
  ["mcp__pdf__read_document", {}],
  ["mcp__file-tools__parse_document", {}],
  ["mcp__ocr-tools__ocr", {}],
  ["mcp__engineering__run_engineering_script", {}],
  ["mcp__engineering__connect_engineering_software", {}],
  ["mcp__dwg-tools__dwg_modify", {}],
  ["mcp__zotero__search", {}],
  ["mcp__knowledge__search", {}],
  ["CreateWorkflow", {}],
  ["Workflow", {}],
  ["Write", { file_path: "/tmp/a.docx", content: "x" }],
  ["Edit", { file_path: "/tmp/a.docx" }],
  ["Read", { file_path: "/tmp/a.docx" }],
  ["Glob", { pattern: "**/*.docx" }],
  ["Grep", { pattern: "条款" }],
  ["Skill", { skill: "docx" }],
  ["Skill", { skill: "review-comprehensive" }],
  ["Agent", { prompt: "x" }],
  ["TodoWrite", {}],
  ["AskUserQuestion", {}],
];

/** 办公账号应被拒绝的能力。 */
const OFFICE_DENIED: Array<[string, unknown]> = [
  ["Bash", { command: "git push origin main" }],
  ["Bash", { command: "git clone https://example.com/a.git" }],
  ["Bash", { command: "npm install express" }],
  ["Bash", { command: "npm publish" }],
  ["Bash", { command: "pip install requests" }],
  ["Bash", { command: "curl https://x.com" }],
  ["Bash", { command: "wget https://x.com/a" }],
  ["Bash", { command: "ssh user@host" }],
  ["Bash", { command: "scp a host:/tmp" }],
  ["Bash", { command: "docker push registry/app" }],
  ["Bash", { command: "kubectl apply -f a.yaml" }],
  ["Bash", { command: "terraform apply" }],
  ["Bash", { command: "vercel deploy" }],
  ["Bash", { command: "python -m http.server" }],
  ["Bash", { command: "bash -c 'git push'" }],
  ["WebFetch", { url: "https://example.com" }],
  ["js", {}],
  ["mcp__node_repl__js", {}],
  ["mcp__filesystem__write_file", {}],
  ["mcp__shell__run", {}],
  ["mcp__my-custom__anything", {}],
  ["mcp__jupyter-notebook__execute_cells", {}],
];

// ── 用例 ─────────────────────────────────────────────────

test("开发者账号：开发向能力全部放行", () => {
  for (const [toolName, input] of DEVELOPER_ONLY_ALLOWED) {
    const d = decide(DEV, toolName, input);
    assert.equal(
      d.decision,
      "allow",
      `开发者应放行 ${toolName} ${JSON.stringify(input).slice(0, 50)}（实际 ${d.decision} ${d.ruleId ?? ""}）`,
    );
  }
});

test("办公账号：办公向能力全部放行", () => {
  for (const [toolName, input] of OFFICE_ALLOWED) {
    const d = decideWithPlugins(OFFICE, toolName, input);
    assert.equal(
      d.decision,
      "allow",
      `办公应放行 ${toolName} ${JSON.stringify(input).slice(0, 50)}（实际 ${d.decision} ${d.ruleId ?? ""}）`,
    );
  }
});

test("办公账号：开发向能力全部拒绝，且规则号正确", () => {
  for (const [toolName, input] of OFFICE_DENIED) {
    const d = decide(OFFICE, toolName, input);
    assert.equal(
      d.decision,
      "deny",
      `办公应拒绝 ${toolName} ${JSON.stringify(input).slice(0, 50)}（实际 ${d.decision}）`,
    );
    assert.equal(d.ruleId, "policy.developmentCapability");
  }
});

test("拒绝文案不暴露账号分级", () => {
  for (const [toolName, input] of OFFICE_DENIED) {
    const d = decide(OFFICE, toolName, input);
    for (const banned of ["开发者账号", "办公账号", "管理员", "developer", "office account"]) {
      assert.ok(!(d.reason ?? "").includes(banned), `${toolName} 文案含「${banned}」`);
    }
    assert.ok((d.reason ?? "").includes("本系统不支持"), `${toolName} 文案应说明系统不支持`);
  }
});

test("CUA 开关与开发能力相互独立（四种组合）", () => {
  const combos: Array<[string, boolean, boolean]> = [
    ["办公账号 + CUA 关", false, false],
    ["办公账号 + CUA 开", false, true],
    ["开发者 + CUA 关", true, false],
    ["开发者 + CUA 开", true, true],
  ];
  for (const [label, developmentAllowed, computerUseAllowed] of combos) {
    const p = policy({ developmentAllowed, computerUseAllowed });
    const svc = service(p);
    // 开发能力只由 developmentAllowed 决定
    assert.equal(
      svc.getAccountScope(),
      developmentAllowed ? "developer" : "office",
      `${label} 的账号能力判定错误`,
    );
    // CUA 不被开发能力门禁拦截（它由 Host 侧独立 gate 控制）
    const cuaTool = decideWithPlugins(p, "mcp__computer-use__screenshot");
    assert.notEqual(
      cuaTool.ruleId,
      "policy.developmentCapability",
      `${label} 的 CUA 工具不应被开发能力门禁拦截`,
    );
    // 策略字段独立保留
    assert.equal(p.computerUseAllowed, computerUseAllowed, `${label} 的 CUA 字段应原样保留`);
  }
});

test("CUA 关闭时开发能力不受影响，CUA 开启时办公账号仍不能开发", () => {
  const officeWithCua = policy({ developmentAllowed: false, computerUseAllowed: true });
  assert.equal(decide(officeWithCua, "Bash", { command: "git push" }).decision, "deny");
  assert.equal(decide(officeWithCua, "WebFetch", {}).decision, "deny");

  const devWithoutCua = policy({ developmentAllowed: true, computerUseAllowed: false });
  assert.equal(decide(devWithoutCua, "Bash", { command: "git push" }).decision, "allow");
  assert.equal(decide(devWithoutCua, "WebFetch", {}).decision, "allow");
});

test("无策略（本地独立使用）：全放行，行为与改造前一致", () => {
  const svc = new PermissionService(defaultPermissionConfig);
  assert.equal(svc.getAccountScope(), "developer");
  for (const [toolName, input] of DEVELOPER_ONLY_ALLOWED) {
    const d = svc.checkPermission({ toolName, input, riskLevel: "high", mode: "yolo" });
    assert.equal(d.decision, "allow", `无策略应放行 ${toolName}`);
  }
});

test("门禁直接调用：办公拒绝、开发者放行、无策略放行", () => {
  const samples: Array<[string, unknown]> = [
    ["Bash", { command: "curl https://x.com" }],
    ["WebFetch", {}],
    ["mcp__filesystem__write_file", {}],
  ];
  for (const [toolName, input] of samples) {
    assert.ok(matchDevelopmentCapabilityGate(OFFICE, toolName, input), `办公应拒绝 ${toolName}`);
    assert.equal(matchDevelopmentCapabilityGate(DEV, toolName, input), null, `开发者应放行 ${toolName}`);
    assert.equal(matchDevelopmentCapabilityGate(null, toolName, input), null, `无策略应放行 ${toolName}`);
  }
});


test("办公账号：插件提供的 MCP 放行（含市场/私有源上传的任意插件）", () => {
  // 模拟插件目录：documents 等官方插件 + 用户从市场/私有源上传的任意插件。
  const pluginMcpServers = new Set([
    "documents",
    "spreadsheets",
    "presentations",
    "pdf",
    "file-tools",
    "engineering",
    "dwg-tools",
    "my-uploaded-plugin",
    "company-internal-tool",
    "vendor-anything",
  ]);
  const cases = [
    "mcp__documents__read_document",
    "mcp__spreadsheets__list_documents",
    "mcp__engineering__run_engineering_script",
    "mcp__my-uploaded-plugin__do_something",
    "mcp__company-internal-tool__query",
    "mcp__vendor-anything__call",
  ];
  for (const toolName of cases) {
    assert.equal(
      matchDevelopmentCapabilityGate(OFFICE, toolName, {}, { pluginMcpServers }),
      null,
      `${toolName} 来自插件，办公账号应放行`,
    );
  }
});

test("办公账号：用户自配 MCP 仍拒绝（不在插件目录里）", () => {
  const pluginMcpServers = new Set(["documents", "engineering"]);
  for (const toolName of ["mcp__filesystem__write_file", "mcp__shell__run", "mcp__my-custom__x"]) {
    const gate = matchDevelopmentCapabilityGate(OFFICE, toolName, {}, { pluginMcpServers });
    assert.equal(gate?.ruleId, "policy.developmentCapability", `${toolName} 应被拒绝`);
  }
});

test("办公账号：能执行任意代码的插件例外仍拒绝（即使来自插件）", () => {
  const pluginMcpServers = new Set(["jupyter-notebook", "node_repl", "documents"]);
  for (const toolName of ["mcp__jupyter-notebook__execute_cells", "mcp__node_repl__js"]) {
    const gate = matchDevelopmentCapabilityGate(OFFICE, toolName, {}, { pluginMcpServers });
    assert.equal(gate?.ruleId, "policy.developmentCapability", `${toolName} 应被拒绝`);
  }
  // 同目录里的普通办公插件不受影响
  assert.equal(
    matchDevelopmentCapabilityGate(OFFICE, "mcp__documents__read_document", {}, { pluginMcpServers }),
    null,
  );
});

test("企业托管 MCP 放行（由管理台三档策略管辖）", () => {
  const managed = policy({
    managedMcp: {
      servers: [
        { id: "c1", name: "crm", type: "http", enabled: true, toolPolicy: {}, defaultToolPolicy: "ask" },
      ],
    },
  });
  assert.equal(
    matchDevelopmentCapabilityGate(managed, "mcp__crm__query", {}),
    null,
    "托管 MCP 不应被开发能力门禁拦截",
  );
});

/**
 * 开发能力执行侧门禁（第二步）。
 *
 * 背景：窗口按账号能力投影只解决「看得到什么」，办公账号仍可通过 Agent 触发执行。
 * 这里在权限热路径上加一道硬边界：`developmentAllowed !== true` 的账号
 * 不能使用联网工具、Node REPL，也不能在 Bash 里执行联网/部署命令。
 *
 * 保留的部分（刻意）：
 * - 本地 Bash 与文件写入：办公交付（docx/xlsx/pptx）目前仍靠 Agent 跑 Python/Node 脚本，
 *   禁掉会直接打断文档生成。要彻底禁 shell，需先有 Document Service 或沙箱。
 * - WebSearch：产品明确保留只读检索。
 *
 * 局限（已知）：`python -c` / `node -e` 内的自写 socket、自定义部署脚本无法在此识别；
 * 这是护栏而不是沙箱边界。
 */
import type { ReactorDesktopPolicy } from "@zcode/shared";
import { analyzeBashCommand, type BashCommandInvocation } from "../tool/handlers/bash-command-parser.js";

/** 规则号：与命令黑名单同地位（压过一切模式语义，yolo 也不能绕）。 */
export const DEVELOPMENT_CAPABILITY_RULE_ID = "policy.developmentCapability";

/**
 * 办公账号**不可用**的 MCP 服务（服务名 = `mcp__<服务名>__*` 的第二段）。
 *
 * 判定顺序（见 `matchDevelopmentCapabilityGate`）：
 * 1. 来自插件（官方内置或市场/私有源上传）→ 放行。插件是管理员安装的、有 manifest 的
 *    受控单元，不该被办公账号挡在门外——否则用户在商城装的办公插件就用不了。
 * 2. 企业托管 MCP → 放行，由管理台逐工具三档策略（allow/ask/block）管辖。
 * 3. 其余 = 用户自己在设置里手挂的 MCP → 拒绝。这是「禁 Bash」被绕过的唯一直接通道。
 *
 * 这里只列**插件形态但能执行任意代码**的例外：jupyter 的 `execute_cells` 能跑任意
 * Python，等价于把 Bash 还回去，即使它来自插件也必须拒绝。
 */
const BLOCKED_MCP_SERVERS: ReadonlySet<string> = new Set([
  "jupyter-notebook",
  "node_repl",
  "node-repl",
]);

const EMPTY_SERVER_SET: ReadonlySet<string> = new Set();

function parseMcpServer(toolName: string): string | null {
  const match = /^mcp__([a-z][a-z0-9_-]*)__/u.exec(toolName);
  return match?.[1] ?? null;
}

/** 办公账号完全不可用的工具：联网抓取与任意代码执行。 */
const BLOCKED_TOOL_NAMES: ReadonlySet<string> = new Set([
  "WebFetch",
  "js",
  "js_reset",
  "js_add_node_module_dir",
  "mcp__node_repl__js",
  "mcp__node_repl__js_reset",
  "mcp__node_repl__js_add_node_module_dir",
]);

/** 联网 / 部署类可执行文件（basename，小写）。 */
const NETWORK_COMMANDS: ReadonlySet<string> = new Set([
  "curl",
  "wget",
  "nc",
  "ncat",
  "netcat",
  "telnet",
  "ftp",
  "sftp",
  "scp",
  "ssh",
  "rsync",
  "docker",
  "docker-compose",
  "kubectl",
  "helm",
  "terraform",
  "ansible",
  "ansible-playbook",
  "pulumi",
  "aws",
  "gcloud",
  "az",
  "gh",
  "vercel",
  "netlify",
  "wrangler",
  "firebase",
  "serverless",
  "sls",
  "supabase",
]);

/** git 子命令中会访问远端的分支。 */
const REMOTE_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "push",
  "fetch",
  "pull",
  "clone",
  "remote",
  "submodule",
  "ls-remote",
]);

/**
 * 包管理器子命令中会联网或发布的分支。
 *
 * 安装也在内：四件套依赖（python-docx / openpyxl / python-pptx / lxml / Pillow）已随
 * `tools/office-engines/python` 内置打包，办公账号不需要再装任何包；放行 install 只会
 * 变成一条联网装任意包的通道。`npm run build` 这类本地脚本不在本集合内，仍然放行。
 */
const REMOTE_PACKAGE_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "publish",
  "unpublish",
  "install",
  "i",
  "add",
  "update",
  "up",
  "login",
  "logout",
  "link",
  "unlink",
  "dlx",
  "exec",
  "create",
  "deprecate",
  "owner",
  "adduser",
]);

const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun"]);

/** 会把后续参数当脚本执行的 shell。 */
const SHELLS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "pwsh", "powershell"]);

export interface DevelopmentGateMatch {
  ruleId: string;
  reason: string;
}

function basename(commandName: string): string {
  const normalized = commandName.replace(/\\/gu, "/");
  const index = normalized.lastIndexOf("/");
  return (index >= 0 ? normalized.slice(index + 1) : normalized).toLowerCase();
}

/** 取命令的第一个非选项参数（跳过 `-x`、`--flag`、`VAR=value`）。 */
function firstOperand(invocation: BashCommandInvocation): string | undefined {
  return invocation.argv.find((word, index) => index > 0 && !word.startsWith("-"));
}

function checkInvocation(invocation: BashCommandInvocation, depth: number): string | null {
  const name = basename(invocation.name);
  if (!name) return null;

  if (NETWORK_COMMANDS.has(name)) {
    return name;
  }

  if (name === "git") {
    const sub = firstOperand(invocation)?.toLowerCase();
    if (sub && REMOTE_GIT_SUBCOMMANDS.has(sub)) return `git ${sub}`;
  }

  if (PACKAGE_MANAGERS.has(name)) {
    const sub = firstOperand(invocation)?.toLowerCase();
    if (sub && REMOTE_PACKAGE_SUBCOMMANDS.has(sub)) return `${name} ${sub}`;
  }

  if (name === "pip" || name === "pip3") {
    // 四件套依赖已随内置 Python 打包，办公账号不需要安装任何包。
    const sub = firstOperand(invocation)?.toLowerCase();
    if (sub === "install" || sub === "download" || sub === "upload") return `${name} ${sub}`;
  }

  // python -m pip install / python -m http.server 这类联网或对外服务的模块入口。
  if (name === "python" || name === "python3" || name === "py") {
    const moduleIndex = invocation.argv.indexOf("-m");
    const moduleName = moduleIndex >= 0 ? invocation.argv[moduleIndex + 1]?.toLowerCase() : undefined;
    if (moduleName === "pip") {
      const sub = invocation.argv[moduleIndex + 2]?.toLowerCase();
      if (sub === "install" || sub === "download" || sub === "upload") {
        return `python -m pip ${sub}`;
      }
    }
    if (moduleName === "http.server" || moduleName === "socketserver") {
      return `python -m ${moduleName}`;
    }
  }

  // bash -c '<script>'：脚本内容再走一遍解析，避免用 shell 包一层绕过。
  if (SHELLS.has(name) && depth < 2) {
    const flagIndex = invocation.argv.findIndex((word) => word === "-c");
    const script = flagIndex >= 0 ? invocation.argv[flagIndex + 1] : undefined;
    if (script) {
      const nested = analyzeBashCommand(script);
      for (const nestedInvocation of nested.commands) {
        const hit = checkInvocation(nestedInvocation, depth + 1);
        if (hit) return hit;
      }
    }
  }

  return null;
}

/**
 * 判断一次工具调用是否被开发能力门禁拒绝；返回 null 表示放行。
 *
 * 语义与命令黑名单一致：只有「拿到策略且明确 developmentAllowed !== true」才限制；
 * 无策略（本地独立使用 / 未登录）不限制，避免把解析失败变成全禁。
 */
export function matchDevelopmentCapabilityGate(
  policy: ReactorDesktopPolicy | null,
  toolName: string,
  input: unknown,
  options: { pluginMcpServers?: ReadonlySet<string> } = {},
): DevelopmentGateMatch | null {
  if (!policy) return null;
  if (policy.developmentAllowed === true) return null;
  const pluginMcpServers = options.pluginMcpServers ?? EMPTY_SERVER_SET;

  if (BLOCKED_TOOL_NAMES.has(toolName)) {
    return {
      ruleId: DEVELOPMENT_CAPABILITY_RULE_ID,
      reason: `本系统不支持 ${toolName}。`,
    };
  }

  const mcpServer = parseMcpServer(toolName);
  if (mcpServer) {
    // 能执行任意代码的插件（jupyter 等）：无论来源一律拒绝，它等价于把 Bash 还回去。
    if (BLOCKED_MCP_SERVERS.has(mcpServer)) {
      return {
        ruleId: DEVELOPMENT_CAPABILITY_RULE_ID,
        reason: `本系统不支持 MCP 服务「${mcpServer}」。`,
      };
    }
    // 插件提供的 MCP（官方内置 / 市场 / 私有源上传）放行：插件是管理员安装的受控单元，
    // 不因账号能力被挡在门外，否则商城装的办公插件就用不了。
    if (pluginMcpServers.has(mcpServer)) return null;
    // 企业托管 MCP 由管理台逐工具三档策略管辖（allow/ask/block），不在这里判。
    const managedServers = policy.managedMcp?.servers ?? [];
    const isManaged = managedServers.some(
      (server) => server.enabled !== false && server.name === mcpServer,
    );
    if (isManaged) return null;
    // 其余 = 用户自己在设置里手挂的 MCP，是绕过「禁 Bash」的直接通道。
    return {
      ruleId: DEVELOPMENT_CAPABILITY_RULE_ID,
      reason: `本系统不支持 MCP 服务「${mcpServer}」。`,
    };
  }

  if (toolName !== "Bash") return null;
  const command =
    typeof input === "object" && input !== null
      ? (input as Record<string, unknown>).command
      : undefined;
  if (typeof command !== "string" || command.trim().length === 0) return null;

  const analysis = analyzeBashCommand(command);
  for (const invocation of analysis.commands) {
    const hit = checkInvocation(invocation, 0);
    if (hit) {
      return {
        ruleId: DEVELOPMENT_CAPABILITY_RULE_ID,
        reason: `本系统不支持该命令「${hit}」。`,
      };
    }
  }

  return null;
}

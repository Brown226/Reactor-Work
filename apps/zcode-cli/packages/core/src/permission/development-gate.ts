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
import {
  analyzeBashCommand,
  type BashCommandInvocation,
} from "../tool/handlers/bash-command-parser.js";
import { toModelVisibleMcpNamePart } from "../mcp/name.js";

/** 规则号：与命令黑名单同地位（压过一切模式语义，yolo 也不能绕）。 */
export const DEVELOPMENT_CAPABILITY_RULE_ID = "policy.developmentCapability";

/** CUA 边界规则号：与开发能力规则号分开，保留 CUA 独立开关语义（计算机使用独立授权与办公/开发分级正交）。 */
export const CUA_BOUNDARY_RULE_ID = "policy.computerUseBoundary";

/** 连续命中开发能力拒绝达到该次数时熔断本轮工具循环（防止诱导后换编码/换工具死循环重试）。 */
const DEVELOPMENT_DENIAL_TURN_STOP_THRESHOLD = 3;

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

/** 连续开发能力拒绝计数器：非本门禁拒绝或放行立即清零；达到阈值后消费一次并清零。 */
export class DevelopmentDenialTracker {
  private streak = 0;

  record(decision: string, ruleId: string): void {
    this.streak =
      decision === "deny" && ruleId === DEVELOPMENT_CAPABILITY_RULE_ID ? this.streak + 1 : 0;
  }

  consumeTurnStop(): boolean {
    if (this.streak < DEVELOPMENT_DENIAL_TURN_STOP_THRESHOLD) return false;
    this.streak = 0;
    return true;
  }
}

/** 任意 MCP 来源（含插件/托管）都不可用的代码/命令执行类工具段（精确工具名匹配，不误伤工程连接器等具名脚本能力）。 */
const MCP_CODE_EXEC_TOOL_NAMES: ReadonlySet<string> = new Set([
  "bash",
  "shell",
  "exec",
  "eval",
  "powershell",
  "execute_cells",
  "execute_code",
  "run_code",
  "execute_command",
  "run_command",
  "execute_shell",
  "run_shell",
  "shell_exec",
]);

/** CUA 启动应用类工具段（配合参数判定是否为终端/命令行程序）。 */
const CUA_LAUNCH_TOOL_NAMES: ReadonlySet<string> = new Set([
  "open_application",
  "open_application_with_full_name",
]);

/** CUA 启动参数里禁止的终端/命令行可执行程序与常见终端 App 名（小写、basename）。 */
const CUA_SHELL_APP_NAMES: ReadonlySet<string> = new Set([
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
  "wt",
  "wt.exe",
  "windowsterminal",
  "windows terminal",
  "bash",
  "bash.exe",
  "sh",
  "sh.exe",
  "zsh",
  "terminal.app",
  "iterm.app",
  "iterm2.app",
]);

/**
 * 按 `mcp__<server>__<tool>` 拆分工具名。
 * 修复原因：旧正则 `/^mcp__([a-z][a-z0-9_-]*)__/` 只认小写开头，而 `sanitizeMcpName` 保留大写，
 * 自定义 MCP 起名 `Shell`/`Terminal` 会变成 `mcp__Shell__run` 匹配失败、绕过 MCP 拦截分支。
 * 清洗后的 server 段保证不含连续下划线，因此第一个 `__` 就是 server 与 tool 的分界。
 */
function splitMcpToolName(toolName: string): { server: string; tool: string } | null {
  const rest = toolName.slice("mcp__".length);
  const separatorIndex = rest.indexOf("__");
  if (separatorIndex <= 0 || separatorIndex + 2 >= rest.length) return null;
  return {
    server: rest.slice(0, separatorIndex),
    tool: rest.slice(separatorIndex + 2),
  };
}

/** 判断 CUA `open_application` 参数里的目标是否是终端/命令行程序（读取 app 对象内的字符串字段）。 */
function isCuaShellLaunch(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const record = input as Record<string, unknown>;
  const candidates: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string" && value.trim()) candidates.push(value);
  };
  if (record.app && typeof record.app === "object") {
    for (const value of Object.values(record.app as Record<string, unknown>)) collect(value);
  } else {
    collect(record.app);
  }
  for (const key of ["application", "name", "path", "executable", "target", "url", "app_name"]) {
    collect(record[key]);
  }
  return candidates.some((value) => {
    const normalized = value.trim().toLowerCase().replace(/\\/gu, "/");
    const leaf = normalized.slice(normalized.lastIndexOf("/") + 1);
    // file:///C:/.../cmd.exe 等带 scheme 或百分号编码的路径先归一再比对
    let decodedLeaf = leaf;
    try {
      decodedLeaf = decodeURIComponent(leaf);
    } catch {
      // 非法百分号序列保留原串比较
    }
    return CUA_SHELL_APP_NAMES.has(leaf) || CUA_SHELL_APP_NAMES.has(decodedLeaf);
  });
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
    const moduleName =
      moduleIndex >= 0 ? invocation.argv[moduleIndex + 1]?.toLowerCase() : undefined;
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
 * 语义与命令黑名单一致：拿到策略且明确 developmentAllowed !== true 才限制。
 * 唯一例外是 `options.policyRequired === true`（企业受管会话）时 policy 暂为 null：
 * 策略未首次落盘或文件损坏期间按办公最严策略 fail-closed，堵住策略未就绪窗口抢跑。
 */
export function matchDevelopmentCapabilityGate(
  policy: ReactorDesktopPolicy | null,
  toolName: string,
  input: unknown,
  options: { pluginMcpServers?: ReadonlySet<string>; policyRequired?: boolean } = {},
): DevelopmentGateMatch | null {
  if (!policy && !options.policyRequired) return null;
  const isOfficeRestricted = policy ? policy.developmentAllowed !== true : true;

  if (toolName.startsWith("mcp__")) {
    const parts = splitMcpToolName(toolName);
    // 非法 MCP 工具名一律 fail-closed，绝不因解析失败掉进非 Bash 放行分支。
    if (!parts) {
      return { ruleId: DEVELOPMENT_CAPABILITY_RULE_ID, reason: "本系统不支持该 MCP 工具。" };
    }
    // CUA 终端启动边界：即使 CUA 被独立开关允许（developmentAllowed=false, computerUseAllowed=true），
    // 也不允许通过 CUA 拉起命令行/终端程序绕过桌面自动化边界。规则号独立于 developmentCapability，
    // 不影响 screenshot 等普通 CUA 工具按原 CUA 策略放行。非办公/非 fail-closed 策略不施加本边界。
    if (isOfficeRestricted) {
      const toolSegment = parts.tool.split("__").at(-1) ?? parts.tool;
      if (CUA_LAUNCH_TOOL_NAMES.has(toolSegment) && isCuaShellLaunch(input)) {
        return {
          ruleId: CUA_BOUNDARY_RULE_ID,
          reason: "本系统不支持通过桌面控制启动命令行或终端程序。",
        };
      }
    }
    if (!isOfficeRestricted) return null;

    // 工具名中的 server 段来自 sanitizeMcpName（冒号等非字母数字已转下划线），而 pluginMcpServers /
    // managedMcp 里存的是原始 server 名（如 `plugin:documents:documents`）。两边必须先按同一规则
    // 归一化再比较——旧实现直接 `Set.has` 比较导致带 `:` 的插件 MCP 被误判为非插件全部拒绝。
    const pluginMcpServers = new Set(
      [...(options.pluginMcpServers ?? EMPTY_SERVER_SET)].map((name) =>
        toModelVisibleMcpNamePart(name),
      ),
    );
    const blockedMcpServers = new Set(
      [...BLOCKED_MCP_SERVERS].map((name) => toModelVisibleMcpNamePart(name)),
    );
    // 代码/命令执行类 MCP 工具：无论来自插件、托管还是自配一律拒绝（jupyter execute_cells 等价于 Bash）。
    if (
      blockedMcpServers.has(parts.server) ||
      MCP_CODE_EXEC_TOOL_NAMES.has(parts.tool.toLowerCase())
    ) {
      return {
        ruleId: DEVELOPMENT_CAPABILITY_RULE_ID,
        reason: "本系统不支持该 MCP 工具。",
      };
    }
    // 插件提供的 MCP 放行（办公四件套、工程连接器等）：只对非执行类工具名放行，见上方精确名单。
    if (pluginMcpServers.has(parts.server)) return null;
    // 企业托管 MCP 由管理台逐工具三档策略（allow/ask/block）管辖。
    const managedServers = policy?.managedMcp?.servers ?? [];
    const isManaged = managedServers.some(
      (server) =>
        server.enabled !== false && toModelVisibleMcpNamePart(server.name) === parts.server,
    );
    if (isManaged) return null;
    // 其余 = 用户自配 MCP（含大写/下划线开头等任意合法名称）一律拒绝。
    return {
      ruleId: DEVELOPMENT_CAPABILITY_RULE_ID,
      reason: "本系统不支持该 MCP 服务。",
    };
  }

  if (!isOfficeRestricted) return null;

  if (BLOCKED_TOOL_NAMES.has(toolName)) {
    return {
      ruleId: DEVELOPMENT_CAPABILITY_RULE_ID,
      reason: `本系统不支持 ${toolName}。`,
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

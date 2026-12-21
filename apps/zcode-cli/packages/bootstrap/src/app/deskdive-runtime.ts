/**
 * DeskDive 桌面引擎的运行时解析：MCP server 入口 + 随包技能根。
 *
 * 定位与 engineering-runtime 相同：只做只读探测，不创建、不移动任何文件；可执行文件缺失、
 * 组织策略未授权或被显式关闭时静默不注册，不影响 node_repl / engineering 等其他内置能力。
 *
 * DeskDive（lymvista/DeskDive，MIT OR Apache-2.0，Windows x64 单二进制）通过 stdio MCP
 * 暴露 6 个工具（desktop_observe / desktop_act / overlay_annotate / session_status /
 * session_resume / session_stop），替代官方 computer-use 占位实现作为桌面控制数据面。
 * 本文件只依赖这 6 个工具名与 `deskdive mcp` 子命令契约，不 import 上游任何代码。
 */

import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";

import type { Logger, McpServerConfig, SkillRoot } from "@zcode/contracts";
import {
  DESKTOP_CONTROL_ENGINE_MODES,
  REACTOR_DESKTOP_CONTROL_ENGINE_ENV,
  type DesktopControlEngine,
} from "@zcode/shared";

export const DESKDIVE_MCP_SERVER_NAME = "deskdive";
export { REACTOR_DESKTOP_CONTROL_ENGINE_ENV };

/**
 * 解析桌面控制引擎（Host 从 app 设置 desktopControlEngine 注入 spawn env）。
 * 缺省 / 空值 / 非法值一律按 auto：不认识的取值不能让桌面能力静默消失。
 */
export function resolveDesktopControlEngine(value: string | undefined): DesktopControlEngine {
  const normalized = value?.trim().toLowerCase();
  return (DESKTOP_CONTROL_ENGINE_MODES as readonly string[]).includes(normalized ?? "")
    ? (normalized as DesktopControlEngine)
    : "auto";
}

/**
 * 原生 computer-use（node_repl 承载的官方 CUA）是否与当前引擎并行开启：
 * - auto：开启 —— DeskDive 就绪时模型优先走 DeskDive；DeskDive 会话 paused/terminated 等
 *   MCP 无法恢复的阻塞态下，原生能力仍在，整条桌面控制不归零；
 * - deskdive：关闭 —— 只由 DeskDive 接管（DeskDive 缺失时也不启用原生，尊重显式选择）；
 * - native：开启 —— 此时 resolveDeskDiveRuntime 返回 undefined，不注册 DeskDive。
 */
export function shouldExposeNativeComputerUse(engine: DesktopControlEngine): boolean {
  return engine !== "deskdive";
}

/** 显式指定 deskdive.exe 路径（绿色版部署 / 测试；可指向 exe 或所在目录）。 */
export const REACTOR_DESKDIVE_PATH_ENV = "REACTOR_DESKDIVE_PATH";
/** 显式关闭 DeskDive 桌面引擎（排查 / 回退用），置 1/true 即不注册。 */
export const REACTOR_DISABLE_DESKDIVE_ENV = "REACTOR_DISABLE_DESKDIVE";

const DESKDIVE_DIRECTORY_NAME = "DeskDive";
const DESKDIVE_EXE_NAME = "deskdive.exe";
const DESKDIVE_BUNDLED_TOOL_RELATIVE_PATH = [
  "..",
  "tools",
  "deskdive",
  DESKDIVE_EXE_NAME,
] as const;
const MCP_SUBCOMMAND = "mcp";
const MCP_TIMEOUT_MS = 600_000;

export interface FindDeskDiveExecutableOptions {
  /** 入口目录候选（默认 process.argv[1] 所在目录与模块 __dirname），用于定位随包 tools 目录。 */
  entryDirs?: readonly string[];
}

/**
 * 与 engineering 技能根同档：低于插件根（从 FIRST_PLUGIN_PRIORITY 起步），
 * 高于随 CLI 内置技能包（1_000_000）。用户/项目/插件同名技能应压过内置 DeskDive 技能。
 */
const SKILL_ROOT_PRIORITY = 999_000;

/**
 * 随包分发的技能目录：开发态在 bootstrap 包根（src/app、dist/app 向上两级）；
 * 桌面打包态由 prepare-agent-node-bundle 落到 glm 资源树的 `packages/deskdive-skills`，
 * 与 bundled-skills 同款候选（zcode.cjs 旁的 glm 目录 / 包入口目录）。
 *
 * 注意：这里不能用 `import.meta.url` 定位——esbuild 打成 CJS 后 `import.meta` 被替换成空对象，
 * `new URL(..., import.meta.url)` 会在启动期直接抛 `TypeError: Invalid URL`。与
 * engineering-runtime 同口径，只从入口目录 / 模块目录向上回溯。
 */
const SKILL_PACK_DIRECTORY_NAME = "deskdive-skills";
const SKILL_REQUIRED_RELATIVE_PATH = ["deskdive", "SKILL.md"] as const;
/** 回溯层数覆盖 monorepo 入口深度差异（cli/dist、bootstrap/dist/app、src/app）。 */
const MAX_ANCESTOR_DEPTH = 6;
const SKILL_ROOT_CANDIDATES = [
  `packages/${SKILL_PACK_DIRECTORY_NAME}`,
  SKILL_PACK_DIRECTORY_NAME,
] as const;

export interface DeskDiveRuntime {
  /** 解析到的 deskdive.exe 绝对路径，便于诊断与日志。 */
  executablePath: string;
  /** 直接并入 builtInMcpServers 的 server 配置。 */
  mcpServer: McpServerConfig;
  /** 技能目录缺失时不返回：打包漏带资产只丢技能，不影响 MCP server 注册。 */
  skillRoot?: SkillRoot;
}

export interface ResolveDeskDiveRuntimeOptions {
  logger?: Logger;
  /** 进程 env 覆盖（缺省 process.env）。 */
  env?: Record<string, string | undefined>;
  /**
   * 组织策略快照（desktop-policy.json，Host 独占写 / CLI 只读）。
   * `null` = 本地独立使用 / 未登录，不限制（与 applyDesktopPolicyToRuntimeFeatures 同一口径）；
   * 非 null 时必须显式 `computerUseAllowed === true` 才注册，与 node_repl CUA 共用同一道策略门。
   */
  policy?: { computerUseAllowed?: boolean } | null;
}

export function resolveDeskDiveRuntime(
  options: ResolveDeskDiveRuntimeOptions = {},
): DeskDiveRuntime | undefined {
  const env = options.env ?? process.env;
  if (isEnvFlagOn(env[REACTOR_DISABLE_DESKDIVE_ENV])) {
    options.logger?.debug("DeskDive runtime disabled by env", {
      module: "bootstrap.deskdive_runtime",
    });
    return undefined;
  }
  if (options.policy && options.policy.computerUseAllowed !== true) {
    options.logger?.debug("DeskDive runtime disabled by desktop policy", {
      module: "bootstrap.deskdive_runtime",
    });
    return undefined;
  }
  if (resolveDesktopControlEngine(env[REACTOR_DESKTOP_CONTROL_ENGINE_ENV]) === "native") {
    options.logger?.debug("DeskDive runtime skipped: desktop control engine is native", {
      module: "bootstrap.deskdive_runtime",
    });
    return undefined;
  }
  const executablePath = findDeskDiveExecutable(env);
  if (!executablePath) {
    // 同 engineering-runtime：绝大多数用户本来就没装，用 debug 而非 warn。
    options.logger?.debug("DeskDive executable not found", {
      module: "bootstrap.deskdive_runtime",
      searchedEnv: REACTOR_DESKDIVE_PATH_ENV,
    });
    return undefined;
  }
  const skillRootPath = resolveDeskDiveSkillRootPath();
  return {
    executablePath,
    mcpServer: {
      type: "stdio",
      command: executablePath,
      // 不传 --headless：本机 HUD 是风险动作 Confirm 与清理物理暂停的唯一入口。
      args: [MCP_SUBCOMMAND],
      timeoutMs: MCP_TIMEOUT_MS,
    },
    ...(skillRootPath
      ? {
          skillRoot: {
            path: skillRootPath,
            priority: SKILL_ROOT_PRIORITY,
            scope: "system",
            source: "bundled",
          },
        }
      : {}),
  };
}

/** 技能包缺失时返回 undefined：只丢技能，不影响 MCP server 注册。 */
function resolveDeskDiveSkillRootPath(): string | undefined {
  for (const baseDir of skillSearchBaseDirs()) {
    const found = searchSkillRootAncestors(baseDir);
    if (found) return found;
  }
  return undefined;
}

function searchSkillRootAncestors(baseDir: string): string | undefined {
  let current = resolve(baseDir);
  for (let depth = 0; depth <= MAX_ANCESTOR_DEPTH; depth += 1) {
    for (const relative of SKILL_ROOT_CANDIDATES) {
      const candidate = resolve(current, relative);
      if (existsSync(join(candidate, ...SKILL_REQUIRED_RELATIVE_PATH))) return candidate;
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
  return undefined;
}

/**
 * 随包资产起点：入口目录（zcode.cjs 所在 glm 目录 / 开发态 dist）与模块目录（__dirname）。
 * 与 official-plugin-runtime 的 bundleBaseDirs 同口径；就地实现，避免把 mcp/插件运行时
 * 的重依赖拉进本模块（裸 node 直接加载 dist 也能解析技能根）。
 */
function skillSearchBaseDirs(): string[] {
  const entrypoint = process.argv[1] ? dirname(process.argv[1]) : undefined;
  const runtime = typeof __dirname === "string" ? __dirname : undefined;
  return [entrypoint, runtime].filter((dir): dir is string => typeof dir === "string");
}

/**
 * 查找 deskdive.exe，优先级：
 * 1. `REACTOR_DESKDIVE_PATH`（可指 exe 本身或所在目录）
 * 2. 随包内置：zcode.cjs 所在 `resources/glm` 上一级的 `resources/tools/deskdive/deskdive.exe`
 * 3. `%LOCALAPPDATA%\DeskDive\bin\deskdive.exe`（官方 install.ps1 默认安装位置）
 * 4. `%LOCALAPPDATA%\Programs\DeskDive\deskdive.exe`（手动解压落位 / 旧位置兼容）
 * 5. `%ProgramFiles%\DeskDive\deskdive.exe` / `%ProgramFiles(x86)%\...`
 * 6. PATH 上的 DeskDive 目录
 */
export function findDeskDiveExecutable(
  env: Record<string, string | undefined> = process.env,
  options: FindDeskDiveExecutableOptions = {},
): string | undefined {
  const override = env[REACTOR_DESKDIVE_PATH_ENV]?.trim();
  if (override) {
    const resolved = resolveExecutableCandidate(override);
    if (resolved) return resolved;
  }
  // 打包态随包二进制：desktop 的 extraResources 把 tools/deskdive 放进 resources，
  // 与 zcode.cjs 所在的 resources/glm 同级。开发态由 Host 注入 REACTOR_DESKDIVE_PATH。
  for (const entryDir of options.entryDirs ?? deskDiveEntryDirs()) {
    const bundledCandidate = resolve(entryDir, ...DESKDIVE_BUNDLED_TOOL_RELATIVE_PATH);
    if (existsSync(bundledCandidate)) return bundledCandidate;
  }
  const candidates: string[] = [];
  const localAppData = env.LOCALAPPDATA?.trim();
  if (localAppData) {
    candidates.push(join(localAppData, DESKDIVE_DIRECTORY_NAME, "bin", DESKDIVE_EXE_NAME));
    candidates.push(join(localAppData, "Programs", DESKDIVE_DIRECTORY_NAME, DESKDIVE_EXE_NAME));
  }
  for (const baseKey of ["ProgramFiles", "ProgramFiles(x86)"] as const) {
    const base = env[baseKey]?.trim();
    if (base) candidates.push(join(base, DESKDIVE_DIRECTORY_NAME, DESKDIVE_EXE_NAME));
  }
  // Windows 上 process.env 通常是 Path 而非 PATH；显式传入的普通对象不享受大小写不敏感。
  const pathValue = env.PATH ?? env.Path ?? "";
  for (const entry of pathValue.split(delimiter)) {
    const dir = entry.trim().replace(/^"(.*)"$/u, "$1");
    if (dir) candidates.push(join(dir, DESKDIVE_EXE_NAME));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function resolveExecutableCandidate(value: string): string | undefined {
  try {
    // 覆盖值可以指向 exe 本身；目录要走下面的 `目录/deskdive.exe` 分支。
    if (statSync(value).isFile()) return value;
  } catch {
    // 路径不存在 / 不可访问：继续按目录候选探测。
  }
  const inDirectory = join(value, DESKDIVE_EXE_NAME);
  if (existsSync(inDirectory)) return inDirectory;
  return undefined;
}

function deskDiveEntryDirs(): string[] {
  const entrypoint = process.argv[1] ? dirname(process.argv[1]) : undefined;
  const runtime = typeof __dirname === "string" ? __dirname : undefined;
  return [entrypoint, runtime].filter((dir): dir is string => typeof dir === "string");
}

function isEnvFlagOn(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export type DeskDiveDaemonEnsureResult =
  | { status: "already-running" }
  | { status: "started"; pid?: number }
  | { status: "failed"; reason: string };

export interface DeskDiveDaemonCommandResult {
  stdout: string;
  stderr: string;
  error?: unknown;
}

export interface EnsureDeskDiveDaemonOptions {
  logger?: Logger;
  env?: Record<string, string | undefined>;
  statusTimeoutMs?: number;
  startTimeoutMs?: number;
  /** 测试注入：执行 deskdive 子命令；缺省用 execFile 启动真实进程。 */
  run?: (
    args: readonly string[],
    options: { timeoutMs: number; env: Record<string, string | undefined> },
  ) => Promise<DeskDiveDaemonCommandResult>;
}

function runDeskDiveCommand(
  executablePath: string,
  args: readonly string[],
  options: { timeoutMs: number; env: Record<string, string | undefined> },
): Promise<DeskDiveDaemonCommandResult> {
  return new Promise((resolveCommand) => {
    execFile(
      executablePath,
      [...args],
      {
        timeout: options.timeoutMs,
        windowsHide: true,
        env: options.env as NodeJS.ProcessEnv,
      },
      (error, stdout, stderr) => {
        resolveCommand({
          stdout: typeof stdout === "string" ? stdout : String(stdout ?? ""),
          stderr: typeof stderr === "string" ? stderr : String(stderr ?? ""),
          ...(error ? { error } : {}),
        });
      },
    );
  });
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return undefined;
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function isDaemonStatusRunning(stdout: string): boolean {
  const parsed = parseJsonObject(stdout);
  return Boolean(parsed?.status && typeof parsed.status === "object");
}

const deskDiveDaemonEnsureCache = new Map<string, Promise<DeskDiveDaemonEnsureResult>>();

export async function ensureDeskDiveDaemon(
  executablePath: string,
  options: EnsureDeskDiveDaemonOptions = {},
): Promise<DeskDiveDaemonEnsureResult> {
  // 测试注入 run 时不缓存，避免不同用例共享同一 executablePath 互相污染。
  if (options.run) return ensureDeskDiveDaemonUncached(executablePath, options);
  const cached = deskDiveDaemonEnsureCache.get(executablePath);
  if (cached) return cached;
  const pending = ensureDeskDiveDaemonUncached(executablePath, options).then((result) => {
    // 失败允许下次 createApp 重试；成功结果在进程内复用，避免每个会话重复 spawn status。
    if (result.status === "failed") deskDiveDaemonEnsureCache.delete(executablePath);
    return result;
  });
  deskDiveDaemonEnsureCache.set(executablePath, pending);
  return pending;
}

/**
 * 确保 DeskDive 常驻 daemon 在运行。
 *
 * DeskDive 是单实例（`runtime.lock`）：没有 daemon 时每个会话各自 spawn 的
 * `deskdive.exe mcp` 会互相抢锁，多会话并发时后启动的连接直接失败。daemon 占住单实例后，
 * 所有 mcp 客户端经本地 IPC 共享同一个会话。
 *
 * 幂等：先查 `daemon status --json`，已在运行直接返回；未运行才 `daemon start --json`。
 * 失败不抛错（由调用方决定是否降级）：最坏情况仍是单会话直连 mcp 可用。
 */
async function ensureDeskDiveDaemonUncached(
  executablePath: string,
  options: EnsureDeskDiveDaemonOptions = {},
): Promise<DeskDiveDaemonEnsureResult> {
  const env = options.env ?? process.env;
  const run =
    options.run ??
    ((args, commandOptions) => runDeskDiveCommand(executablePath, args, commandOptions));
  const statusOptions = { timeoutMs: options.statusTimeoutMs ?? 3_000, env };
  const startOptions = { timeoutMs: options.startTimeoutMs ?? 10_000, env };

  try {
    const status = await run(["daemon", "status", "--json"], statusOptions);
    if (isDaemonStatusRunning(status.stdout)) return { status: "already-running" };

    const started = await run(["daemon", "start", "--json"], startOptions);
    const startedJson = parseJsonObject(started.stdout);
    const pid =
      typeof startedJson?.pid === "number" && Number.isFinite(startedJson.pid)
        ? startedJson.pid
        : undefined;
    if (!started.error && startedJson?.ok !== false) {
      options.logger?.debug("DeskDive daemon started", {
        module: "bootstrap.deskdive_runtime",
        ...(pid !== undefined ? { pid } : {}),
      });
      return { status: "started", ...(pid !== undefined ? { pid } : {}) };
    }

    // 并发启动竞争：另一个会话可能在我们失败的同时把 daemon 拉起来了，复查一次再判失败。
    const recheck = await run(["daemon", "status", "--json"], statusOptions);
    if (isDaemonStatusRunning(recheck.stdout)) return { status: "already-running" };

    const reason = (
      started.stderr ||
      (started.error instanceof Error ? started.error.message : String(started.error ?? "")) ||
      started.stdout ||
      "unknown error"
    )
      .trim()
      .slice(0, 500);
    options.logger?.debug("DeskDive daemon start failed", {
      module: "bootstrap.deskdive_runtime",
      reason,
    });
    return { status: "failed", reason };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    options.logger?.debug("DeskDive daemon ensure failed", {
      module: "bootstrap.deskdive_runtime",
      reason,
    });
    return { status: "failed", reason };
  }
}
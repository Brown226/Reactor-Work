/**
 * 工程连接层的自检：把「为什么连不上」拆成可逐项核对的事实。
 *
 * 逆向自 PKPM Agent 的 doctor 思路：用户报问题时，先给一份结构化诊断，
 * 而不是让他反复试。每一项都只陈述观察到的事实，不下结论。
 *
 * 设计边界：只读检查，不启动软件、不改配置、不写盘。
 */

import { existsSync } from "node:fs";

import { isPortOpen } from "./common.js";
import { listCapabilities } from "./capabilities.js";
import type { EngineeringCapability } from "./capabilities.js";
import { candidateRoots, isValidRoot, resolveExecutable } from "./discovery.js";
import { findMcpPortByPid } from "./port-lookup.js";
import { findProcessesByExecutable } from "./process-discovery.js";
import {
  getConnectedServers,
  isEngineeringCatalogFreshnessEnforced,
  listDesktopServerSpecs,
  listSupportedServers,
  resolveDesktopConnectorCatalog,
} from "./registry.js";
import type { DesktopServerSpec } from "./registry.js";
import { isEngineeringCatalogStale } from "../engineeringConnectorSync.js";
import { isComProgIdRegistered, resolveComProgIdExe } from "./win-registry.js";

/** 单项检查结果。 */
export interface DiagnosticCheck {
  name: string;
  ok: boolean;
  /**
   * 分级：ok=正常，missing=本机未安装（正常态），error=已装但探测失败。
   * 缺省时界面按 `ok` 推导，保留可选以兼容旧调用方。
   */
  level?: "ok" | "missing" | "error";
  /** 观察到的事实；失败时是「试了什么、看到什么」。 */
  detail: string;
  /** 建议动作；ok 时为空。 */
  suggestion?: string;
}

/** 自检报告。 */
export interface DiagnosticReport {
  healthy: boolean;
  checks: DiagnosticCheck[];
  /** 当前已连接的软件。 */
  connected: string[];
  /** 已登记支持的软件。 */
  supported: string[];
  /** 能力总览：每个登记软件能做什么，与 checks 同一次读取返回。 */
  capabilities: EngineeringCapability[];
  /**
   * 这份能力清单的来源。界面据此说明「服务端目录」还是「出厂内置清单」，
   * 避免管理台停用后界面照旧显示全部时无法自证原因。
   */
  catalog: DiagnosticCatalogMeta;
}

export interface DiagnosticCatalogMeta {
  source: "server" | "builtin";
  /** 本次返回的能力条数。 */
  count: number;
  revision?: string;
  fetchedAt?: string;
  /** 有服务端目录但已超出新鲜度窗口；此时新建连接会被守卫拦住。 */
  stale: boolean;
}

export interface DiagnoseOptions {
  /** 目标软件；缺省检查全部已登记软件的公共项。 */
  server?: string;
  /** 显式可执行文件路径，用于验证用户输入是否正确。 */
  exePath?: string;
}

/**
 * 执行自检。
 *
 * 不抛异常：任何一项检查失败都记入结果，让用户看到完整画面。
 */
export async function diagnose(options: DiagnoseOptions = {}): Promise<DiagnosticReport> {
  const checks: DiagnosticCheck[] = [];

  checks.push(platformCheck());
  checks.push(await pythonCheck());

  if (options.exePath) {
    checks.push(explicitExeCheck(options.exePath));
  }

  // 建模内核（bridge=mcp）走 MCP 握手，安装发现与运行实例检查与桌面软件不同：
  // 除了 exe 还要核对 PID 反查的 MCP 端口。按 bridge 分派，不再按名字硬编码，
  // 服务端新增同类内核时自动适用。
  if (options.server) {
    const spec = listDesktopServerSpecs().find((item) => item.serverName === options.server);
    if (spec) {
      checks.push(...(spec.bridge === "mcp" ? await modelingCoreChecks(spec) : [await desktopServerCheck(spec)]));
    }
  } else {
    // 未指定目标：逐个核对。这是「界面上能看到装了什么」的数据来源，不需要建立连接。
    for (const spec of listDesktopServerSpecs()) {
      checks.push(
        ...(spec.bridge === "mcp" ? await modelingCoreChecks(spec) : [await desktopServerCheck(spec)]),
      );
    }
  }

  // 能力总览与检查项一起返回：同一次 IPC、同一次刷新，避免界面出现两份时间点不同的快照。
  // 目录来源必须先解析：已登录（enforced）却只拿到内置清单时，一条能力都不下发——
  // 内置清单是出厂能力，管理台可能已整体停用，摆出来等于给出未经授权的可用性。
  const catalog = resolveDesktopConnectorCatalog();
  const catalogUnavailable =
    catalog.source === "builtin" && isEngineeringCatalogFreshnessEnforced();
  const capabilities = catalogUnavailable ? [] : await listCapabilities();

  return {
    healthy: checks.every((check) => check.ok),
    checks,
    connected: getConnectedServers(),
    supported: listSupportedServers(),
    capabilities,
    catalog: {
      source: catalog.source,
      count: capabilities.length,
      ...(catalog.revision ? { revision: catalog.revision } : {}),
      ...(catalog.fetchedAt ? { fetchedAt: catalog.fetchedAt } : {}),
      stale: catalog.source === "server" ? isEngineeringCatalogStale() : false,
    },
  };
}

function platformCheck(): DiagnosticCheck {
  const isWindows = process.platform === "win32";
  return {
    name: "平台",
    ok: isWindows,
    level: isWindows ? "ok" : "error",
    detail: `当前平台：${process.platform}`,
    suggestion: isWindows
      ? undefined
      : "工程软件的 COM 与 MCP 接口几乎都只在 Windows 上可用。当前平台只能验证逻辑，无法真实连接。",
  };
}

async function pythonCheck(): Promise<DiagnosticCheck> {
  const { execFile } = await import("node:child_process");
  const interpreter = process.platform === "win32" ? "python" : "python3";
  return new Promise((resolve) => {
    execFile(interpreter, ["--version"], { timeout: 5000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        resolve({
          name: "Python 解释器",
          ok: false,
          level: "error",
          detail: `未找到 ${interpreter}：${error.message}`,
          suggestion: "工程脚本需要 Python。请安装并确保在 PATH 中。",
        });
        return;
      }
      const version = (stdout || stderr).trim();
      resolve({
        name: "Python 解释器",
        ok: true,
        level: "ok",
        detail: `${interpreter} → ${version}`,
      });
    });
  });
}

function explicitExeCheck(exePath: string): DiagnosticCheck {
  const exists = existsSync(exePath);
  return {
    name: "指定的可执行文件",
    ok: exists,
    level: exists ? "ok" : "error",
    detail: exists ? `存在：${exePath}` : `不存在：${exePath}`,
    suggestion: exists ? undefined : "请确认路径与文件名，注意 Windows 路径分隔符。",
  };
}

/**
 * 单个桌面软件的检查：有 ProgID 的走 COM 注册检查，其余走安装位置检查。
 */
async function desktopServerCheck(
  spec: { serverName: string } & DesktopServerSpec,
): Promise<DiagnosticCheck> {
  if (spec.progId) {
    return comServerCheck({
      serverName: spec.serverName,
      productName: spec.productName,
      progId: spec.progId,
    });
  }
  return localApiServerCheck(spec);
}

/**
 * 非 COM 桌面软件的安装检查。
 *
 * 这类产品没有可查的 ProgID，只能核对「能否解析到可执行文件」：显式路径 >
 * 环境变量 > 上次成功路径。解析不到不代表未安装（可能装在未登记的位置），
 * 因此文案只说「未找到」，并给出环境变量与 exePath 两条补救路径。
 */
async function localApiServerCheck(
  spec: { serverName: string } & DesktopServerSpec,
): Promise<DiagnosticCheck> {
  const featurePaths = spec.featurePaths ?? [];
  const resolved = await resolveExecutable(
    {},
    {
      productName: spec.productName,
      exeName: spec.exeName,
      featurePaths,
      exeEnvVars: spec.exeEnvVars,
      rootEnvVars: spec.rootEnvVars,
    },
  );

  const remedy = spec.exeEnvVars?.length
    ? `设置环境变量 ${spec.exeEnvVars.join(" / ")}，或连接时传入 exePath`
    : "连接时传入 exePath";

  return {
    name: `安装位置 · ${spec.productName}`,
    ok: resolved !== undefined,
    level: resolved !== undefined ? "ok" : "missing",
    detail: resolved
      ? `找到可执行文件：${resolved.path}（来源：${resolved.source}）` +
        (spec.note ? `；${spec.note}` : "")
      : `按 exe 名 ${spec.exeName} 与环境变量探测，未找到安装位置。`,
    suggestion: resolved
      ? undefined
      : `安装 ${spec.productName} 后${remedy}，再重试；该软件经${spec.bridge}调用。`,
  };
}

/**
 * 单个 COM 系软件的安装检查。
 *
 * 判据是 ProgID 是否已注册：注册了才可能被 Dispatch 创建。exe 路径只用于
 * 展示；InprocServer32 型服务器（如 WPS 的 Office 兼容层）本就没有独立 exe，
 * 取不到是正常现象，不能据此判定「未安装」。
 */
async function comServerCheck(spec: {
  serverName: string;
  productName: string;
  progId: string;
}): Promise<DiagnosticCheck> {
  const registered = await isComProgIdRegistered(spec.progId);
  if (!registered) {
    return {
      name: `COM 注册 · ${spec.productName}`,
      ok: false,
      level: "missing",
      detail: `ProgID ${spec.progId} 未注册，未检测到安装。`,
      suggestion: `安装 ${spec.productName} 后重试；若已安装，确认其 COM 组件已注册。`,
    };
  }
  const exe = await resolveComProgIdExe(spec.progId);
  return {
    name: `COM 注册 · ${spec.productName}`,
    ok: true,
    level: "ok",
    detail: exe
      ? `ProgID ${spec.progId} 已注册，可执行文件 ${exe}`
      : `ProgID ${spec.progId} 已注册（进程内服务器，无独立 exe，Dispatch 时自动启动）。`,
  };
}

/**
 * 建模内核（bridge=mcp）的检查：安装发现 → 运行实例 → MCP 端口。
 *
 * 与桌面软件的区别在于最后一项：内核要靠 PID 反查 MCP 端口才能握手，
 * 而端口在启动画面阶段还没监听，所以单独列出来。安装发现参数全部取自
 * spec，不再写死 BIMBase 字面量。
 */
async function modelingCoreChecks(spec: { serverName: string } & DesktopServerSpec): Promise<DiagnosticCheck[]> {
  const checks: DiagnosticCheck[] = [];
  const featurePaths = spec.featurePaths ?? [];

  // 1. 安装发现
  const roots = await candidateRoots({
    productName: spec.productName,
    exeName: spec.exeName,
    featurePaths,
    exeEnvVars: spec.exeEnvVars,
    rootEnvVars: spec.rootEnvVars,
  });

  if (roots.length === 0) {
    checks.push({
      name: `安装发现 · ${spec.productName}`,
      ok: false,
      level: "missing",
      detail: "四路候选（环境变量 / 注册表三分支）都没有返回路径。",
      suggestion: spec.exeEnvVars?.length
        ? `设置环境变量 ${spec.exeEnvVars.join(" / ")} 指向 ${spec.exeName}，或在连接时显式传 exePath。`
        : `安装 ${spec.productName} 后重试，或在连接时显式传 exePath。`,
    });
    return checks;
  }

  const valid = roots.filter((root) => isValidRoot(root.path, featurePaths));
  checks.push({
    name: `安装发现 · ${spec.productName}`,
    ok: valid.length > 0,
    level: valid.length > 0 ? "ok" : "missing",
    detail:
      `候选 ${roots.length} 个，通过校验 ${valid.length} 个。` +
      (valid[0] ? `首个可用：${valid[0].path}（来源：${valid[0].source}）` : ""),
    suggestion:
      valid.length > 0
        ? undefined
        : `候选路径都缺少 ${featurePaths.join(" / ") || "特征目录"}，可能不是完整的安装位置。`,
  });

  // 2. 进程状态
  const firstRoot = valid[0];
  if (!firstRoot) return checks;

  const exe = `${firstRoot.path}/${spec.exeName}`.replace(/\\/g, "/");
  const processes = await findProcessesByExecutable(exe);
  const firstProcess = processes[0];
  checks.push({
    name: `运行实例 · ${spec.productName}`,
    ok: processes.length > 0,
    level: processes.length > 0 ? "ok" : "missing",
    detail:
      processes.length > 0
        ? `找到 ${processes.length} 个实例，首个 PID ${firstProcess?.pid}`
        : "未发现运行中的实例，连接时会尝试启动。",
  });

  // 进程存在不等于 MCP 可用：启动画面阶段软件不监听端口。这里直接把连接层
  // 使用的同一套 PID 反查结果暴露出来，避免用户只能看到「连不上」。
  if (firstProcess) {
    const port = await findMcpPortByPid(firstProcess.pid);
    checks.push({
      name: `MCP 端口 · ${spec.productName}`,
      ok: port !== undefined,
      level: port !== undefined ? "ok" : "missing",
      detail:
        port !== undefined
          ? `PID ${firstProcess.pid} 的监听端口 ${port} 可连接`
          : `PID ${firstProcess.pid} 没有可连接的监听端口`,
      suggestion:
        port !== undefined
          ? undefined
          : "软件可能仍在启动画面，或内嵌 MCP 脚本未加载；进入工程主界面后重试。",
    });
  }

  return checks;
}

/** 判断端口是否可连，供实机排查时手工调用。 */
export async function probePort(port: number, host = "127.0.0.1"): Promise<DiagnosticCheck> {
  const open = await isPortOpen(port, host);
  return {
    name: `端口 ${port}`,
    ok: open,
    detail: open ? `${host}:${port} 可连接` : `${host}:${port} 未监听`,
    suggestion: open ? undefined : "确认软件已启动且 MCP 服务已加载。",
  };
}

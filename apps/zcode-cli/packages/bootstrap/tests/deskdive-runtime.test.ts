import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const {
  DESKDIVE_MCP_SERVER_NAME,
  REACTOR_DESKDIVE_PATH_ENV,
  REACTOR_DESKTOP_CONTROL_ENGINE_ENV,
  REACTOR_DISABLE_DESKDIVE_ENV,
  ensureDeskDiveDaemon,
  findDeskDiveExecutable,
  resolveDesktopControlEngine,
  resolveDeskDiveRuntime,
  shouldExposeNativeComputerUse,
} = await import("../src/app/deskdive-runtime.js");

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "zcode-deskdive-runtime-"));
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

/** 在指定目录造一个假的 deskdive.exe，返回其绝对路径。 */
async function seedExecutable(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const exe = join(dir, "deskdive.exe");
  await writeFile(exe, "MZ\n");
  return exe;
}

describe("findDeskDiveExecutable", () => {
  it("显式覆盖：可指向 exe 本身", async () => {
    const exe = await seedExecutable(join(workspace, "green"));
    expect(findDeskDiveExecutable({ [REACTOR_DESKDIVE_PATH_ENV]: exe })).toBe(exe);
  });

  it("显式覆盖：可指向 exe 所在目录", async () => {
    const exe = await seedExecutable(join(workspace, "green"));
    expect(
      findDeskDiveExecutable({ [REACTOR_DESKDIVE_PATH_ENV]: join(workspace, "green") }),
    ).toBe(exe);
  });

  it("优先命中 LOCALAPPDATA\\DeskDive\\bin\\deskdive.exe（官方 install.ps1 默认位置）", async () => {
    const exe = await seedExecutable(join(workspace, "DeskDive", "bin"));
    expect(findDeskDiveExecutable({ LOCALAPPDATA: workspace })).toBe(exe);
  });

  it("官方目录缺失时回退到 LOCALAPPDATA\\Programs\\DeskDive\\deskdive.exe（旧落位）", async () => {
    const exe = await seedExecutable(join(workspace, "Programs", "DeskDive"));
    expect(findDeskDiveExecutable({ LOCALAPPDATA: workspace })).toBe(exe);
  });

  it("两处都有时优先官方目录", async () => {
    const official = await seedExecutable(join(workspace, "DeskDive", "bin"));
    await seedExecutable(join(workspace, "Programs", "DeskDive"));
    expect(findDeskDiveExecutable({ LOCALAPPDATA: workspace })).toBe(official);
  });

  it("命中 ProgramFiles\\DeskDive\\deskdive.exe", async () => {
    const exe = await seedExecutable(join(workspace, "PF", "DeskDive"));
    expect(findDeskDiveExecutable({ ProgramFiles: join(workspace, "PF") })).toBe(exe);
  });

  it("命中 PATH 上的 DeskDive 目录（兼容 Path 大小写）", async () => {
    const exe = await seedExecutable(join(workspace, "bin"));
    expect(findDeskDiveExecutable({ Path: `${join(workspace, "nope")};${join(workspace, "bin")}` })).toBe(exe);
  });

  it("打包态：从 zcode.cjs 所在 glm 目录回溯到 resources/tools/deskdive/deskdive.exe", async () => {
    const exe = await seedExecutable(join(workspace, "resources", "tools", "deskdive"));
    const entryDir = join(workspace, "resources", "glm");
    await mkdir(entryDir, { recursive: true });
    expect(findDeskDiveExecutable({}, { entryDirs: [entryDir] })).toBe(exe);
  });

  it("默认入口目录：process.argv[1] 位于 resources/glm 时可发现随包 exe", async () => {
    const exe = await seedExecutable(join(workspace, "resources", "tools", "deskdive"));
    const entryDir = join(workspace, "resources", "glm");
    await mkdir(entryDir, { recursive: true });
    const previousArgv1 = process.argv[1];
    process.argv[1] = join(entryDir, "zcode.cjs");
    try {
      expect(findDeskDiveExecutable({})).toBe(exe);
    } finally {
      process.argv[1] = previousArgv1;
    }
  });

  it("打包态：REACTOR_DESKDIVE_PATH 显式覆盖优先于内置 exe", async () => {
    await seedExecutable(join(workspace, "resources", "tools", "deskdive"));
    const override = await seedExecutable(join(workspace, "override"));
    const entryDir = join(workspace, "resources", "glm");
    await mkdir(entryDir, { recursive: true });
    expect(
      findDeskDiveExecutable(
        { [REACTOR_DESKDIVE_PATH_ENV]: override },
        { entryDirs: [entryDir] },
      ),
    ).toBe(override);
  });

  it("都没有时返回 undefined，不抛错", () => {
    expect(findDeskDiveExecutable({ LOCALAPPDATA: join(workspace, "empty") })).toBeUndefined();
  });
});

describe("resolveDeskDiveRuntime", () => {
  it("生成 stdio 配置：直接启动 deskdive.exe mcp（不带 --headless）", async () => {
    const exe = await seedExecutable(join(workspace, "DeskDive"));
    const runtime = resolveDeskDiveRuntime({ env: { [REACTOR_DESKDIVE_PATH_ENV]: exe } });
    expect(runtime?.executablePath).toBe(exe);
    expect(runtime?.mcpServer).toMatchObject({
      type: "stdio",
      command: exe,
      args: ["mcp"],
      timeoutMs: 600_000,
    });
    // 随包技能目录存在时挂出技能根（优先级高于内置技能包、低于插件根）。
    expect(runtime?.skillRoot).toMatchObject({
      priority: 999_000,
      scope: "system",
      source: "bundled",
    });
    expect(runtime?.skillRoot?.path).toMatch(/deskdive-skills$/u);
  });

  it("MCP 注册名固定为 deskdive", () => {
    expect(DESKDIVE_MCP_SERVER_NAME).toBe("deskdive");
  });

  it("组织策略：null（本地独立态）不限制；显式放行才注册；未放行/缺字段拒绝", async () => {
    const exe = await seedExecutable(join(workspace, "DeskDive"));
    const env = { [REACTOR_DESKDIVE_PATH_ENV]: exe };
    expect(resolveDeskDiveRuntime({ env, policy: null })).toBeDefined();
    expect(resolveDeskDiveRuntime({ env, policy: { computerUseAllowed: true } })).toBeDefined();
    expect(resolveDeskDiveRuntime({ env, policy: { computerUseAllowed: false } })).toBeUndefined();
    expect(resolveDeskDiveRuntime({ env, policy: {} })).toBeUndefined();
  });

  it("显式关闭开关生效", async () => {
    const exe = await seedExecutable(join(workspace, "DeskDive"));
    expect(
      resolveDeskDiveRuntime({
        env: { [REACTOR_DESKDIVE_PATH_ENV]: exe, [REACTOR_DISABLE_DESKDIVE_ENV]: "1" },
      }),
    ).toBeUndefined();
    expect(
      resolveDeskDiveRuntime({
        env: { [REACTOR_DESKDIVE_PATH_ENV]: exe, [REACTOR_DISABLE_DESKDIVE_ENV]: "true" },
      }),
    ).toBeUndefined();
  });

  it("找不到可执行文件时返回 undefined", () => {
    expect(resolveDeskDiveRuntime({ env: { LOCALAPPDATA: join(workspace, "empty") } })).toBeUndefined();
  });

  it("引擎为 native 时不注册 DeskDive（即使 exe 存在且策略为空）", async () => {
    const exe = await seedExecutable(join(workspace, "DeskDive"));
    expect(
      resolveDeskDiveRuntime({
        env: { [REACTOR_DESKDIVE_PATH_ENV]: exe, [REACTOR_DESKTOP_CONTROL_ENGINE_ENV]: "native" },
        policy: null,
      }),
    ).toBeUndefined();
  });

  it("引擎为 auto / deskdive（或未设置）时仍按原条件注册 DeskDive", async () => {
    const exe = await seedExecutable(join(workspace, "DeskDive"));
    for (const engine of [undefined, "auto", "deskdive", "AUTO", " deskdive "]) {
      const env = {
        [REACTOR_DESKDIVE_PATH_ENV]: exe,
        ...(engine === undefined ? {} : { [REACTOR_DESKTOP_CONTROL_ENGINE_ENV]: engine }),
      };
      expect(resolveDeskDiveRuntime({ env, policy: null })?.executablePath).toBe(exe);
    }
  });
});

describe("resolveDesktopControlEngine", () => {
  it("auto / deskdive / native 三值归一（大小写与空白不敏感）", () => {
    expect(resolveDesktopControlEngine("auto")).toBe("auto");
    expect(resolveDesktopControlEngine(" DeskDive ")).toBe("deskdive");
    expect(resolveDesktopControlEngine("NATIVE")).toBe("native");
  });

  it("缺省 / 空值 / 非法值按 auto：桌面能力不能静默消失", () => {
    expect(resolveDesktopControlEngine(undefined)).toBe("auto");
    expect(resolveDesktopControlEngine("")).toBe("auto");
    expect(resolveDesktopControlEngine("unknown")).toBe("auto");
  });

  it("env 名称与 shared 常量同口径", async () => {
    const shared = await import("@zcode/shared");
    expect(REACTOR_DESKTOP_CONTROL_ENGINE_ENV).toBe(shared.REACTOR_DESKTOP_CONTROL_ENGINE_ENV);
    expect(shared.DESKTOP_CONTROL_ENGINE_MODES).toEqual(["auto", "deskdive", "native"]);
  });
});

describe("shouldExposeNativeComputerUse", () => {
  it("auto：原生保留（DeskDive 阻塞时兜底）；native：开启；deskdive：关闭", () => {
    expect(shouldExposeNativeComputerUse("auto")).toBe(true);
    expect(shouldExposeNativeComputerUse("native")).toBe(true);
    expect(shouldExposeNativeComputerUse("deskdive")).toBe(false);
  });
});

describe("ensureDeskDiveDaemon", () => {
  const runningStatus = JSON.stringify({ status: { session: { state: "ready" } } });
  const unavailableStatus = JSON.stringify({
    detail: "error: unavailable",
    error: "unavailable",
    ok: false,
  });

  it("daemon 已在运行：只查 status，不重复 start", async () => {
    const calls: string[][] = [];
    const result = await ensureDeskDiveDaemon("C:/fake/deskdive.exe", {
      run: async (args) => {
        calls.push([...args]);
        return { stdout: runningStatus, stderr: "" };
      },
    });
    expect(result).toEqual({ status: "already-running" });
    expect(calls).toEqual([["daemon", "status", "--json"]]);
  });

  it("daemon 未运行时启动它并返回 pid", async () => {
    const calls: string[][] = [];
    const result = await ensureDeskDiveDaemon("C:/fake/deskdive.exe", {
      run: async (args) => {
        calls.push([...args]);
        if (args[1] === "status") return { stdout: unavailableStatus, stderr: "" };
        return { stdout: JSON.stringify({ pid: 4321 }), stderr: "" };
      },
    });
    expect(result).toEqual({ status: "started", pid: 4321 });
    expect(calls).toEqual([
      ["daemon", "status", "--json"],
      ["daemon", "start", "--json"],
    ]);
  });

  it("并发竞争：start 失败但复查发现别的进程已拉起 daemon → already-running", async () => {
    let statusCalls = 0;
    const result = await ensureDeskDiveDaemon("C:/fake/deskdive.exe", {
      run: async (args) => {
        if (args[1] === "status") {
          statusCalls += 1;
          return { stdout: statusCalls === 1 ? unavailableStatus : runningStatus, stderr: "" };
        }
        return {
          stdout: JSON.stringify({ ok: false, error: "runtime" }),
          stderr: "DeskDive: error: runtime",
          error: new Error("exit 1"),
        };
      },
    });
    expect(result).toEqual({ status: "already-running" });
    expect(statusCalls).toBe(2);
  });

  it("启动失败且复查仍未运行：返回 failed 不抛错", async () => {
    const result = await ensureDeskDiveDaemon("C:/fake/deskdive.exe", {
      run: async (args) => {
        if (args[1] === "status") return { stdout: unavailableStatus, stderr: "" };
        return {
          stdout: JSON.stringify({ ok: false, error: "runtime" }),
          stderr: "DeskDive: error: runtime",
          error: new Error("exit 1"),
        };
      },
    });
    expect(result.status).toBe("failed");
    if (result.status === "failed") expect(result.reason).toContain("runtime");
  });
});
import { ipcMain, utilityProcess, type BrowserWindow, type UtilityProcess } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { PlatformChannels } from "@zcode/shared";
import {
  preinstalledToolsToMainSchema,
  preinstalledToolsCommandSchema,
  type PreinstalledToolsCommand,
  type MainToPreinstalledToolsMessage,
  type PreinstalledToolsState,
} from "@zcode/shared/preinstalled-tools";
import { buildHostProcessEnv } from "@desktop/main/desktopRuntimeEnv.js";
import { isMainApplicationWindowWebContents } from "@desktop/main/resourceManagerWindow.js";
import type { PreinstalledToolsProcessHandle } from "@desktop/preinstalled-tools/contract.js";

// 路线 0（无需打包）：预装工具进程不再常驻整个会话。
// 实测它空闲占 132.7 MB Private / 140.3 MB WS，而只在 App 启动自动准备与用户打开预装工具对话框时需要：
// - 启动自动准备延后 3 s，避开启动关键路径；期间收到 getState/命令则立即拉起并保持 autoPrepare 语义；
// - 初始化与所有准备结束且无在飞请求后，空闲 60 s 自动退出释放整份进程内存；
// - 之后 getState/命令按需重新拉起（不再重复自动准备，恢复磁盘事实；自动准备只属于真正 App 启动）。
const INITIAL_SPAWN_DELAY_MS = 3_000;
const IDLE_DISPOSE_MS = 60_000;

type PreinstalledToolsConfiguration = Omit<
  Extract<MainToPreinstalledToolsMessage, { type: "initialize" }>,
  "type" | "autoPrepare"
>;

export function spawnPreinstalledToolsProcess(options: {
  hostProcessLocalEnv: Record<string, string>;
  configuration: Promise<PreinstalledToolsConfiguration>;
  windows: () => BrowserWindow[];
  logger: {
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
  };
}): PreinstalledToolsProcessHandle {
  let child: UtilityProcess | undefined;
  let disposing = false;
  let childInitialized = false;
  let disposal: Promise<void> | undefined;
  let resolveChildReady: (() => void) | undefined;
  let childReady: Promise<void> | undefined;
  let childState: PreinstalledToolsState | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let initialSpawnTimer: ReturnType<typeof setTimeout> | undefined;
  // 首次 fork 之后置 false：空闲退出/异常重启的 fork 只恢复磁盘事实，不重复自动下载。
  let autoPreparePending = true;
  let configurationPromise: Promise<PreinstalledToolsConfiguration> | undefined;
  const requests = new Map<
    string,
    {
      resolve: (state: PreinstalledToolsState) => void;
      reject: (error: Error) => void;
      message: Extract<MainToPreinstalledToolsMessage, { requestId: string }>;
    }
  >();

  const loadConfiguration = () => {
    if (!configurationPromise) {
      configurationPromise = options.configuration.catch((error) => {
        options.logger.error("[preinstalled-tools] process start failed", error);
        throw error;
      });
    }
    return configurationPromise;
  };

  const clearIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const hasActivePreparation = () =>
    childState?.tools.some((tool) => tool.status === "preparing") ?? false;

  const retireIdleChild = () => {
    idleTimer = undefined;
    if (disposing || !child || !childInitialized || requests.size > 0) return;
    if (hasActivePreparation()) return;
    const current = child;
    child = undefined;
    childInitialized = false;
    childReady = undefined;
    childState = undefined;
    resolveChildReady?.();
    resolveChildReady = undefined;
    options.logger.info(`[preinstalled-tools] idle dispose pid=${current.pid}`);
    const killTimer = setTimeout(() => {
      try {
        current.kill();
      } catch {
        /* 进程已退出 */
      }
    }, 1500);
    killTimer.unref?.();
    current.once("exit", () => clearTimeout(killTimer));
    try {
      current.postMessage({ type: "dispose" } satisfies MainToPreinstalledToolsMessage);
    } catch {
      try {
        current.kill();
      } catch {
        /* 进程已退出 */
      }
    }
  };

  const scheduleIdleTeardown = () => {
    clearIdleTimer();
    if (disposing || !child || !childInitialized || requests.size > 0) return;
    if (hasActivePreparation()) return;
    idleTimer = setTimeout(retireIdleChild, IDLE_DISPOSE_MS);
    // 空闲计时器不能把主进程事件循环钉住。
    idleTimer.unref?.();
  };

  const fork = (autoPrepare: boolean, configuration: PreinstalledToolsConfiguration) => {
    autoPreparePending = false;
    const current = utilityProcess.fork(
      join(import.meta.dirname, "../preinstalled-tools/process.js"),
      [],
      {
        serviceName: "zcode-preinstalled-tools",
        execArgv: ["--no-warnings"],
        env: {
          ...buildHostProcessEnv(options.hostProcessLocalEnv),
          ZCODE_PROCESS_LABEL: "preinstalled-tools",
        },
      },
    );
    child = current;
    childInitialized = false;
    childState = undefined;
    let initialized = false;
    let resolveReady!: () => void;
    childReady = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    resolveChildReady = resolveReady;
    current.once("spawn", () => {
      options.logger.info(`[preinstalled-tools] forked pid=${current.pid}`);
      current.postMessage({
        type: "initialize",
        ...configuration,
        autoPrepare,
      } satisfies MainToPreinstalledToolsMessage);
    });
    current.on("message", (raw: unknown) => {
      if (child !== current || disposing) return;
      const parsed = preinstalledToolsToMainSchema.safeParse(raw);
      if (!parsed.success) {
        options.logger.warn("[preinstalled-tools] invalid child message");
        return;
      }
      const message = parsed.data;
      if (message.type === "initialized") {
        initialized = true;
        childInitialized = true;
        resolveReady();
        scheduleIdleTeardown();
      } else if (message.type === "log") options.logger[message.level](message.message);
      else if (message.type === "command-error") {
        const pending = requests.get(message.requestId);
        pending?.reject(new Error("预装工具操作失败"));
        requests.delete(message.requestId);
        scheduleIdleTeardown();
      } else if (message.requestId) {
        childState = message.state;
        const pending = requests.get(message.requestId);
        pending?.resolve(message.state);
        requests.delete(message.requestId);
        scheduleIdleTeardown();
      } else {
        childState = message.state;
        for (const win of options.windows()) {
          if (!win.isDestroyed())
            win.webContents.send(PlatformChannels.PreinstalledToolsState, message.state);
        }
        scheduleIdleTeardown();
      }
    });
    current.once("exit", (code) => {
      options.logger.info(`[preinstalled-tools] exited pid=${current.pid} code=${code}`);
      resolveReady();
      // 空闲退出后 child 已指向 undefined（或被新按需实例替换）：不触碰新实例的请求与状态。
      if (child !== current) return;
      clearIdleTimer();
      for (const request of requests.values()) request.reject(new Error("预装工具进程已退出"));
      requests.clear();
      child = undefined;
      childInitialized = false;
      childReady = undefined;
      childState = undefined;
      resolveChildReady = undefined;
      if (disposing) return;
      // 修复原因：子进程在报告 initialized 前退出，说明启动本身失败（如模块加载失败）。此前无条件
      // 立即重拉，形成无上限的 fork 循环，查询也一直等 initialized 而挂起。目录与设置故障已在进程内
      // 表现为可重试失败，不会走到这里；所以停止重拉，放行等待中的查询，由 request 以错误结束。
      if (!initialized) {
        options.logger.error("[preinstalled-tools] exited before initialization; restart stopped");
        return;
      }
      // 新进程恢复磁盘事实，但自动准备只属于真正的 App 启动，避免故障循环重复下载。
      fork(false, configuration);
    });
  };

  const ensureChild = async () => {
    if (disposing) throw new Error("App 正在退出");
    if (child) {
      await childReady;
      return;
    }
    const configuration = await loadConfiguration();
    if (disposing) throw new Error("App 正在退出");
    if (!child) fork(autoPreparePending, configuration);
    await childReady;
  };

  const request = async (command?: PreinstalledToolsCommand) => {
    clearIdleTimer();
    if (disposing) throw new Error("App 正在退出");
    await ensureChild();
    if (disposing) throw new Error("App 正在退出");
    const current = child;
    if (!current) throw new Error("预装工具进程不可用");
    return new Promise<PreinstalledToolsState>((resolve, reject) => {
      const requestId = randomUUID();
      const message: Extract<MainToPreinstalledToolsMessage, { requestId: string }> = command
        ? { type: "command", requestId, command }
        : { type: "get-state", requestId };
      requests.set(requestId, { resolve, reject, message });
      try {
        current.postMessage(message);
      } catch (error) {
        requests.delete(requestId);
        reject(error);
        scheduleIdleTeardown();
      }
    });
  };
  const getState = () => request();
  ipcMain.handle(
    PlatformChannels.ExecutePreinstalledToolsCommand,
    async (event, value: unknown) => {
      if (!isMainApplicationWindowWebContents(event.sender.id))
        throw new Error("仅主窗口可操作预装工具");
      await request(preinstalledToolsCommandSchema.parse(value));
    },
  );
  ipcMain.handle(PlatformChannels.GetPreinstalledToolsState, (event) => {
    if (!isMainApplicationWindowWebContents(event.sender.id))
      throw new Error("仅主窗口可访问预装工具");
    return getState();
  });
  // 延后启动自动准备，避开启动关键路径；期间若收到查询/命令，ensureChild 会立即以 autoPrepare=true 拉起。
  initialSpawnTimer = setTimeout(() => {
    initialSpawnTimer = undefined;
    if (!disposing && !child) void ensureChild().catch(() => undefined);
  }, INITIAL_SPAWN_DELAY_MS);
  initialSpawnTimer.unref?.();
  return {
    getState,
    dispose() {
      if (disposal) return disposal;
      disposing = true;
      if (initialSpawnTimer) {
        clearTimeout(initialSpawnTimer);
        initialSpawnTimer = undefined;
      }
      clearIdleTimer();
      // 清单读取或子进程初始化尚未结束时，等待中的查询也必须随退出结束。
      resolveChildReady?.();
      resolveChildReady = undefined;
      ipcMain.removeHandler(PlatformChannels.GetPreinstalledToolsState);
      ipcMain.removeHandler(PlatformChannels.ExecutePreinstalledToolsCommand);
      disposal = new Promise<void>((resolve) => {
        const current = child;
        if (!current) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          current.kill();
          resolve();
        }, 1500);
        current.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          current.postMessage({ type: "dispose" } satisfies MainToPreinstalledToolsMessage);
        } catch {
          current.kill();
        }
      });
      return disposal;
    },
  };
}

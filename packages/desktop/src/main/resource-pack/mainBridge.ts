import { ipcMain, shell, type WebContents } from "electron";
import { rm, stat } from "node:fs/promises";
import { listExternalResourcePackRoots, resolveExternalResourcesRoot } from "@zcode/shared/node";
import {
  PlatformChannels,
  resourcePackListResponseSchema,
  type ResourcePackError,
  type ResourcePackProgress,
  type ResourcePackProgressEvent,
  type ResourcePackRelease,
  type ResourcePackSnapshot,
  type InstalledResourcePack,
} from "@zcode/shared";
import { isMainApplicationWindowWebContents } from "@desktop/main/resourceManagerWindow.js";
import { installResourcePack, readInstalledResourcePack } from "./installer.js";
import {
  ResourcePackFailure,
  normalizeResourcePackComponent,
  resolveResourcePackPlatformKey,
  resolveResourcePackRoot,
} from "./paths.js";

export interface ResourcePackHandle {
  getState(): Promise<ResourcePackSnapshot>;
  dispose(): void;
}

const LIST_TIMEOUT_MS = 15_000;

function normalizeBaseUrl(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new ResourcePackFailure("network");
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new ResourcePackFailure("network");
  }
  if (!/^https?:$/u.test(parsed.protocol)) throw new ResourcePackFailure("network");
  return parsed.href.replace(/\/+$/, "");
}

function errorCode(error: unknown): ResourcePackError {
  return error instanceof ResourcePackFailure ? error.code : "network";
}

function notify(
  sender: WebContents | null,
  event: ResourcePackProgressEvent | null,
): void {
  if (!sender || sender.isDestroyed()) return;
  sender.send(PlatformChannels.ResourcePackProgress, event);
}

/**
 * 安装完成后通知渲染端弹一次「需要重启」提醒。
 *
 * 不在 main 侧重启进程：资源包在进程启动时才注入预装工具，当前会话继续用已加载的资源，
 * 由用户在弹窗里自己决定什么时候重启（避免打断正在跑的会话）。
 */
function notifyRestartRequired(sender: WebContents | null, release: ResourcePackRelease): void {
  if (!sender || sender.isDestroyed()) return;
  sender.send(PlatformChannels.ResourcePackRestartRequired, {
    component: release.component,
    displayName: release.displayName ?? null,
  });
}

/**
 * 资源包主进程桥：列表（网络）+ 按组件安装（下载/校验/解压/替换）+ 本机事实。
 * 同一时刻只允许一个安装任务；进度按组件推给发起安装的 renderer，不落盘、不排队。
 */
export function createResourcePackBridge(options: {
  logger: { info(...args: unknown[]): void; error(...args: unknown[]): void };
}): ResourcePackHandle {
  let active: { component: string; controller: AbortController; promise: Promise<unknown> } | null =
    null;
  let activeProgress: ResourcePackProgress | null = null;

  const getState = async (): Promise<ResourcePackSnapshot> => {
    const packs: ResourcePackSnapshot["packs"] = [];
    for (const entry of listExternalResourcePackRoots()) {
      const installed = await readInstalledResourcePack(entry.root).catch(() => null);
      packs.push({
        component: entry.component,
        installed,
        progress: active?.component === entry.component ? activeProgress : null,
        error: null,
      });
    }
    // 升级前装的单包目录：component 为空串，仍然可展示/卸载。
    const legacyRoot = resolveExternalResourcesRoot();
    if (legacyRoot) {
      const installed = await readInstalledResourcePack(legacyRoot).catch(() => null);
      if (installed) {
        packs.push({
          component: "",
          installed,
          progress: active?.component === "" ? activeProgress : null,
          error: null,
        });
      }
    }
    return { packs };
  };

  const list = async (baseUrl: unknown) => {
    const base = normalizeBaseUrl(baseUrl);
    const platform = resolveResourcePackPlatformKey();
    const url = `${base}/api/v1/resource-packs?platform=${encodeURIComponent(platform)}`;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
      if (!response.ok) return { releases: [], error: "network" as const };
      const parsed = resourcePackListResponseSchema.safeParse(await response.json());
      if (!parsed.success) return { releases: [], error: "network" as const };
      return { releases: parsed.data.packs };
    } catch (error) {
      options.logger.error("[resource-pack] list failed", error);
      return { releases: [], error: "network" as const };
    }
  };

  const install = async (
    sender: WebContents | null,
    input: unknown,
  ): Promise<{ installed: InstalledResourcePack } | { error: ResourcePackError }> => {
    if (active) return { error: "network" };
    const payload = input as { baseUrl?: unknown; release?: unknown } | null;
    try {
      const baseUrl = normalizeBaseUrl(payload?.baseUrl);
      const release: ResourcePackRelease = resourcePackListResponseSchema.shape.packs.element.parse(
        payload?.release,
      );
      const component = normalizeResourcePackComponent(release.component);
      const root = resolveResourcePackRoot(component);
      const controller = new AbortController();
      activeProgress = { phase: "downloading", receivedBytes: 0, totalBytes: release.sizeBytes };
      const promise = installResourcePack({
        root,
        baseUrl,
        release,
        signal: controller.signal,
        onProgress: (next) => {
          activeProgress = next;
          notify(sender, { component, progress: next });
        },
      })
        .then((installed) => {
          notify(sender, { component, progress: null });
          return installed;
        })
        .catch((error: unknown) => {
          options.logger.error("[resource-pack] install failed", { component, error });
          throw new ResourcePackFailure(errorCode(error));
        })
        .finally(() => {
          active = null;
          activeProgress = null;
        });
      active = { component, controller, promise };
      const installed = await promise;
      // 安装完成不强制重启：当前进程继续用已加载的资源，只通知渲染端提醒用户自己重启。
      options.logger.info("[resource-pack] installed", {
        component,
        version: installed.version,
      });
      notifyRestartRequired(sender, release);
      return { installed };
    } catch (error) {
      return { error: errorCode(error) };
    }
  };

  const uninstall = async (component: unknown): Promise<void> => {
    const normalized = normalizeResourcePackComponent(component);
    if (active && active.component === normalized) active.controller.abort();
    const root = resolveResourcePackRoot(normalized);
    await rm(root, { recursive: true, force: true });
    // 组件目录空了就把 packs/<component> 一并清掉，避免留下空壳。
    if (normalized) {
      const parent = root.replace(/([\\/])current$/u, "");
      await stat(parent)
        .then((info) => (info.isDirectory() ? rm(parent, { recursive: true, force: true }) : null))
        .catch(() => null);
    }
    activeProgress = null;
  };

  const reveal = async (component: unknown): Promise<void> => {
    const root = resolveResourcePackRoot(component);
    const exists = await stat(root).then(
      (info) => info.isDirectory(),
      () => false,
    );
    if (!exists) return;
    await shell.openPath(root);
  };

  ipcMain.handle(PlatformChannels.GetResourcePackState, (event) => {
    if (!isMainApplicationWindowWebContents(event.sender.id))
      throw new Error("仅主窗口可访问资源包");
    return getState();
  });
  ipcMain.handle(PlatformChannels.ListResourcePacks, (event, baseUrl: unknown) => {
    if (!isMainApplicationWindowWebContents(event.sender.id))
      throw new Error("仅主窗口可访问资源包");
    return list(baseUrl);
  });
  ipcMain.handle(PlatformChannels.InstallResourcePack, (event, input: unknown) => {
    if (!isMainApplicationWindowWebContents(event.sender.id))
      throw new Error("仅主窗口可安装资源包");
    return install(event.sender, input);
  });
  ipcMain.handle(PlatformChannels.CancelResourcePackInstall, (event) => {
    if (!isMainApplicationWindowWebContents(event.sender.id))
      throw new Error("仅主窗口可取消资源包安装");
    active?.controller.abort();
  });
  ipcMain.handle(PlatformChannels.UninstallResourcePack, async (event, component: unknown) => {
    if (!isMainApplicationWindowWebContents(event.sender.id))
      throw new Error("仅主窗口可卸载资源包");
    await uninstall(component);
  });
  ipcMain.handle(PlatformChannels.RevealResourcePack, async (event, component: unknown) => {
    if (!isMainApplicationWindowWebContents(event.sender.id))
      throw new Error("仅主窗口可定位资源包");
    await reveal(component);
  });

  return {
    getState,
    dispose() {
      active?.controller.abort();
      active = null;
      activeProgress = null;
      ipcMain.removeHandler(PlatformChannels.GetResourcePackState);
      ipcMain.removeHandler(PlatformChannels.ListResourcePacks);
      ipcMain.removeHandler(PlatformChannels.InstallResourcePack);
      ipcMain.removeHandler(PlatformChannels.CancelResourcePackInstall);
      ipcMain.removeHandler(PlatformChannels.UninstallResourcePack);
      ipcMain.removeHandler(PlatformChannels.RevealResourcePack);
    },
  };
}

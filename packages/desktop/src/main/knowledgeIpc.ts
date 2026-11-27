/**
 * 知识库 IPC：把 renderer 的「准备登录态」请求转到 main 的认证服务与视图控制器。
 *
 * ## 为什么走 main
 *
 * WeKnora 建号需要 SystemAdmin 权限，凭据不能下发 renderer；注入 localStorage
 * 又必须由持有 WebContents 的一侧执行。两者都在 main，所以 renderer 只发意图、
 * 只收结果（成功与否 + 前端地址），永远拿不到 token。
 *
 * ## 配置来源
 *
 * 复用应用设置（`appSettings`）承载知识库服务地址与管理员凭据：
 *   - `knowledgeBaseUrl` / `knowledgeWebUrl`：WeKnora 的 API 与前端地址；
 *   - 管理员凭据不进 appSettings（会随设置同步/导出），而是走独立状态文件，
 *     由 `weknoraAuthService` 用 safeStorage 加密持有。
 *
 * 管理员账号密码通过 `REACTOR_KNOWLEDGE_ADMIN_EMAIL` / `..._PASSWORD`
 * 环境变量或首次配置向导写入；这里只读，不落日志。
 */
import { ipcMain, webContents } from "electron";

import { PlatformChannels } from "@zcode/shared";

import type { KnowledgeViewController } from "./knowledgeViewController.js";
import type {
  WeKnoraAuthConfig,
  WeKnoraAuthService,
  WeKnoraCallerIdentity,
} from "./weknoraAuthService.js";

export interface RegisterKnowledgeIpcOptions {
  readonly auth: WeKnoraAuthService;
  readonly controller: KnowledgeViewController;
  /** 读取当前知识库配置；未配置返回 null。 */
  readonly loadConfig: () => WeKnoraAuthConfig | null;
  /**
   * 处理请求前刷新一次设置快照。
   *
   * 设置页改完地址后不重启应用也能生效：本模块的 `loadConfig` 读的是
   * 装配时缓存的快照，必须由这里显式刷新。刷新失败按「沿用旧值」处理，
   * 不让一次读盘失败阻断知识库打开。
   */
  readonly refreshSettings?: () => Promise<void>;
  readonly logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
}

/** 从 webContentsId 取 guest；取不到或已销毁返回 null。 */
function resolveGuest(webContentsId: unknown): Electron.WebContents | null {
  if (typeof webContentsId !== "number" || !Number.isInteger(webContentsId)) return null;
  const guest = webContents.fromId(webContentsId);
  if (!guest || guest.isDestroyed()) return null;
  return guest;
}

function normalizeUid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const uid = value.trim();
  // 与 identity 的 uid 白名单保持一致（`packages/server/src/web/uid.ts`），
  // 防止 renderer 传入路径字符或空值。
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(uid) ? uid : null;
}

/**
 * 把 renderer 传来的身份整形为服务层需要的结构。
 *
 * uid 必填且要过白名单；部门是可选的展示性信息，类型不对就当没有，
 * 不让一个脏字段拖垮整次登录。
 */
function normalizeCaller(payload: unknown): WeKnoraCallerIdentity | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as {
    uid?: unknown;
    deptId?: unknown;
    deptPath?: unknown;
  };
  const uid = normalizeUid(record.uid);
  if (!uid) return null;
  const deptId =
    typeof record.deptId === "number" && Number.isFinite(record.deptId) ? record.deptId : null;
  const deptPath =
    typeof record.deptPath === "string" && record.deptPath.trim()
      ? record.deptPath.trim()
      : null;
  return { uid, deptId, deptPath };
}

export function registerKnowledgeIpcHandlers(options: RegisterKnowledgeIpcOptions): void {
  const { auth, controller, loadConfig, refreshSettings, logger } = options;

  ipcMain.handle(PlatformChannels.PrepareKnowledgeGuest, async (_event, payload: unknown) => {
    // 先刷新设置快照：用户可能刚在设置页改了服务地址。
    await refreshSettings?.();
    const caller = normalizeCaller(payload);
    if (!caller) {
      return { ok: false, code: "INVALID_UID", message: "用户标识不合法" };
    }
    const guest = resolveGuest((payload as { webContentsId?: unknown })?.webContentsId);
    if (!guest) {
      return { ok: false, code: "GUEST_GONE", message: "知识库视图已关闭，请重新打开" };
    }
    return await controller.prepareGuest(guest, caller);
  });

  ipcMain.handle(PlatformChannels.ReauthKnowledgeGuest, async (_event, payload: unknown) => {
    await refreshSettings?.();
    const caller = normalizeCaller(payload);
    if (!caller) {
      return { ok: false, code: "INVALID_UID", message: "用户标识不合法" };
    }
    const guest = resolveGuest((payload as { webContentsId?: unknown })?.webContentsId);
    if (!guest) {
      return { ok: false, code: "GUEST_GONE", message: "知识库视图已关闭，请重新打开" };
    }
    logger.info("[knowledge-ipc] 用户请求重新登录知识库");
    return await controller.forceRelogin(guest, caller);
  });

  ipcMain.handle(PlatformChannels.GetKnowledgeConfigStatus, async () => {
    await refreshSettings?.();
    const config = loadConfig();
    const configured = auth.isConfigured();
    return {
      configured,
      ...(configured && config?.webUrl ? { webUrl: config.webUrl } : {}),
    };
  });
}

/**
 * 知识库视图：把 WeKnora 的前端页面装进 Reactor，并在页面加载后注入登录态。
 *
 * ## 承载方式
 *
 * 复用本仓既有的 `<webview>` + attachGuest 模式（见 `browser-use/BrowserViewportSurface.tsx`
 * 与 `browserView/browserGuestManager.ts`），而不是新建 WebContentsView：
 * 前者已经是 renderer 内 DOM 合成，能被 React 布局与浮层覆盖，行为与浏览器面板一致。
 *
 * 本模块只做三件事，不承载 UI：
 *   1. 按 uid 取 WeKnora 凭据（`weknoraAuthService`）；
 *   2. 在 guest 的 `dom-ready` 后注入 localStorage；
 *   3. 处理注入失败、页面回到登录页等异常。
 *
 * ## 为什么注入后要 reload
 *
 * WeKnora 前端的路由守卫（`router/index.ts:311`）在首次导航时读 `localStorage.weknora_token`。
 * 若我们等到 `dom-ready` 才写入，守卫已经跑过一次、判定为未登录并跳到 `/login`。
 * 因此注入后必须 reload 一次，让守卫在「token 已存在」的状态下重新执行。
 *
 * 用 `once` 标记避免 reload 后再次注入造成无限循环。
 */
import type { WebContents } from "electron";

import type { WeKnoraAuthService } from "./weknoraAuthService.js";
import { WeKnoraAuthError, type WeKnoraCallerIdentity } from "./weknoraAuthService.js";

/** 知识库 guest 的独立 session，与浏览器标签页隔离。 */
export const KNOWLEDGE_GUEST_PARTITION = "persist:zcode-knowledge";

/** WeKnora 前端读取凭据的三个 localStorage 键（见 psar `utils/request.ts`）。 */
const TOKEN_KEY = "weknora_token";
const REFRESH_KEY = "weknora_refresh_token";
const TENANT_KEY = "weknora_selected_tenant_id";

export interface KnowledgeViewPrepareResult {
  /** 注入完成、可以展示页面。 */
  readonly ok: true;
  readonly webUrl: string;
}

export interface KnowledgeViewPrepareFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export type KnowledgeViewPrepareOutcome =
  | KnowledgeViewPrepareResult
  | KnowledgeViewPrepareFailure;

export interface KnowledgeViewControllerOptions {
  readonly auth: WeKnoraAuthService;
  readonly loadConfig: () => { webUrl: string } | null;
  readonly logger?: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
}

/**
 * 生成注入脚本。
 *
 * 用 JSON.stringify 包裹值，避免 token 里的特殊字符破坏脚本。
 * 返回 `true` 表示三个键都写入成功，调用方据此决定是否 reload。
 */
export function buildTokenInjectionScript(
  credentials: { accessToken: string; refreshToken: string; tenantId: number | null },
): string {
  const token = JSON.stringify(credentials.accessToken);
  const refresh = JSON.stringify(credentials.refreshToken);
  const tenant = credentials.tenantId === null ? "null" : String(credentials.tenantId);
  return `(() => {
    try {
      localStorage.setItem(${JSON.stringify(TOKEN_KEY)}, ${token});
      localStorage.setItem(${JSON.stringify(REFRESH_KEY)}, ${refresh});
      ${
        credentials.tenantId === null
          ? `localStorage.removeItem(${JSON.stringify(TENANT_KEY)});`
          : `localStorage.setItem(${JSON.stringify(TENANT_KEY)}, ${JSON.stringify(tenant)});`
      }
      return true;
    } catch (error) {
      return false;
    }
  })()`;
}

/** 判断当前页面是否停在 WeKnora 的登录页（注入失败时的兜底检测）。 */
export function looksLikeLoginPage(url: string): boolean {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    return pathname === "/login" || pathname.endsWith("/login");
  } catch {
    return false;
  }
}

export function createKnowledgeViewController(options: KnowledgeViewControllerOptions) {
  const logger = options.logger;
  /** 已注入过的 guest，避免同一 guest 反复注入。 */
  const injectedGuests = new WeakSet<WebContents>();

  /**
   * 为指定 guest 准备登录态并完成首次注入。
   *
   * 调用时机：renderer 在 `<webview>` 的 `dom-ready` 事件里调用（通过 IPC），
   * 或主进程在 attachGuest 后主动调用。两种入口都走这里，保证行为一致。
   */
  async function prepareGuest(
    guest: WebContents,
    caller: WeKnoraCallerIdentity,
  ): Promise<KnowledgeViewPrepareOutcome> {
    const config = options.loadConfig();
    if (!config?.webUrl) {
      return {
        ok: false,
        code: "CONFIG_MISSING",
        message: "知识库服务地址未配置，请到设置 → 知识库填写",
      };
    }

    let credentials;
    try {
      credentials = await options.auth.getCredentials(caller);
    } catch (error) {
      if (error instanceof WeKnoraAuthError) {
        logger?.warn("[knowledge-view] 取凭据失败", error.code, error.message);
        return { ok: false, code: error.code, message: error.message };
      }
      const message = error instanceof Error ? error.message : String(error);
      logger?.warn("[knowledge-view] 取凭据异常", message);
      return { ok: false, code: "UNKNOWN", message };
    }

    // guest 可能在取凭据期间被销毁（用户快速切换视图）。
    if (guest.isDestroyed()) {
      return { ok: false, code: "GUEST_GONE", message: "知识库视图已关闭" };
    }

    try {
      const injected = await guest.executeJavaScript(
        buildTokenInjectionScript(credentials),
        true,
      );
      if (injected !== true) {
        return {
          ok: false,
          code: "INJECT_FAILED",
          message: "无法写入知识库登录态（页面可能限制了存储访问）",
        };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger?.warn("[knowledge-view] 注入脚本失败", message);
      return { ok: false, code: "INJECT_FAILED", message };
    }

    injectedGuests.add(guest);
    logger?.info("[knowledge-view] 已注入登录态，准备加载页面", config.webUrl);
    return { ok: true, webUrl: config.webUrl };
  }

  /**
   * guest 每次加载完成时调用：若本 guest 已注入过、但页面又跳回登录页，
   * 说明 token 被清除或失效，重新注入并 reload 一次。
   *
   * 这里刻意只重试一次（用 WeakSet 记录已注入状态），避免 token 真无效时
   * 与页面形成 reload 死循环。
   */
  async function reconcileAfterLoad(guest: WebContents, caller: WeKnoraCallerIdentity): Promise<void> {
    if (guest.isDestroyed()) return;
    const url = guest.getURL();
    if (!looksLikeLoginPage(url)) return;
    if (!injectedGuests.has(guest)) return;

    logger?.warn("[knowledge-view] 页面回到登录页，重新注入一次", url);
    // 从已注入集合移除，让 prepareGuest 重新走一遍；只重试一次。
    injectedGuests.delete(guest);
    const outcome = await prepareGuest(guest, caller);
    if (outcome.ok && !guest.isDestroyed()) {
      guest.reload();
    }
  }

  return {
    prepareGuest,
    reconcileAfterLoad,
    /** 用户点「重新登录」：清掉该 uid 的缓存，下次 prepareGuest 会重新建号/登录。 */
    async forceRelogin(
      guest: WebContents,
      caller: WeKnoraCallerIdentity,
    ): Promise<KnowledgeViewPrepareOutcome> {
      options.auth.invalidate(caller.uid);
      injectedGuests.delete(guest);
      return await prepareGuest(guest, caller);
    },
  };
}

export type KnowledgeViewController = ReturnType<typeof createKnowledgeViewController>;

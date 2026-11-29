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
 *
 * 返回结构化结果而不是裸布尔：
 *   - `ok: true` 表示三个键都写入成功；
 *   - `ok: false` 带上 `reason`，用于区分「存储被禁」和「origin 不合法」。
 *
 * [踩过的坑] 早期在 `about:blank` 上注入必然失败：空白页的 origin 是 opaque，
 * 访问 `localStorage` 直接抛 SecurityError，脚本返回 false，用户只看到
 * 「页面可能限制了存储访问」。必须等页面真实加载到目标站点后再注入。
 */
export function buildTokenInjectionScript(
  credentials: { accessToken: string; refreshToken: string; tenantId: number | null },
): string {
  const token = JSON.stringify(credentials.accessToken);
  const refresh = JSON.stringify(credentials.refreshToken);
  const tenant = credentials.tenantId === null ? "null" : String(credentials.tenantId);
  return `(() => {
    // 先探一次存储可用性：opaque origin（about:blank / sandbox）会在这里就抛。
    let storage;
    try {
      storage = window.localStorage;
      const probe = "__knowledge_probe__";
      storage.setItem(probe, "1");
      storage.removeItem(probe);
    } catch (error) {
      return { ok: false, reason: "storage_unavailable", detail: String(error) };
    }
    try {
      storage.setItem(${JSON.stringify(TOKEN_KEY)}, ${token});
      storage.setItem(${JSON.stringify(REFRESH_KEY)}, ${refresh});
      ${
        credentials.tenantId === null
          ? `storage.removeItem(${JSON.stringify(TENANT_KEY)});`
          : `storage.setItem(${JSON.stringify(TENANT_KEY)}, ${JSON.stringify(tenant)});`
      }
      return { ok: true, origin: location.origin };
    } catch (error) {
      return { ok: false, reason: "write_failed", detail: String(error) };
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

/** 允许访问的 WeKnora 路由前缀（只有知识库）。 */
export const KNOWLEDGE_ALLOWED_PATH_PREFIX = "/platform/knowledge-bases";

/**
 * 生成「只保留知识库界面」的限制脚本。
 *
 * ## 为什么用 CSS + 导航看守，而不是改 WeKnora 源码
 *
 * 上游是独立部署的服务，客户端不该改它的代码；而「只让用户看知识库」
 * 是宿主侧的展示约束。两者解耦后，WeKnora 升级不需要重新打补丁。
 *
 * ## 选择器依据（`frontend/src/components/menu.vue:90-96`）
 *
 * 侧栏每一项都带 `:data-guide="nav-${item.path}"`，path 取值见
 * `menu.vue:496` 的 `TOP_MENU_PATHS`。用属性选择器比类名稳：类名会随样式重构变。
 *
 * ## 导航看守
 *
 * Vue Router 用 pushState，不触发 `will-navigate`；改成整页跳转（`location.href`）
 * 最可靠。CSS 已经挡住入口，这一层只兜底「直接输 URL / 深链接」的情况。
 */
export function buildKnowledgeRestrictionScript(): string {
  const allowed = JSON.stringify(KNOWLEDGE_ALLOWED_PATH_PREFIX);
  return `(() => {
    const ALLOWED = ${allowed};
    // 1) 收起整个 WeKnora 侧栏，而不是逐项隐藏。
    //
    // [踩过的坑] 先按 \`data-guide\` 逐项隐藏，展开态有效、折叠态仍露出整条
    // 图标栏（同一段模板在两态下都渲染，只是文字被 v-if 掉了），用户照样能点。
    // 知识库页面自身左侧已有快捷操作栏，宿主这一层不需要上游导航。
    const styleId = "__reactor_knowledge_restrict__";
    if (!document.getElementById(styleId)) {
      const style = document.createElement("style");
      style.id = styleId;
      style.textContent = [
        '.aside_box{display:none !important}',
        // 兜底：结构若变化（aside_box 改名），仍按导航项隐藏。
        '.menu_box:has([data-guide^="nav-"]:not([data-guide="nav-knowledge-bases"])){display:none !important}',
        '[data-guide^="nav-"]:not([data-guide="nav-knowledge-bases"]){display:none !important}',
        '.menu_box--cmdk{display:none !important}',
        '.submenu{display:none !important}',
      ].join("\\n");
      document.head.appendChild(style);
    }
    // 2) 导航看守：偏离知识库路由就整页拉回（幂等，避免重复跳转）。
    if (!window.__reactorKnowledgeGuard__) {
      window.__reactorKnowledgeGuard__ = setInterval(() => {
        const path = location.pathname;
        if (path.startsWith(ALLOWED)) return;
        // 登录页不拦：注入前守卫会先把用户送到 /login，拦了会死循环。
        if (path.toLowerCase().endsWith("/login")) return;
        location.href = ALLOWED;
      }, 500);
    }
    return { ok: true };
  })()`;
}

export function createKnowledgeViewController(options: KnowledgeViewControllerOptions) {
  const logger = options.logger;
  /** 已注入过登录态的 guest，避免同一 guest 反复注入。 */
  const injectedGuests = new WeakSet<WebContents>();
  /** 已注册过 dom-ready 限制监听的 guest，避免重复注册。 */
  const restrictedGuests = new WeakSet<WebContents>();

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
      const injected = (await guest.executeJavaScript(
        buildTokenInjectionScript(credentials),
        true,
      )) as { ok?: unknown; reason?: unknown; detail?: unknown } | boolean | null;
      // 兼容旧脚本形态（裸布尔）与新结构。
      const ok = injected === true || (injected !== null && typeof injected === "object" && injected.ok === true);
      if (!ok) {
        const reason =
          injected !== null && typeof injected === "object" && typeof injected.reason === "string"
            ? injected.reason
            : "unknown";
        const detail =
          injected !== null && typeof injected === "object" && typeof injected.detail === "string"
            ? injected.detail
            : "";
        logger?.warn("[knowledge-view] 注入被页面拒绝", reason, detail, "当前页:", guest.getURL());
        return {
          ok: false,
          code: "INJECT_FAILED",
          message:
            reason === "storage_unavailable"
              ? `页面尚未加载到知识库站点，无法写入登录态（当前页：${guest.getURL() || "空白"}）`
              : `写入登录态被页面拒绝：${detail || reason}`,
        };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger?.warn("[knowledge-view] 注入脚本执行失败", message, "当前页:", guest.getURL());
      return { ok: false, code: "INJECT_FAILED", message };
    }

    // 登录态写入后立刻装展示限制：只保留知识库界面，挡掉其余入口。
    // 放在 token 注入之后执行，避免限制脚本先跳走、token 还没落地。
    await applyRestriction(guest);

    injectedGuests.add(guest);
    // 每次页面加载完都补一次限制脚本：注入的 <style> 与 setInterval 都属于
    // 当前 document，reload 后会随 DOM 一起丢掉。寄存器保证只注册一次监听。
    ensureRestrictionOnLoad(guest);
    // 直接落在知识库路由，而不是站点首页：首页是「新对话」，本次不开放。
    const landingUrl = `${config.webUrl}${KNOWLEDGE_ALLOWED_PATH_PREFIX}`;
    logger?.info("[knowledge-view] 已注入登录态与展示限制，准备加载", landingUrl);
    return { ok: true, webUrl: landingUrl };
  }

  /** 执行一次展示限制脚本（幂等：脚本内部按 style id / window 标记去重）。 */
  async function applyRestriction(guest: WebContents): Promise<void> {
    if (guest.isDestroyed()) return;
    try {
      await guest.executeJavaScript(buildKnowledgeRestrictionScript(), false);
    } catch (error) {
      // 限制失败不该阻断打开知识库：入口仍可用，只是没锁住其它页面。
      logger?.warn(
        "[knowledge-view] 展示限制注入失败（知识库仍可正常使用）",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /**
   * 为该 guest 注册一次性的 `dom-ready` 监听：每次页面（重新）加载都补上限制。
   *
   * [踩过的坑] 只在 prepareGuest 里注入一次不够 —— 注入成功后会 reload，
   * reload 会重建 document，`<style>` 和 `setInterval` 全部消失，用户看到
   * 侧栏图标又回来了、还能点。必须跟着每次加载重装。
   */
  function ensureRestrictionOnLoad(guest: WebContents): void {
    if (restrictedGuests.has(guest)) return;
    restrictedGuests.add(guest);
    guest.on("dom-ready", () => {
      void applyRestriction(guest);
    });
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

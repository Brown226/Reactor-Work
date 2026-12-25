/* eslint-disable max-lines -- Web 入口集中编排启动、路由与 workspace shell wiring，与 Root.tsx 同样先保持入口收口，避免跨层状态拆散。 */
// Win7 客户端最高只能升到 Chromium 109：垫片与颜色回退必须排在任何共享模块之前求值。
// 两者都只在 Web 入口引入，桌面端 renderer 入口不引用，因此不进桌面产物。
import "./polyfills.js";
// pdf.js 的 worker 线程需要同一份垫片；必须在 UI 模块之前把 workerSrc 指过去。
import "./web-pdf-worker.js";
import "./legacyChrome109.css";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  AppErrorBoundary,
  Root,
  ZCodeIntlProvider,
  generateMobileDeviceFingerprint,
  playTaskNotificationSound,
  setStreamClientId,
  type Theme,
  installPageWatermark,
  showModelProviderWithoutDevTap,
} from "@zcode/ui";
import "@zcode/ui/styles.css";
// 全局页面水印：Web 端所有页面（含登录、分享页与主界面）统一叠加。
installPageWatermark();
import { connectViaWebSocket } from "@zcode/client";
import { WebCallbackPage } from "./auth/WebCallbackPage.js";
import { createWebAuthService } from "./auth/webAuthService.js";
import { WebLoginScreen } from "./auth/WebLoginScreen.js";
import { WEB_ZAI_OAUTH_CONFIG, resolveWebAuthDevReturnTo } from "./auth/webZaiOAuthConfig.js";
import { parseOAuthState, resolveSafeAppReturnTo } from "./auth/oauthStateCodec.js";
import { resolveWebCommunityUrl, resolveWebHelpConfig } from "./communityUrl.js";
import {
  ConversationShareLandingLoader,
  ConversationShareLandingStatus,
} from "./share/ConversationShareLandingPage.js";
import {
  ConversationSharePreviewClient,
  resolveConversationShareRouteLocale,
} from "./share/conversationSharePreviewClient.js";
import {
  isConversationSharePath,
  resolveConversationShareCodeFromPath,
} from "./share/conversationShareRoute.js";
import type {
  IPlatformService,
  PlatformFeatureId,
  RemoteTarget,
  ServerRemoteInfo,
  WebRemoteControlStatus,
} from "@zcode/shared";
import { DesktopCommandIds, PLATFORM_UNAVAILABLE_REASON } from "@zcode/shared";
import { WEB_DEFAULT_THEME, resolveWebInitialTheme } from "./webThemeSeed.js";

function resolveWebThemePreference(defaultTheme: Theme = WEB_DEFAULT_THEME): Theme {
  const saved = localStorage.getItem("zcode-theme");
  return resolveWebInitialTheme({ storedTheme: saved, defaultTheme });
}

// 初始化主题：默认 Zai dark，后续由 useTheme hook 接管
// system 模式下需要查询系统偏好；非 system 模式直接用存储值
{
  // 分享页没有本地主题配置时使用浅色，已有配置仍然沿用；其他 Web 页面继续默认深色。
  const saved = resolveWebThemePreference(
    isConversationSharePath(window.location.pathname) ? "zai-light" : undefined,
  );
  const resolved =
    saved === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : saved === "dark" || saved === "zai-dark"
        ? "dark"
        : "light";
  const appliedTheme =
    saved === "system"
      ? resolved === "dark"
        ? "zai-dark"
        : "zai-light"
      : saved === "dark"
        ? "zai-dark"
        : saved === "light"
          ? "zai-light"
          : saved;
  document.documentElement.classList.toggle("dark", resolved === "dark");
  document.documentElement.classList.toggle("theme-zai-light", appliedTheme === "zai-light");
  document.documentElement.classList.toggle("theme-zai-dark", appliedTheme === "zai-dark");
}

async function resolveFeedbackUrl(): Promise<string | undefined> {
  return (await resolveWebHelpConfig()).feedback_url;
}

const root = createRoot(document.getElementById("root")!);
const webAuthService = createWebAuthService();

// 初始化 Web 端流式 clientId，确保所有 hook 在首次渲染前就使用稳定 ID
{
  setStreamClientId(generateMobileDeviceFingerprint());
}

interface WebBootstrapResult {
  wsUrl: string;
  /** 服务端是否启用企业会话；免登录运维台为 false。 */
  authRequired?: boolean;
  initialWorkspaceAbsPath?: string;
  initialWorkspaceIdentity?: string;
  initialTaskId?: string;
  restoreSession?: boolean;
  allowOpenWorkspace?: boolean;
  /**
   * 服务端下发的 identity 地址（容器内视角）。有值时登录页锁定该地址、隐藏输入框：
   * Web 端的登录由 web 容器转发，用户浏览器根本不需要知道这个内网地址。
   */
  lockedServerUrl?: string;
}

function isWebOAuthCallback(params: URLSearchParams): boolean {
  return (
    ["/cn/share/callback", "/share/callback"].includes(window.location.pathname) &&
    params.has("state") &&
    (params.has("code") || params.has("error"))
  );
}

function renderWebAuthCallbackPage(): void {
  document.title = "睿核智伴智能应用 - 登录";
  const callbackState = parseOAuthState(
    new URLSearchParams(window.location.search).get("state") ?? "",
  );
  const safeRetryTarget = resolveSafeAppReturnTo(callbackState?.app_return_to);
  root.render(
    <WebCallbackPage
      authService={webAuthService}
      onSuccess={({ appReturnTo }) => {
        window.location.replace(appReturnTo ?? "/");
      }}
      onRetry={() => {
        window.location.replace(safeRetryTarget ?? "/");
      }}
    />,
  );
}

async function renderConversationSharePage(): Promise<void> {
  // 页面语言跟随路径前缀：/cn/share 中文，裸 /share 英文。
  const routeLocale = resolveConversationShareRouteLocale(window.location.pathname);
  // index.html 固定 lang="en"；不同步会让中文分享页对无障碍与浏览器翻译都报错语言。
  document.documentElement.lang = routeLocale;
  // 分享页必须设置 title：否则浏览器标签只显示 index.html 的通用标题。
  // 会话标题要等 preview 加载完，先给一个语言正确的兜底。
  document.title = routeLocale === "zh-CN" ? "睿核智伴会话分享" : "Reactor Work Conversation Share";
  const shareCode = resolveConversationShareCodeFromPath(window.location.pathname);
  if (!shareCode) {
    root.render(
      <ConversationShareLandingStatus
        state={{ kind: "error", error: "invalid_contract" }}
        locale={routeLocale}
      />,
    );
    return;
  }

  const endpointOrigin =
    import.meta.env.VITE_ZCODE_BASE_URL?.trim().replace(/\/+$/u, "") || window.location.origin;
  const mockMode =
    import.meta.env.DEV && import.meta.env.VITE_CONVERSATION_SHARE_PREVIEW_MOCK === "true";
  // Share 加载失败不能只有通用 network 文案：需要区分 mock、endpoint 配置或跨域 fetch。
  // 这里只记录运行时路由与 endpoint，不记录完整 pathname，避免把 share code 写入日志。
  console.info("[conversation-share-web]", "preview_runtime_initialized", {
    browserOrigin: window.location.origin,
    routeKind: "canonical",
    endpointOrigin,
    transport: mockMode ? "mock" : "fetch",
  });
  const client = mockMode
    ? new (
        await import("./share/mockConversationSharePreviewClient.js")
      ).MockConversationSharePreviewClient()
    : new ConversationSharePreviewClient({ baseUrl: `${endpointOrigin}/api/v1` });
  const getMockToken = () =>
    mockMode && window.sessionStorage.getItem("zcode:share:mock-auth") === "owner"
      ? "mock-owner-token"
      : null;
  const onLogout = () => {
    if (mockMode) {
      window.sessionStorage.removeItem("zcode:share:mock-auth");
      window.location.reload();
      return;
    }
    void webAuthService.logout();
  };
  root.render(
    <ConversationShareLandingLoader
      shareCode={shareCode}
      client={client}
      getAccessToken={() => getMockToken() ?? webAuthService.getZCodeJwtToken()}
      onLogin={(provider) => {
        if (mockMode) {
          window.sessionStorage.setItem("zcode:share:mock-auth", "owner");
          window.location.reload();
          return;
        }
        webAuthService.startLogin({
          provider,
          appReturnTo: window.location.href,
          redirectUri: WEB_ZAI_OAUTH_CONFIG.shareRedirectUri,
          devReturnTo: resolveWebAuthDevReturnTo(WEB_ZAI_OAUTH_CONFIG),
        });
      }}
      onLogout={onLogout}
      locale={routeLocale}
      theme={resolveWebThemePreference("zai-light")}
    />,
  );
}

function createWebPlatform(authRequired = true): IPlatformService {
  // 浏览器沙箱做不到、桌面端才有的能力：UI 据此把入口置灰并悬停说明，
  // 而不是让用户点了才收到失败提示。清单与文案定义在 @zcode/shared。
  const unavailableFeatures = new Set<PlatformFeatureId>([
    "openInEditor",
    "openInFileManager",
    "embeddedBrowser",
    "computerUse",
    "chromeImport",
    "mcpLocalDirectory",
    "exportLogs",
    "windowScreenshot",
    "localWallpaper",
  ]);
  return {
    canSelectFilePath: false,
    unavailableReason: (feature) =>
      unavailableFeatures.has(feature) ? PLATFORM_UNAVAILABLE_REASON : null,
    // Web 端无法打开系统目录选择框
    selectDirectory: () => Promise.resolve(null),
    // Web 端无法打开系统文件选择框
    selectFile: () => Promise.resolve(null),
    selectFiles: () => Promise.resolve([]),
    getPathForFile: () => null,
    createTempTextAttachment: () =>
      Promise.reject(new Error("Temporary text attachments require a desktop host")),
    onRemoteConnectionLog: () => () => {},
    onRemoteSessionClosed: () => () => {},
    // Web 端无多窗口管理
    activateOrSetWorkspace: () => Promise.resolve({ activated: false }),
    // TODO(web-remote-workspace): 普通 Web 模式先只保证 server 本地工作区可用。
    // 远程 WebSocket 只暴露部分 service，与 Root/RemoteServiceAccess 需要的完整
    // accessor 不匹配，直接打开 ?remote=<id> 会在项目向导或首屏卡住。
    connectRemote(options: RemoteTarget) {
      return Promise.resolve({
        success: false,
        error: `Remote connect is not supported in Web mode yet: ${options.kind}`,
      });
    },
    cancelPendingRemoteConnection: (_requestId?: string) => Promise.resolve(),
    // Web 端不作为 Web 远程控制的发起端（只能被桌面端 attach），保留空实现兼容统一接口。
    startWebRemoteControl: () =>
      Promise.reject(new Error("Web remote control can only be started from desktop")),
    stopWebRemoteControl: () => Promise.resolve(),
    getWebRemoteControlStatus: () => Promise.resolve({ status: "idle" }),
    disposeRemoteSession: () => Promise.resolve(),
    isDockerAvailable: () => Promise.resolve(false),
    listWSLDistros: () => Promise.resolve([]),
    listDockerContainers: () => Promise.resolve([]),
    listSSHConfigAliases: () => Promise.resolve([]),
    loadMcpFromUserDirectory: () => Promise.resolve({ servers: [] }),
    saveMcpToUserDirectory: () =>
      Promise.resolve({
        success: false,
        error: "MCP native directory management requires a desktop attachment",
      }),
    migrateLegacyCommonMcp: () =>
      Promise.resolve({
        servers: {},
        totalCount: 0,
        importedCount: 0,
        skippedCount: 0,
      }),
    openExternal: (url) => {
      window.open(url, "_blank", "noopener,noreferrer");
    },
    openFeedback: async () => {
      const feedbackUrl = await resolveFeedbackUrl();
      if (!feedbackUrl) {
        return;
      }
      window.open(feedbackUrl, "_blank", "noopener,noreferrer");
    },
    openCommunity: async () => {
      const locale = document.documentElement.lang === "en-US" ? "en-US" : "zh-CN";
      const communityUrl = await resolveWebCommunityUrl(locale);
      if (!communityUrl) {
        return;
      }
      window.open(communityUrl, "_blank", "noopener,noreferrer");
    },
    canOpenCommunity: async (locale) => {
      const communityUrl = await resolveWebCommunityUrl(locale);
      return typeof communityUrl === "string" && communityUrl.length > 0;
    },
    openInFileManager: () =>
      Promise.resolve({ success: false, error: "Not supported in web mode" }),
    openExternalFile: () => Promise.resolve({ success: false, error: "Not supported in web mode" }),
    registerOAuthState: (_payload) => {},
    onOAuthCallback: () => () => {},
    onPaymentCallback: () => () => {},
    onShareImport: () => () => {},
    notifyRendererReady: () => {},
    reportTelemetryEvent: async () => {},
    reportArmsCustomEvent: () => Promise.resolve(),
    showTaskNotification: (payload) => {
      if (document.hasFocus()) {
        return;
      }

      if (
        typeof window.Notification === "undefined" ||
        window.Notification.permission !== "granted"
      ) {
        return;
      }

      try {
        new window.Notification(payload.title, {
          body: payload.body,
          silent: true,
        });
        void playTaskNotificationSound();
      } catch {
        // 浏览器通知不可用时静默忽略，避免打断主流程
      }
    },
    // Web 端不需要跨窗口 tab 管理
    syncWindowTabs: () => {},
    // Web 端没有宿主层 Dock / 任务栏徽标，保持空实现以兼容统一平台接口
    syncWindowUnreadCount: () => {},
    syncActiveTaskSession: () => {},
    onFocusTab: () => () => {},
    onNewTab: () => () => {},
    onCloseActiveContextRequest: () => () => {},
    onOpenBrowserUrl: () => () => {},
    onNewTask: () => () => {},
    onOpenWorkspace: () => () => {},
    onWindowFullscreenChanged: () => () => {},
    onTaskNotificationClick: () => () => {},
    exportLogs: () => Promise.resolve({ success: false, error: "Not supported in web mode" }),
    captureWindowScreenshot: () => Promise.resolve(null),
    importChromeBrowserData: (_options) =>
      Promise.resolve({
        success: false,
        cookies: { imported: 0, skipped: 0, failed: 0 },
        localStorage: {
          originsImported: 0,
          entriesImported: 0,
          originsSkipped: 0,
          originsFailed: 0,
        },
        error: "chrome_import_not_supported" as const,
      }),
    clearEmbeddedBrowserData: () =>
      Promise.resolve({ success: false, error: "Not supported in web mode" }),
    // IPlatformService 新增更新提示能力后，Web fallback 没有同步补齐空实现，
    // 根级 typecheck 会直接失败，连与桌面端无关的改动都没法完成校验。
    // Web 端当前没有桌面更新器，先显式 no-op，保持接口完整且不改变现有行为。
    onUpdateReady: () => () => {},
    onUpdateCheckResult: () => () => {},
    onUpdateStateChanged: () => () => {},
    getUpdateState: () => Promise.resolve({ kind: "idle", enabled: true }),
    downloadUpdate: () => Promise.resolve(),
    cancelUpdateDownload: () => Promise.resolve(),
    getDesktopSessionActivity: () => Promise.resolve({ runningAgentSessionCount: 0 }),
    getDesktopZoomLevel: () => Promise.resolve({ zoomLevel: 0 }),
    onDesktopZoomLevelChanged: () => () => {},
    onPostUpdateReleaseNotes: () => () => {},
    acknowledgePostUpdateReleaseNotes: () => Promise.resolve(),
    skipUpdateVersion: () => Promise.resolve(),
    quitAndInstallUpdate: () => Promise.resolve(),
    getInstalledEditors: () => Promise.resolve([]),
    openInEditor: () => Promise.resolve({ success: false, error: "Not supported in web mode" }),
    executeDesktopCommand: (command) => {
      // Web 的「重启应用」= 刷新页面。登录会切换数据命名空间，而工作区（= 用户空间）
      // 是登录后由 /api/server-info 重新计算的，必须重载一次才能切到该用户的空间目录。
      if (command === DesktopCommandIds.RelaunchApp) window.location.reload();
      return Promise.resolve();
    },
    // Web 也有"重启"语义（刷新）：把它声明成能力位，登录成功后走与桌面端同一条重启路径
    supportsAppRelaunch: true,
    webSessionAuth: authRequired,
    setApplicationLocale: (_locale) => Promise.resolve(),
    setTitleBarTheme: () => Promise.resolve(),
    getDeviceId: () => {
      const nav = globalThis.navigator as Navigator & { platform?: string };
      const platform = nav?.platform ?? "";
      const screenWidth = globalThis.screen?.width;
      const screenHeight = globalThis.screen?.height;
      const colorDepth = globalThis.screen?.colorDepth;
      const parts = [
        platform,
        screenWidth !== undefined ? String(screenWidth) : "",
        screenHeight !== undefined ? String(screenHeight) : "",
        colorDepth !== undefined ? String(colorDepth) : "",
      ];
      return parts.filter(Boolean).join("|");
    },
  };
}

function resolveDefaultWsOrigin(): string {
  return `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`;
}

async function resolveWebBootstrap(): Promise<WebBootstrapResult> {
  const params = new URLSearchParams(window.location.search);
  const remoteId = params.get("remote");
  const wsUrl = remoteId
    ? `${resolveDefaultWsOrigin()}/ws/remote/${remoteId}`
    : `${resolveDefaultWsOrigin()}/ws`;

  if (remoteId) {
    return { wsUrl };
  }

  try {
    const response = await fetch("/api/server-info", {
      cache: "no-store",
    });
    if (!response.ok) {
      return { wsUrl };
    }
    const serverInfo = (await response.json()) as Partial<ServerRemoteInfo>;
    const workspace = Array.isArray(serverInfo.workspaces) ? serverInfo.workspaces[0] : undefined;
    const lockedServerUrl =
      typeof serverInfo.identityUrl === "string" ? serverInfo.identityUrl.trim() : "";
    return {
      wsUrl,
      authRequired: serverInfo.authRequired === true,
      ...(workspace?.path ? { initialWorkspaceAbsPath: workspace.path } : {}),
      ...(workspace?.workspaceIdentity
        ? { initialWorkspaceIdentity: workspace.workspaceIdentity }
        : {}),
      // 登录页锁定地址：Web 端登录经服务端转发到 identity，用户无需（也无法）填写
      ...(lockedServerUrl ? { lockedServerUrl } : {}),
    };
  } catch {
    return { wsUrl };
  }
}

/**
 * 访问令牌缺失/无效时的专用页面。
 *
 * 为什么需要：服务端设置了 ZCODE_SERVER_AUTH_TOKEN 后，未带令牌的请求（含 /ws 握手）
 * 一律 401。早前所有失败都落到「Web 启动失败」，用户看到的是假故障（2026-11-01
 * 部署演练实况：直接开 localhost:3030 即触发）。这里把鉴权失败单独引导到令牌入口：
 * 提交后跳 `/?token=xxx` 换 cookie（与 compose 注释承诺的访问方式一致）。
 */
function WebBootstrapTokenScreen({ hint }: { hint: string }) {
  const isZh = /^zh\b/i.test(navigator.language);
  const [value, setValue] = useState("");
  return (
    <div className="h-dvh min-h-dvh w-screen bg-background text-foreground">
      <div className="mx-auto flex h-full w-full max-w-lg items-center px-4">
        <section className="w-full rounded-xl border border-card-border bg-card p-5">
          <div className="flex items-center gap-3">
            <span className="size-2 rounded-full bg-primary" />
            <h1 className="text-ui-xs font-medium">
              {isZh ? "需要访问令牌" : "Access token required"}
            </h1>
          </div>
          <p className="mt-2 text-ui-xs/relaxed text-foreground-subtle">{hint}</p>
          <form
            className="mt-4 space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              const token = value.trim();
              if (!token) return;
              const url = new URL(window.location.href);
              url.searchParams.set("token", token);
              window.location.assign(url.toString());
            }}
          >
            <input
              autoFocus
              type="password"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs"
              placeholder={isZh ? "粘贴访问令牌" : "Paste access token"}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
            <button
              type="submit"
              className="rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs text-foreground hover:bg-surface-hover"
            >
              {isZh ? "进入" : "Continue"}
            </button>
          </form>
          <p className="mt-3 text-ui-xs text-foreground-subtle">
            {isZh
              ? "令牌 = 服务端 .env 中的 REACTOR_WEB_TOKEN；首次使用 ?token=<令牌> 访问后浏览器会记住。"
              : "The token is REACTOR_WEB_TOKEN in the server .env; visit ?token=<token> once and the browser remembers it."}
          </p>
        </section>
      </div>
    </div>
  );
}

/** server-info 探针：区分「未授权 401」与「服务不可达」，避免把鉴权失败报成启动失败。 */
async function probeServerAuth(): Promise<"ok" | "auth-required" | "unreachable"> {
  try {
    const response = await fetch("/api/server-info", { cache: "no-store" });
    if (response.status === 401) return "auth-required";
    if (!response.ok) return "unreachable";
    return "ok";
  } catch {
    return "unreachable";
  }
}

async function readPublicServerInfo(): Promise<Partial<ServerRemoteInfo> | null> {
  try {
    const response = await fetch("/api/server-info", { cache: "no-store" });
    if (!response.ok) return null;
    return (await response.json()) as Partial<ServerRemoteInfo>;
  } catch {
    return null;
  }
}

/** 网关会话探针：401 = 需要企业登录；404 = 旧部署（继续走共享令牌流程）。 */
async function probeWebSession(): Promise<"ok" | "login-required" | "unavailable"> {
  try {
    const response = await fetch("/api/auth/session", { cache: "no-store" });
    if (response.status === 401) return "login-required";
    if (response.ok) return "ok";
    return "unavailable";
  } catch {
    return "unavailable";
  }
}

async function renderWebLogin(): Promise<void> {
  const info = await readPublicServerInfo();
  const identityUrl = typeof info?.identityUrl === "string" ? info.identityUrl.trim() : "";
  document.title = "睿核智伴智能应用 - 登录";
  root.render(<WebLoginScreen identityUrl={identityUrl} />);
}

function WebBootstrapErrorScreen({ message }: { message: string }) {
  return (
    <div className="h-dvh min-h-dvh w-screen bg-background text-foreground">
      <div className="mx-auto flex h-full w-full max-w-lg items-center px-4">
        <section className="w-full rounded-xl border border-card-border bg-card p-5">
          <div className="flex items-center gap-3">
            <span className="size-2 rounded-full bg-destructive" />
            <h1 className="text-ui-xs font-medium">
              {/^zh\b/i.test(navigator.language) ? "Web 启动失败" : "Web bootstrap failed"}
            </h1>
          </div>
          <p className="mt-2 break-all text-ui-xs/relaxed text-foreground-subtle">{message}</p>
          <button
            type="button"
            className="mt-4 rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs text-foreground-subtle hover:bg-surface-hover"
            onClick={() => {
              window.location.reload();
            }}
          >
            {/^zh\b/i.test(navigator.language) ? "重试" : "Retry"}
          </button>
        </section>
      </div>
    </div>
  );
}

function renderWebBootstrapError(error: unknown): void {
  document.title = "睿核智伴智能应用";
  root.render(
    <WebBootstrapErrorScreen message={error instanceof Error ? error.message : String(error)} />,
  );
}

async function bootstrapWebApp() {
  const params = new URLSearchParams(window.location.search);
  if (isWebOAuthCallback(params)) {
    renderWebAuthCallbackPage();
    return;
  }

  if (isConversationSharePath(window.location.pathname)) {
    await renderConversationSharePage();
    return;
  }

  // 先区分「未授权」与「不可达」：401 引导到令牌输入，而不是报「启动失败」
  const authProbe = await probeServerAuth();
  if (authProbe === "auth-required") {
    renderWebBootstrapToken(params.has("token"));
    return;
  }
  if (authProbe === "unreachable") {
    renderWebBootstrapError(new Error("无法连接服务端（/api/server-info 不可达）"));
    return;
  }
  if ((await probeWebSession()) === "login-required") {
    await renderWebLogin();
    return;
  }

  let bootstrap: WebBootstrapResult;
  try {
    bootstrap = await resolveWebBootstrap();
  } catch (error) {
    renderWebBootstrapError(error);
    return;
  }

  try {
    const services = await connectViaWebSocket(bootstrap.wsUrl, {
      onClose: () => {},
    });
    // 免登录运维台：直接开放「模型设置」，不必连点版本号解锁开发者模式；桌面端不调用。
    if (bootstrap.authRequired === false) showModelProviderWithoutDevTap();
    const platform = createWebPlatform(bootstrap.authRequired === true);
    document.title = "睿核智伴智能应用";

    root.render(
      <AppErrorBoundary>
        <ZCodeIntlProvider
          settingService={services.settingService}
          broadcastService={services.broadcastService}
        >
          {/* Web 才有的「我的空间」（每用户 1GB 资产管理）；桌面端不传该 prop，保持原样 */}
          <Root
            services={services}
            platform={platform}
            {...(bootstrap.lockedServerUrl ? { lockedServerUrl: bootstrap.lockedServerUrl } : {})}
            mySpaceEnabled={bootstrap.authRequired === true}
            // [本地定制] 知识库主视图：Web 宿主已挂 /api/knowledge/owned 网关（
            // packages/server/src/knowledge/routes.ts），这里开启入口。
            knowledgeEnabled={true}
            initialWorkspaceAbsPath={bootstrap.initialWorkspaceAbsPath}
            initialWorkspaceIdentity={bootstrap.initialWorkspaceIdentity}
            initialTaskId={bootstrap.initialTaskId}
            restoreSession={bootstrap.restoreSession}
            allowOpenWorkspace={bootstrap.allowOpenWorkspace}
            preferDirectoryBrowser
            supportsEmbeddedBrowser={false}
            allowRemoteWorkspace={false}
          />
        </ZCodeIntlProvider>
      </AppErrorBoundary>,
    );
  } catch (error) {
    // WS 失败再探一次：令牌过期/被清时才落到这里 —— 引导重新输入令牌，
    // 只有真正的服务端不可达才显示「启动失败」。
    const retryProbe = await probeServerAuth();
    if (retryProbe === "auth-required") {
      renderWebBootstrapToken(params.has("token"));
      return;
    }
    if ((await probeWebSession()) === "login-required") {
      await renderWebLogin();
      return;
    }
    renderWebBootstrapError(error);
  }
}

/** 令牌页渲染入口：hint 区分「没带令牌」与「令牌无效/已过期」。 */
function renderWebBootstrapToken(hadToken: boolean): void {
  document.title = "睿核智伴智能应用";
  root.render(
    <WebBootstrapTokenScreen
      hint={
        hadToken
          ? "访问令牌无效或已过期（服务端可能更换了 REACTOR_WEB_TOKEN），请重新输入。"
          : "该服务端已开启访问令牌校验。输入 .env 中的 REACTOR_WEB_TOKEN 后即可进入。"
      }
    />,
  );
}

void bootstrapWebApp();

/**
 * 知识库视图：用 `<webview>` 承载服务器上的 WeKnora 前端，并注入登录态。
 *
 * ## 为什么不自己画知识库 UI
 *
 * 知识库的解析、分块、索引、检索、Wiki、图谱全在服务器（WeKnora），
 * 客户端自绘 UI 等于把 WeKnora 的前端重写一遍，且永远追不上它的版本。
 * 这里只做「把它的页面装进来 + 让它以为已登录」。
 *
 * ## 登录态注入时序（关键）
 *
 * WeKnora 前端的路由守卫在**首次导航**时读 `localStorage.weknora_token`。
 * 若等到 `dom-ready` 才注入，守卫已经跑过并跳到 `/login`。因此流程是：
 *
 *   1. webview 先加载一个空白页（不触发守卫）；
 *   2. `dom-ready` → 调 main 的 `prepareKnowledgeGuest` 拿结果；
 *   3. 成功后把 webview 的 src 指向 WeKnora 前端；
 *   4. 若仍落在 /login（token 无效），调 `reauthKnowledgeGuest` 重试一次。
 *
 * 凭据全程在 main，本组件只持有「成功与否 + 地址」。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { useReactorServer } from "../hooks/useReactorServer.js";
import { useOptionalPlatform } from "../hooks/usePlatform.js";
import { logger } from "../logger.js";

/**
 * `<webview>` 的宿主类型直接用全局 `HTMLWebViewElement`
 * （`electron-webview.d.ts` 里 `interface HTMLWebViewElement extends ElectronWebviewTag`）。
 * 本地另写一份同名接口会让 JSX 的 ref 宿主类型对不上，tsc 报 TS2322。
 */
type ElectronWebviewTag = HTMLWebViewElement;

export interface KnowledgeViewProps {
  /**
   * 覆盖登录用户 uid；通常不需要传 —— 默认从企业登录态
   * （`useReactorServer().status.user.uid`）取，这是产品的唯一身份来源。
   */
  readonly uid?: string | null;
  /** 平台服务注入；Web 端没有这些方法时回退为「不可用」。 */
  readonly platform?: {
    prepareKnowledgeGuest?(payload: {
      uid: string;
      webContentsId: number;
    }): Promise<{ ok: boolean; webUrl?: string; code?: string; message?: string }>;
    reauthKnowledgeGuest?(payload: {
      uid: string;
      webContentsId: number;
    }): Promise<{ ok: boolean; webUrl?: string; code?: string; message?: string }>;
    getKnowledgeConfigStatus?(): Promise<{ configured: boolean; hasAdminCredentials?: boolean; webUrl?: string }>;
  };
}

type ViewState =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "ready"; webUrl: string }
  | { kind: "error"; code: string; message: string }
  | { kind: "unconfigured" };

const BLANK_PAGE = "about:blank";

export function KnowledgeView({ uid: uidOverride, platform: platformProp }: KnowledgeViewProps) {
  const webviewRef = useRef<ElectronWebviewTag | null>(null);
  const [state, setState] = useState<ViewState>({ kind: "idle" });
  const [webContentsId, setWebContentsId] = useState<number | null>(null);
  /** 注入后只 reload 一次，避免与「页面回登录页→重注入」形成 reload 循环。 */
  const reloadedAfterInjectRef = useRef(false);
  /**
   * webview 的目标地址。
   *
   * [踩过的坑] 早期先加载 `about:blank` 再注入，但空白页 origin 是 opaque，
   * 访问 localStorage 直接抛 SecurityError —— 注入必然失败。
   * 现在直接加载目标站点（拿到正确 origin），dom-ready 后注入再 reload。
   */
  const [webUrl, setWebUrl] = useState("");

  // 身份来源：产品唯一的登录态（企业服务端）。调用方显式传 uid 时以它为准，
  // 便于测试与将来的多身份场景。
  const enterpriseSession = useReactorServer();
  const enterpriseUser = enterpriseSession.status?.loggedIn
    ? enterpriseSession.status.user
    : null;
  const uid = uidOverride ?? enterpriseUser?.uid ?? null;
  // 平台服务：优先用注入的，其次从 context 取（与其它 UI 一致）。
  const platformFromContext = useOptionalPlatform();
  const platform = platformProp ?? platformFromContext;

  // 首次挂载与手动重试都走这里：确认配置，未配置直接展示「去配置」，不建 guest。
  // 用户可能在设置页刚填完地址回来，所以提供手动重试而不是只在挂载时跑一次。
  const probeConfig = useCallback(() => {
    const probe = platform?.getKnowledgeConfigStatus;
    if (!probe) {
      setState({ kind: "unconfigured" });
      return () => {};
    }
    let cancelled = false;
    void probe()
      .then((status) => {
        if (cancelled) return;
        if (!status.configured) {
          setState({ kind: "unconfigured" });
          return;
        }
        // 地址已配、但缺管理员凭据：直接给可执行的指引，而不是等到建号才失败。
        if (status.hasAdminCredentials === false) {
          setState({
            kind: "error",
            code: "ADMIN_CREDENTIALS_MISSING",
            message:
              "知识库服务地址已配置，但缺少管理员凭据。请以环境变量 REACTOR_KNOWLEDGE_ADMIN_EMAIL / REACTOR_KNOWLEDGE_ADMIN_PASSWORD 启动应用后重试。",
          });
          return;
        }
        // 已配置：记下前端地址（webview 直接加载它，拿到正确 origin 才能写 localStorage），
        // 并清掉「未配置」态，交给下面的凭据流程继续。
        if (status.webUrl) setWebUrl(status.webUrl);
        setState((current) => (current.kind === "unconfigured" ? { kind: "idle" } : current));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        logger.warn("[knowledge-view] 读取配置状态失败", error);
      });
    return () => {
      cancelled = true;
    };
  }, [platform]);

  useEffect(() => probeConfig(), [probeConfig]);

  // webview 就绪后记录 webContentsId：main 需要它来定位要注入的页面。
  const handleRef = useCallback((node: ElectronWebviewTag | null) => {
    webviewRef.current = node;
    if (!node) return;
    const onReady = () => {
      try {
        setWebContentsId(node.getWebContentsId());
      } catch (error) {
        logger.warn("[knowledge-view] 取 webContentsId 失败", error);
      }
    };
    node.addEventListener("dom-ready", onReady);
  }, []);

  // 拿到 uid + webContentsId 后向 main 要登录态，成功再导航到真实地址。
  useEffect(() => {
    if (!uid || webContentsId === null) return;
    const prepare = platform?.prepareKnowledgeGuest;
    if (!prepare) {
      setState({
        kind: "error",
        code: "PLATFORM_UNAVAILABLE",
        message: "当前环境不支持知识库（需要桌面端）",
      });
      return;
    }
    let cancelled = false;
    setState({ kind: "preparing" });
    void prepare({ uid, webContentsId })
      .then((result) => {
        if (cancelled) return;
        if (result.ok && result.webUrl) {
          setState({ kind: "ready", webUrl: result.webUrl });
          // 注入完成必须 reload 一次：WeKnora 的路由守卫在首次导航时就把
          // 未登录状态判过了（此时 token 还没写进去），会停在 /login。
          // reload 让它带着已有 token 重新执行一遍。
          if (!reloadedAfterInjectRef.current) {
            reloadedAfterInjectRef.current = true;
            logger.info("[knowledge-view] 注入完成，reload 以重新执行路由守卫");
            webviewRef.current?.reload();
          }
          return;
        }
        setState({
          kind: "error",
          code: result.code ?? "UNKNOWN",
          message: result.message ?? "知识库登录失败",
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("[knowledge-view] 准备登录态失败", message);
        setState({ kind: "error", code: "PREPARE_FAILED", message });
      });
    return () => {
      cancelled = true;
    };
  }, [uid, webContentsId, platform]);

  const handleRelogin = useCallback(() => {
    if (!uid) return;
    // guest 还没就绪（webview 尚未 dom-ready）时不能放弃：回到 idle，
    // 让下面的 effect 在拿到 webContentsId 后自动重走一遍。
    if (webContentsId === null) {
      setState({ kind: "idle" });
      return;
    }
    const reauth = platform?.reauthKnowledgeGuest;
    if (!reauth) return;
    // 重新登录是一次新的注入周期，允许再 reload 一次。
    reloadedAfterInjectRef.current = false;
    setState({ kind: "preparing" });
    void reauth({ uid, webContentsId })
      .then((result) => {
        if (result.ok && result.webUrl) {
          setWebUrl(result.webUrl);
          setState({ kind: "ready", webUrl: result.webUrl });
          // 重新注入后刷新，让路由守卫在 token 已存在时重新执行。
          webviewRef.current?.reload();
          return;
        }
        setState({
          kind: "error",
          code: result.code ?? "UNKNOWN",
          message: result.message ?? "重新登录失败",
        });
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        setState({ kind: "error", code: "REAUTH_FAILED", message });
      });
  }, [uid, webContentsId, platform]);

  if (!uid) {
    return <KnowledgePlaceholder title="请先登录" detail="登录后即可使用知识库。" />;
  }
  if (state.kind === "unconfigured") {
    return (
      <KnowledgePlaceholder
        title="知识库未配置"
        detail="请到 设置 → 知识库 填写服务地址与管理员凭据，保存后点下方重新检查。"
        action={{ label: "重新检查", onClick: () => void probeConfig() }}
      />
    );
  }

  // 关键：**除「未配置」外，webview 始终保持挂载**。
  //
  // [踩过的坑] 早期把 error 也做成整组件替换，导致 webview 被卸载、webContentsId
  // 失效；用户点「重新登录」时 main 找不到 guest，直接返回 GUEST_GONE，
  // 于是「重新登录」永远不可能成功。改成覆盖层后 guest 一直在，重试才有效。
  return (
    <div className="relative flex h-full min-h-0 w-full flex-col">
      {state.kind === "error" ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-background p-6">
          <div className="max-w-lg rounded-xl border border-card-border bg-card p-5 text-center">
            <p className="text-ui-sm font-medium text-foreground">知识库不可用</p>
            <p className="mt-2 break-words text-ui-xs/relaxed text-foreground-subtle">
              {state.message}
            </p>
            <p className="mt-1 text-ui-xs text-foreground-subtlest">错误码：{state.code}</p>
            <button
              type="button"
              className="mt-4 rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs text-foreground-subtle hover:bg-surface-hover"
              onClick={handleRelogin}
            >
              重新登录
            </button>
          </div>
        </div>
      ) : null}
      {state.kind === "idle" || state.kind === "preparing" ? (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/80">
          <span className="text-ui-xs text-foreground-subtle">正在连接知识库…</span>
        </div>
      ) : null}
      <webview
        ref={handleRef}
        // 有前端地址就直接加载它：注入需要目标站点的 origin，about:blank 写不了 localStorage。
        src={webUrl || BLANK_PAGE}
        partition="persist:zcode-knowledge"
        className="h-full min-h-0 w-full"
        data-testid="knowledge-webview"
      />
    </div>
  );
}

function KnowledgePlaceholder(props: {
  title: string;
  detail: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex h-full w-full items-center justify-center p-6">
      <div className="max-w-md rounded-xl border border-card-border bg-card p-5 text-center">
        <p className="text-ui-sm font-medium text-foreground">{props.title}</p>
        <p className="mt-2 text-ui-xs/relaxed text-foreground-subtle">{props.detail}</p>
        {props.action ? (
          <button
            type="button"
            className="mt-4 rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs text-foreground-subtle hover:bg-surface-hover"
            onClick={props.action.onClick}
          >
            {props.action.label}
          </button>
        ) : null}
      </div>
    </div>
  );
}

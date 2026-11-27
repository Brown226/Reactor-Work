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
    getKnowledgeConfigStatus?(): Promise<{ configured: boolean; webUrl?: string }>;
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
        // 已配置：清掉「未配置」态，交给下面的凭据流程继续。
        setState((current) => (current.kind === "unconfigured" ? { kind: "idle" } : current));
        if (!status.configured) setState({ kind: "unconfigured" });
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
    if (!uid || webContentsId === null) return;
    const reauth = platform?.reauthKnowledgeGuest;
    if (!reauth) return;
    setState({ kind: "preparing" });
    void reauth({ uid, webContentsId })
      .then((result) => {
        if (result.ok && result.webUrl) {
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
  if (state.kind === "error") {
    return (
      <KnowledgePlaceholder
        title="知识库不可用"
        detail={`${state.message}（${state.code}）`}
        action={{ label: "重新登录", onClick: handleRelogin }}
      />
    );
  }

  return (
    <div className="relative flex h-full min-h-0 w-full flex-col">
      {state.kind !== "ready" ? (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/80">
          <span className="text-ui-xs text-foreground-subtle">正在连接知识库…</span>
        </div>
      ) : null}
      <webview
        ref={handleRef}
        src={state.kind === "ready" ? state.webUrl : BLANK_PAGE}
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

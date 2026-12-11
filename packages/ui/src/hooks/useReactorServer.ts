/**
 * useReactorServer —— 企业服务端（Reactor Server）登录态。
 *
 * 只做「读状态 + 转发动作」两件事：令牌、企业 provider 与网关鉴权材料都由
 * `IReactorServerService` 独占持有，UI 不缓存任何凭据，也不直接读写 provider 配置。
 * 因此这里的状态一律以服务端返回的 `ReactorServerStatus` 为准，动作完成后重新拉取。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ReactorServerLoginInput,
  ReactorServerStatus,
  ReactorServerUsageOverview,
} from "@zcode/services";
import type { ReactorServerApiMode } from "@zcode/shared";
import { useServices } from "./useServices.js";
import { useOptionalPlatform } from "./usePlatform.js";
import { useRestartForDataScopeSwitch } from "./useRestartForDataScopeSwitch.js";

export type ReactorServerAction =
  | "login"
  | "logout"
  | "changePassword"
  | "updateProfile"
  | "refreshProfile"
  | "syncModels"
  | "refreshUsage";

export interface UseReactorServerResult {
  status: ReactorServerStatus | null;
  /**
   * 用量/策略简报（P4.1 做-4）。`null` = 尚未取到（加载中或未登录）：
   * 月度累计只有服务端权威值，不拿本地队列冒充（见 P4 文档 §7-4）。
   */
  overview: ReactorServerUsageOverview | null;
  /** 首次状态拉取中（用于整段骨架，不要和动作中的 busy 混用）。 */
  loading: boolean;
  /** 正在执行的动作；null 表示空闲。 */
  busy: ReactorServerAction | null;
  error: string | null;
  refresh: () => Promise<void>;
  login: (input: ReactorServerLoginInput) => Promise<boolean>;
  /**
   * 账号密码登录（Server-V2 走 /auth/login 兼容入口）。
   * 旧服务端没有该能力时回落 `login()`，调用方无需按协议分支。
   */
  loginWithPassword: (input: ReactorServerLoginInput) => Promise<boolean>;
  /**
   * 取消进行中的浏览器授权登录。授权可能长时间无进展（地址填错、用户没开页面），
   * 界面必须能主动放弃，否则输入框会一直禁用。无进行中的登录时是 no-op。
   */
  cancelLogin: () => void;
  logout: () => Promise<boolean>;
  /** 自助修改密码（设置页与强制改密弹窗共用）；成功后 mustChangePassword 被清掉。 */
  changePassword: (oldPassword: string, newPassword: string) => Promise<boolean>;
  /**
   * 修改当前账号昵称/邮箱（Server-V2 独有）；成功返回 true 并刷新 status.user。
   * 旧服务端没有该能力时返回 false。
   */
  updateProfile: (input: { name?: string; email?: string }) => Promise<boolean>;
  /**
   * 从服务端补拉登录用户资料（昵称/邮箱/分组）。
   * 本地缓存来自旧版本时没有 email 字段，账户页挂载后补一次。
   */
  refreshProfile: () => Promise<boolean>;
  /**
   * 打开服务端网页改密页。仅 Server-V2 适配器提供（改密要求浏览器会话 + CSRF，
   * 无 Bearer 等价接口）；旧 JWT 服务端为 `null`，UI 据此选择表单或网页跳转。
   */
  openChangePasswordPage: (() => Promise<boolean>) | null;
  syncModels: () => Promise<boolean>;
  refreshUsage: () => Promise<boolean>;
  /**
   * 切换服务端协议（旧 JWT / Server-V2）。
   *
   * **不立即生效**：两套实现的服务对象不同，Host 只在启动时按 marker 创建一套，
   * 中途互换会让已登录会话半新半旧。写入后需要重启应用才切换 —— 登录流程本身就会
   * 因数据命名空间切换而重启，正好搭同一次。
   *
   * `null` = 该宿主没有企业服务端（Web），此时不渲染切换控件。
   */
  setApiMode: ((mode: ReactorServerApiMode) => Promise<void>) | null;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type ReactorServerSessionListener = (source: object) => void;
/**
 * 登录态变更通知：Root、侧栏、设置页各自持有独立的 `useReactorServer` 实例，
 * 其中一处的登录/登出必须让其它实例重新拉取，否则 Root 的强制登录门禁拿不到
 * 「已登出」，界面会留在工作区而不是回登录页。
 */
const reactorServerSessionListeners = new Set<ReactorServerSessionListener>();

export function useReactorServer(): UseReactorServerResult {
  // 该 hook 只在「接入企业服务端的 host」上挂载（设置页账号分区 / 登录页），
  // 这些 host 必定提供 reactorServerService。Web 前端不挂载本 hook。
  const { reactorServerService } = useServices();
  // accessor 里这是可选服务：Web host 不提供企业身份服务，此时 hook 仍要能安全渲染
  // （设置页「账号」分区在 Web 上同样可达），否则会在 `getStatus()` 处抛 undefined 解引用。
  const reactorServer = reactorServerService;
  const platform = useOptionalPlatform();
  // 登录是否要重启由 host 的 `dataScopeSwitchRequired` 决定（见 runAction）：
  // 只有本进程已按另一个企业 uid 解析过数据命名空间时才重启换进程。
  // 登出永远不重启——原地回登录页，本进程继续持有旧 scope，登录页挡住数据。
  const restartForDataScopeSwitch = useRestartForDataScopeSwitch();
  // 每个 hook 实例的稳定身份：广播时用它跳过发起方自己的重复 refresh。
  const [instance] = useState<object>(() => ({}));
  const [status, setStatus] = useState<ReactorServerStatus | null>(null);
  const [overview, setOverview] = useState<ReactorServerUsageOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<ReactorServerAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 设置页可能在登录请求返回前被关闭/重挂：用请求号丢弃过期结果，避免旧状态覆盖新的登录态。
  const requestIdRef = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    if (!reactorServer) {
      // 没有企业服务端的宿主：直接把状态置为「未接入」，不发起任何请求。
      setStatus(null);
      setOverview(null);
      setError(null);
      setLoading(false);
      return;
    }
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    try {
      const next = await reactorServer.getStatus();
      if (requestIdRef.current !== requestId) return;
      setStatus(next);
      setError(null);
      // 状态先落地并立刻结束首屏 loading；用量简报要等服务端月度聚合，慢的时候
      // 会把「账户/钱包」整页拖住几十秒，必须改成后台补拉（只有产品文档入口依赖它）。
      setLoading(false);
      void reactorServer
        .getUsageOverview()
        .then((nextOverview) => {
          if (requestIdRef.current === requestId) setOverview(nextOverview);
        })
        .catch(() => undefined);
    } catch (cause) {
      if (requestIdRef.current !== requestId) return;
      setError(getErrorMessage(cause));
    } finally {
      if (requestIdRef.current === requestId) setLoading(false);
    }
  }, [reactorServer]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const listener: ReactorServerSessionListener = (source) => {
      // 发起方自己已经刷过状态；重复 refresh 会让 runAction 的请求号失效，busy 卡住。
      if (source !== instance) void refresh();
    };
    reactorServerSessionListeners.add(listener);
    return () => {
      reactorServerSessionListeners.delete(listener);
    };
  }, [instance, refresh]);

  const runAction = useCallback(
    async (action: ReactorServerAction, operation: () => Promise<unknown>): Promise<boolean> => {
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      setBusy(action);
      setError(null);
      try {
        // login 的 operation 返回 host 侧状态（含 dataScopeSwitchRequired）；其余动作无返回值。
        const operationResult = await operation();
        const loginResult =
          action === "login" ? (operationResult as ReactorServerStatus | undefined) : undefined;
        // Web 没有 Electron RelaunchApp：登出必须同时吊销网关会话并回到登录页，
        // 否则浏览器会话还在，worker 却已登出，下一次登录会复用旧 uid 的 worker。
        if (action === "logout" && platform?.webSessionAuth === true) {
          await fetch("/api/auth/logout", {
            method: "POST",
            credentials: "same-origin",
            signal: AbortSignal.timeout(5_000),
          }).catch(() => undefined);
          window.location.reload();
          return true;
        }
        // 身份切换即数据切换：**只有 host 判定必须换进程**时才重启。
        //
        // 判定在 host 侧（`requiresDataScopeSwitch`）：仅当本进程已按另一个企业 uid
        // 解析过数据命名空间时才为 true。单人单机、或本进程仍是 local 态时一律不重启——
        // 任务/会话索引固定在 ~/.reactor/v2，与登录身份无关，没有重启的理由。
        // 登出同样不重启：原地把界面交回登录页。
        //
        // 重启必须排在状态刷新**之前**：刷新走 host 的登录态查询，过期会话的令牌刷新
        // 可能挂起数十秒（实测 51s / 54s），等它走完才重启，用户感知就是"点了登录卡几分钟"。
        if (action === "login" && loginResult?.dataScopeSwitchRequired === true) {
          await restartForDataScopeSwitch();
        }
        if (requestIdRef.current !== requestId) return true;
        if (reactorServer) {
          setStatus(await reactorServer.getStatus());
          // 简报不阻塞动作返回：改昵称/同步模型等只需要刷新后的登录态。
          void reactorServer
            .getUsageOverview()
            .then((nextOverview) => {
              if (requestIdRef.current === requestId) setOverview(nextOverview);
            })
            .catch(() => undefined);
        }
        if (action === "login" || action === "logout") {
          // 其它实例（Root 的强制登录门禁、侧栏）据此重新拉取登录态。
          for (const listener of reactorServerSessionListeners) listener(instance);
        }
        return true;
      } catch (cause) {
        if (requestIdRef.current === requestId) setError(getErrorMessage(cause));
        return false;
      } finally {
        if (requestIdRef.current === requestId) setBusy(null);
      }
    },
    [instance, platform, reactorServer, restartForDataScopeSwitch],
  );

  // 下列动作在没有企业服务端的宿主上（Web）不可用：提前返回 false，
  // 由调用方按「操作未生效」处理，而不是让 `undefined.login()` 抛 TypeError。
  const login = useCallback(
    (input: ReactorServerLoginInput) =>
      reactorServer ? runAction("login", () => reactorServer.login(input)) : Promise.resolve(false),
    [reactorServer, runAction],
  );
  const loginWithPassword = useCallback(
    (input: ReactorServerLoginInput) =>
      reactorServer
        ? runAction("login", () =>
            reactorServer.loginWithPassword
              ? reactorServer.loginWithPassword(input)
              : reactorServer.login(input),
          )
        : Promise.resolve(false),
    [reactorServer, runAction],
  );
  const logout = useCallback(
    () =>
      reactorServer ? runAction("logout", () => reactorServer.logout()) : Promise.resolve(false),
    [reactorServer, runAction],
  );
  /**
   * 取消进行中的浏览器授权登录。
   *
   * 授权流程可能长时间没有进展（地址填错、用户没打开浏览器页面、临时走开），
   * 必须能主动放弃，否则输入框会一直禁用、按钮一直转圈。取消后 runAction 的
   * catch/finally 会照常把 busy 清掉并显示「登录已取消」。
   *
   * `cancelLogin` 只在 Server-V2 适配器上提供（旧 JWT 服务端是同步请求，没有可取消
   * 的长流程）；与 openChangePasswordPage 同样用能力探测，旧服务端上是 no-op。
   */
  const cancelLogin = useCallback(() => {
    const candidate = reactorServer as { cancelLogin?: () => void } | null;
    candidate?.cancelLogin?.();
  }, [reactorServer]);
  const syncModels = useCallback(
    () =>
      reactorServer
        ? runAction("syncModels", () => reactorServer.syncModels())
        : Promise.resolve(false),
    [reactorServer, runAction],
  );
  // 改密码不是身份切换：不触发数据命名空间重启（runAction 只对 login/logout 重启），
  // 否则用户改完密码会被强行重启一次，且改密弹窗的状态全丢。
  const changePassword = useCallback(
    (oldPassword: string, newPassword: string) =>
      reactorServer
        ? runAction("changePassword", () => reactorServer.changePassword(oldPassword, newPassword))
        : Promise.resolve(false),
    [reactorServer, runAction],
  );
  const updateProfile = useCallback(
    (input: { name?: string; email?: string }) =>
      reactorServer?.updateProfile
        ? runAction("updateProfile", () => reactorServer.updateProfile!(input))
        : Promise.resolve(false),
    [reactorServer, runAction],
  );
  const refreshProfile = useCallback(
    () =>
      reactorServer?.refreshProfile
        ? runAction("refreshProfile", () => reactorServer.refreshProfile!())
        : Promise.resolve(false),
    [reactorServer, runAction],
  );
  // 手动刷新简报：补传一次积压 + 重新拉服务端月度累计（策略不在此列，走 refreshPolicy 的既有触发点）。
  const refreshUsage = useCallback(
    () =>
      reactorServer
        ? runAction("refreshUsage", () => reactorServer.flushUsageReports())
        : Promise.resolve(false),
    [reactorServer, runAction],
  );
  // V2 适配器独有：改密走服务端网页（浏览器会话 + CSRF）。旧服务端没有该方法，
  // 用 `in` 探测而不是类型断言，避免两种服务端的接口漂移在编译期耦合。
  const openChangePasswordPage = useCallback(
    () =>
      reactorServer && "openChangePasswordPage" in reactorServer
        ? runAction("changePassword", () =>
            (
              reactorServer as {
                openChangePasswordPage: () => Promise<void>;
              }
            )
              .openChangePasswordPage()
              .then(() => true),
          )
        : Promise.resolve(false),
    [reactorServer, runAction],
  );

  // 切换协议：只写 marker，不重建 service（那需要重启）。不走 runAction：
  // 它会把 busy 挂到登录按钮上，而切换协议是即时生效的轻动作，不该让登录按钮转圈。
  const setApiMode = useCallback(
    (mode: ReactorServerApiMode) =>
      reactorServer ? reactorServer.setApiMode(mode) : Promise.resolve(),
    [reactorServer],
  );

  return {
    status,
    overview,
    loading,
    busy,
    error,
    refresh,
    login,
    loginWithPassword,
    cancelLogin,
    logout,
    changePassword,
    updateProfile,
    refreshProfile,
    openChangePasswordPage,
    syncModels,
    refreshUsage,
    // 没有企业服务端的宿主（Web）不渲染切换控件。
    setApiMode: reactorServer ? setApiMode : null,
  };
}

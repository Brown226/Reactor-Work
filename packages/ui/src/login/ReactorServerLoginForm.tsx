/**
 * 企业服务端登录表单：账号 → 密码 → 服务端地址。
 *
 * 登录页与设置页「账号」分区**共用这一份实现**：字段顺序、地址预填、
 * 提交与错误展示只写一遍，避免两处登录行为慢慢分叉。
 * 令牌与企业 provider 的写入都由 `IReactorServerService` 独占，这里只负责收集输入。
 *
 * ## 登录形态
 *
 * - **登录页**：只给账号 + 密码 + 地址，凭据走 V2 服务端的 `/auth/login` 兼容面。
 *   浏览器授权只剩一个兜底入口，仅在服务端关闭兼容面（404「接口未启用」）后出现——
 *   否则那种部署会把所有人锁在门外。
 * - **设置页**：按上次的登录方式回填，保留浏览器授权 ↔ 账号密码的切换。
 *
 * ## 协议切换（1.6 之前的历史能力）
 *
 * 客户端曾同时带旧 JWT 链路与 V2 两套实现，由用户在登录页选择协议并写 marker、
 * 借重启生效。1.6 起 `serverV2Only` 恒真，这套切换只剩重启兜底逻辑，不再展示入口。
 */
import { EyeIcon, EyeOffIcon, Loader2, LogIn, TriangleAlertIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { DesktopCommandIds, isCredentialDecryptError, stageAtLeast } from "@zcode/shared";
import type { ReactorServerApiMode } from "@zcode/shared";
import {
  TID_REACTOR_SERVER_LOGIN,
  TID_REACTOR_SERVER_PASSWORD_INPUT,
  TID_REACTOR_SERVER_STATUS,
  TID_REACTOR_SERVER_URL_INPUT,
  TID_REACTOR_SERVER_USERNAME_INPUT,
} from "@zcode/shared/test-ids";
import { Alert, AlertDescription } from "@/components/ui/alert.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useReactorServer } from "@/hooks/useReactorServer.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { runUserActionAsync } from "@/lib/userActionTelemetry.js";
import { RootStartupLoading } from "@/root/RootStartupLoading.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

/** `settings` = 设置页卡片行布局；`login` = 登录页竖排表单。 */
export type ReactorServerLoginFormVariant = "settings" | "login";

export function ReactorServerLoginForm({
  variant,
  onLoggedIn,
  submitLabelId = "settings.reactorServer.login",
  lockedServerUrl,
}: {
  variant: ReactorServerLoginFormVariant;
  /** 登录成功后的收尾动作（设置页用来刷新状态，登录页用来进入工作区）。 */
  onLoggedIn?: () => void | Promise<void>;
  submitLabelId?: string;
  /**
   * 锁定的服务端地址。由宿主在「它自己知道该连哪个 identity」时传入（Web 端：
   * web 容器经 /api/server-info 下发），此时隐藏地址输入框，用户只需填账号密码。
   * 桌面端不传 → 完全保持原有行为（用户可编辑地址）。
   */
  lockedServerUrl?: string;
}) {
  const { intl } = useZCodeIntl();
  const { status, busy, error, login, loginWithPassword, cancelLogin, setApiMode } =
    useReactorServer();
  const platform = usePlatform();
  const [serverUrl, setServerUrl] = useState(lockedServerUrl?.trim() ?? "");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  /**
   * 新版服务端下用户主动选的登录方式：false = 浏览器授权，true = 账号密码。
   *
   * 登录页初值 `true`（账号密码是唯一默认形态）；设置页初值 `false`，等 `status`
   * 回来再按记录纠正。设置页若也初始化成密码，浏览器授权用户会先看到密码表单再跳变。
   */
  const [passwordLogin, setPasswordLogin] = useState(() => variant === "login");

  const configuredServerUrl = status?.serverUrl ?? null;
  useEffect(() => {
    if (!configuredServerUrl) return;
    // 已配置过地址时回填成草稿，省掉每次重新登录手抄内网地址；
    // 用户自己输入的内容优先（例如正在改指向另一台服务端）。
    // 锁定地址优先级最高：它来自部署配置，不能被历史配置或用户输入覆盖。
    setServerUrl((current) =>
      lockedServerUrl?.trim()
        ? lockedServerUrl.trim()
        : current.trim()
          ? current
          : configuredServerUrl,
    );
  }, [configuredServerUrl, lockedServerUrl]);

  const isBusy = busy !== null;
  /**
   * V2 走浏览器授权，旧服务端走内嵌表单。状态未取到时**不能**默认按旧表单渲染：
   * 之前用 `status?.loginMode === "oauth"` 判断，`status` 为 null（首次加载、
   * 凭据解密失败、模型配置报错）就会掉回账号密码表单，出现"填了也没用"的假输入框。
   * 因此这里三态：undefined = 未确定，true = OAuth，false = 旧密码表单。
   */
  const oauthLogin = status ? status.loginMode === "oauth" : undefined;
  /**
   * 用户选择的协议。初始值取 status 里的期望值（marker），拿不到时回落当前生效值。
   *
   * 为什么不直接用 `status.apiMode`：那是本进程实际跑的协议，用户切换后、重启前不会变。
   * 界面必须显示用户刚选的那一项（并提示"重启后生效"），否则点了切换却毫无反应。
   */
  const [selectedApiMode, setSelectedApiMode] = useState<ReactorServerApiMode | null>(null);
  // 登录页固定账号密码；设置页按上次的登录方式回填，避免用户以为浏览器授权没了。
  useEffect(() => {
    if (variant !== "settings") return;
    const mode = status?.loginMode;
    if (mode === undefined) return; // 旧服务端没有该字段，保持表单默认形态
    setPasswordLogin(mode === "password");
  }, [status?.loginMode, variant]);
  // 1.6 起全面使用 Server-V2，不再提供旧版登录入口。
  const serverV2Only = stageAtLeast("1.6");
  useEffect(() => {
    if (serverV2Only) {
      setSelectedApiMode("v2");
      return;
    }
    if (!status || selectedApiMode !== null) return;
    setSelectedApiMode(status.apiModePending);
  }, [serverV2Only, status, selectedApiMode]);
  /** 切换尚未生效：选中的协议与本进程实际运行的不一致，登录后会借重启完成切换。 */
  const apiModeSwitchPending =
    !serverV2Only &&
    status !== null &&
    selectedApiMode !== null &&
    selectedApiMode !== status.apiMode;
  /**
   * 表单形态跟着**选中项**走，而不是跟着当前进程走：用户选「新版」就该立刻看到浏览器授权表单，
   * 否则要等重启后才变，切换动作看起来完全没生效。
   *
   * 尚未拿到 status 时仍按 `oauthLogin === undefined` 处理（渲染加载态），保持原行为。
   */
  const effectiveOauthBase = serverV2Only
    ? true
    : selectedApiMode !== null
      ? selectedApiMode === "v2"
      : oauthLogin;
  const effectiveOauth =
    effectiveOauthBase === undefined ? undefined : effectiveOauthBase && !passwordLogin;
  // 登录成功到应用重启完成之间的过渡：避免「点完没反应，界面突然整块换掉」的断裂感。
  const [entering, setEntering] = useState(false);
  const canSubmit =
    !isBusy &&
    !entering &&
    serverUrl.trim().length > 0 &&
    username.trim().length > 0 &&
    password.length > 0;
  const canSubmitOAuth = !isBusy && !entering && serverUrl.trim().length > 0;

  /** 切换协议：只写 marker，不立刻重建 service（那要重启，见文件头注释）。 */
  const handleSelectApiMode = useCallback(
    (mode: ReactorServerApiMode) => {
      if (isBusy || entering || mode === selectedApiMode) return;
      setSelectedApiMode(mode);
      // 失败只记日志：写 marker 失败时登录仍可能成功，不该拦住用户；
      // 代价是重启后协议没切，用户会看到同样的选择界面，可以再点一次。
      void setApiMode?.(mode).catch(() => undefined);
    },
    [entering, isBusy, selectedApiMode, setApiMode],
  );

  const handleLogin = useCallback(async () => {
    // 状态未确定时不允许提交：此时无法判断该走浏览器授权还是密码登录。
    if (effectiveOauth === undefined) return;
    // ⚠ 协议切换未生效时必须先重启，不能用当前进程的 service 硬发请求。
    //
    // 真实故障：用户切到「旧版登录」（marker 已写 legacy），但进程仍装配着 v2 service，
    // 界面按选中项渲染成旧版表单，于是用户填了旧版地址 + 账号密码点登录 —— 请求实际走的是
    // v2 的 OAuth 探测，对 8791 发 `/.well-known/oauth-authorization-server` 拿到 401，
    // 界面弹出「不是 Reactor 服务端（缺少 OAuth 元数据）」。
    // 这条报错指向「地址填错」，而真因是协议没生效，用户会反复试地址却永远登不上。
    //
    // 这里直接借「登录后本来就要重启」的那次重启完成切换：marker 已在 handleSelectApiMode
    // 落盘，重启后 Host 按新协议装配，用户回到登录页用正确表单登录。
    if (apiModeSwitchPending) {
      if (platform.supportsAppRelaunch === true) {
        setEntering(true);
        try {
          await platform.executeDesktopCommand(DesktopCommandIds.RelaunchApp);
        } catch {
          setEntering(false);
        }
        return;
      }
      // 无重启能力（Web）不该出现协议切换控件；真出现就停在原地，不猜。
      return;
    }
    // 本地应急模式：在地址框填固定口令即可跳过授权。它绕过全部网络请求，
    // 因此不能受 canSubmitOAuth（要求像 URL）之外的额外校验限制。
    if (effectiveOauth ? !canSubmitOAuth : !canSubmit) return;
    // runUserActionAsync 失败时会 rethrow（埋点要拿到失败），而所有调用点都是
    // fire-and-forget（`void handleLogin()`）。不在这里接住就会变成 unhandled
    // rejection——用户看不到任何提示，只知道按钮转完圈又变回来了。
    let ok = false;
    try {
      ok = await runUserActionAsync({
        input: { featureId: "settings.account", action: "login", trigger: "button" },
        operation: () =>
          effectiveOauth === false && passwordLogin
            ? loginWithPassword({
                serverUrl: serverUrl.trim(),
                username: username.trim(),
                password,
              })
            : login({ serverUrl: serverUrl.trim(), username: username.trim(), password }),
        completed: { resultSource: "platform_result" },
        failureStage: "reactor_server_login",
      });
    } catch {
      // 失败原因已由 useReactorServer 写进 error 并渲染成告警条；
      // 这里只保证状态收敛，不重复提示。
      setEntering(false);
      return;
    }
    // 登录成功后立刻清掉内存里的密码：它已经换成了加密落盘的令牌，留在组件状态里没有意义。
    if (ok) {
      setPassword("");
      // 重启由 useReactorServer.runAction 统一处理：它拿得到 host 返回的
      // `dataScopeSwitchRequired`，并在需要换进程时发 RelaunchApp（进程随即退出，
      // 这里后续代码不会被执行到）。常见路径（单人单机 / 本进程仍是 local 态）不重启，
      // 直接进工作区 —— 不再经历「窗口消失 → 等 20 秒 → 新界面」。
      //
      // 这里刻意不再读 status 自行判断：setStatus 是异步的，await 之后读到的还是
      // 登录前的旧值，判断会永远落到 false，反而在真需要重启时漏掉。
      await onLoggedIn?.();
    } else {
      // 登录失败是可重试状态：确保退出「正在进入」过渡，让用户能改地址重试。
      setEntering(false);
    }
  }, [
    apiModeSwitchPending,
    canSubmit,
    canSubmitOAuth,
    effectiveOauth,
    login,
    loginWithPassword,
    onLoggedIn,
    password,
    passwordLogin,
    platform,
    serverUrl,
    username,
  ]);

  const onEnter = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") void handleLogin();
    },
    [handleLogin],
  );

  // 登录失败是可重试状态，统一用 warning 语义（与产品里其它登录失败提示一致），不用红色。
  //
  // 2026-10-30：凭据解密失败不再静默。它此前被整条吞掉，而它恰恰会让每次登录都 FAIL，
  // 界面零反馈，用户看到的就是「点登录按钮没有任何反应」（真实事故，见
  // docs/已完成/已完成-企业provider可见性与登录自愈-spec-v1.md）。
  // 服务层已把该情形降级为「缓存失效 + 自动重建」；万一仍上浮到这里，说明自动重建也失败了，
  // 必须给一句用户能执行的话，而不是技术原文。
  //
  // 2026-12-05：协议切换未生效时屏蔽历史错误。那条错误是上一个协议打的（例如切到旧版后
  // 仍显示 v2 探测的「缺少 OAuth 元数据」），留着只会把用户引向「地址填错」这个错误方向。
  // 此时真正该做的是重启，界面已有专门的提示。
  const rawError = apiModeSwitchPending ? null : (error ?? status?.lastError ?? null);
  const visibleError = rawError
    ? isCredentialDecryptError(rawError)
      ? intl.formatMessage({ id: "settings.reactorServer.credentialReset" })
      : rawError
    : null;
  const errorNode = visibleError ? (
    <div data-testid={TID_REACTOR_SERVER_STATUS} data-state="error" role="alert">
      <Alert variant="warning" className="flex items-start gap-2">
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
        <AlertDescription className="min-w-0 break-words text-left">
          {visibleError}
        </AlertDescription>
      </Alert>
    </div>
  ) : null;

  // 协议切换未生效时按钮表达「重启」而不是「登录」：此时点它不会发登录请求，
  // 只会重启应用让新协议生效。文案与行为必须一致，否则用户以为点了能登录。
  const submitLabel = entering
    ? intl.formatMessage({ id: "settings.reactorServer.entering" })
    : apiModeSwitchPending
      ? intl.formatMessage({ id: "settings.reactorServer.apiMode.restartNow" })
      : intl.formatMessage({ id: submitLabelId });
  const submitSpinner =
    busy === "login" || entering ? <Loader2 className="size-4 animate-spin" /> : null;

  /**
   * 协议切换控件（仅桌面端；Web 没有两套实现，`setApiMode` 为 null 时不渲染）。
   *
   * 只在**登录页**渲染：设置页「账号」分区是已登录后的运维视图，在那里切协议会让
   * 用户以为能热切换，实际必须重启且会踢掉当前会话，容易误操作。
   */
  const apiModeSwitcher =
    variant === "login" && setApiMode && !serverV2Only ? (
      <div className="space-y-1.5">
        <div
          className="grid grid-cols-2 gap-1 rounded-lg bg-surface-hover p-1"
          role="radiogroup"
          aria-label={intl.formatMessage({ id: "settings.reactorServer.apiMode.label" })}
        >
          {[
            { mode: "legacy" as const, labelId: "settings.reactorServer.apiMode.legacy" },
            { mode: "v2" as const, labelId: "settings.reactorServer.apiMode.v2" },
          ].map(({ mode, labelId }) => {
            const active = selectedApiMode === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={isBusy || entering}
                data-testid={`${TID_REACTOR_SERVER_LOGIN}-api-mode-${mode}`}
                className={
                  active
                    ? "h-8 rounded-md bg-card text-ui-sm font-medium text-foreground shadow-sm"
                    : "h-8 rounded-md text-ui-sm text-foreground-subtle hover:text-foreground"
                }
                onClick={() => handleSelectApiMode(mode)}
              >
                {intl.formatMessage({ id: labelId })}
              </button>
            );
          })}
        </div>
        {apiModeSwitchPending ? (
          <Alert variant="warning" className="flex items-start gap-2">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
            <AlertDescription className="min-w-0 break-words text-left text-ui-xs leading-5">
              {intl.formatMessage({ id: "settings.reactorServer.apiMode.restartHint" })}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    ) : null;

  /** 新版服务端切换登录方式：浏览器授权 ↔ 账号密码（走服务端 /auth/login 兼容入口）。 */
  const loginModeToggle =
    serverV2Only || selectedApiMode === "v2" ? (
      <Button
        type="button"
        variant="ghost"
        className="h-9 w-full justify-center text-ui-base"
        data-testid={`${TID_REACTOR_SERVER_LOGIN}-login-mode`}
        disabled={isBusy || entering}
        onClick={() => setPasswordLogin((value) => !value)}
      >
        {passwordLogin
          ? intl.formatMessage({ id: "settings.reactorServer.browserLogin" })
          : intl.formatMessage({ id: "settings.reactorServer.passwordLogin" })}
      </Button>
    ) : null;

  /**
   * 登录页默认只给账号密码。唯一例外：服务端关了 `/auth/login` 兼容面（404「接口未启用」），
   * 密码表单永远登不上，必须留一条浏览器授权的路，否则用户被锁在门外。
   * 只在错误明确指向这个原因时出现，平时不占位置。
   *
   * shortcut: 按错误文案匹配而非错误码，服务端改文案会让兜底入口消失；
   * 等 `/auth/*` 的错误体带上稳定的 `code` 透传到 renderer 再换成结构化判定。
   */
  const webcompatUnavailable = visibleError?.includes("接口未启用") ?? false;

  /**
   * 登录成功后的切换过渡。
   *
   * 企业登录必须重启应用（数据命名空间只在进程启动时解析一次），实测「点登录 → 新界面」
   * 约 33 秒：其中约 19 秒窗口已经销毁、新进程还没起来，屏幕上什么都不剩。
   * 用户在那一整段里只看到窗口消失，主观感受是「卡住/崩了」。
   *
   * 这里在发重启命令后立刻用启动画面接管整个视口：窗口销毁前的最后一帧是
   * 「正在切换到你的数据空间」，而不是停在半填的表单上。只换渲染，不改重启链路。
   *
   * 用 fixed 而不是直接 return 启动组件：登录页把它嵌在 max-w-[26rem] 的卡片里，
   * 直接返回只会得到卡片大小的遮罩，露出周围表单。
   */
  if (variant === "login" && entering) {
    return (
      <div className="fixed inset-0 z-50 bg-background" data-testid="reactor-login-entering">
        <RootStartupLoading
          label={intl.formatMessage({ id: "settings.reactorServer.entering" })}
        >
          <p className="max-w-72 text-center text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "settings.reactorServer.enteringHint" })}
          </p>
        </RootStartupLoading>
      </div>
    );
  }

  if (variant === "login" && effectiveOauth === undefined) {
    return (
      <div className="space-y-4" data-testid={TID_REACTOR_SERVER_STATUS} data-state="loading">
        <LoginField
          label={intl.formatMessage({ id: "settings.reactorServer.serverUrl" })}
          hint={intl.formatMessage({ id: "settings.reactorServer.browserLoginDescription" })}
        >
          <Input
            size="lg"
            data-testid={TID_REACTOR_SERVER_URL_INPUT}
            value={serverUrl}
            disabled
            placeholder={intl.formatMessage({
              id: "settings.reactorServer.serverUrlPlaceholder",
            })}
            className="font-mono"
            readOnly
          />
        </LoginField>
        {errorNode}
        <Button className="h-10 w-full justify-center text-ui-base" size="lg" disabled>
          <Loader2 className="size-4 animate-spin" />
          {intl.formatMessage({ id: "settings.account.status.loading" })}
        </Button>
      </div>
    );
  }

  if (variant === "login" && effectiveOauth === true) {
    return (
      <div className="space-y-4">
        {apiModeSwitcher}
        {lockedServerUrl?.trim() ? null : (
          <LoginField
            label={intl.formatMessage({ id: "settings.reactorServer.serverUrl" })}
            hint={intl.formatMessage({ id: "settings.reactorServer.browserLoginDescription" })}
          >
            <Input
              size="lg"
              data-testid={TID_REACTOR_SERVER_URL_INPUT}
              value={serverUrl}
              disabled={isBusy || entering}
              placeholder={intl.formatMessage({
                id: "settings.reactorServer.serverUrlPlaceholder",
              })}
              className="font-mono"
              onChange={(event) => setServerUrl(event.target.value)}
              onKeyDown={onEnter}
            />
          </LoginField>
        )}
        {errorNode}
        <Button
          className="h-10 w-full justify-center text-ui-base"
          size="lg"
          data-testid={TID_REACTOR_SERVER_LOGIN}
          disabled={apiModeSwitchPending ? isBusy || entering : !canSubmitOAuth}
          onClick={() => void handleLogin()}
        >
          {submitSpinner ?? <LogIn className="size-4" />}
          {submitSpinner ? (
            <span>{intl.formatMessage({ id: "welcome.loggingIn" })}</span>
          ) : (
            // 协议切换未生效时这个按钮只做重启（见 handleLogin 的分支），文案必须跟着变。
            // 之前这里写死「使用浏览器登录」，用户点下去应用直接重启，界面行为与按钮承诺
            // 完全不符——切换协议的提示写着「点击下方按钮立即重启」，按钮却叫「使用浏览器登录」。
            submitLabel
          )}
        </Button>
        {/*
          授权进行中必须能取消：地址填错时浏览器打开的是错误页，回调永远不会来，
          没有这个按钮用户只能等超时（期间输入框禁用、无法改正地址重试）。
        */}
        {isBusy && !entering ? (
          <Button
            type="button"
            variant="ghost"
            className="h-9 w-full justify-center text-ui-base"
            onClick={() => cancelLogin()}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
        ) : null}
        {loginModeToggle}
      </div>
    );
  }

  if (variant === "settings" && effectiveOauth === undefined) {
    return (
      <div className="space-y-6" data-testid={TID_REACTOR_SERVER_STATUS} data-state="loading">
        <SettingsGroupCard>
          <SettingsRow
            controlLayout="wide"
            label={intl.formatMessage({ id: "settings.reactorServer.serverUrl" })}
            description={intl.formatMessage({
              id: "settings.reactorServer.browserLoginDescription",
            })}
            control={
              <Input
                size="lg"
                data-testid={TID_REACTOR_SERVER_URL_INPUT}
                value={serverUrl}
                disabled
                placeholder={intl.formatMessage({
                  id: "settings.reactorServer.serverUrlPlaceholder",
                })}
                className="font-mono"
                readOnly
              />
            }
          />
        </SettingsGroupCard>
        {errorNode}
        <div className="flex items-center justify-end gap-2">
          <Button type="button" size="sm" disabled>
            <Loader2 className="size-4 animate-spin" />
            {intl.formatMessage({ id: "settings.account.status.loading" })}
          </Button>
        </div>
      </div>
    );
  }

  if (variant === "settings" && effectiveOauth === true) {
    return (
      <div className="space-y-6">
        {lockedServerUrl?.trim() ? null : (
          <SettingsGroupCard>
            <SettingsRow
              controlLayout="wide"
              label={intl.formatMessage({ id: "settings.reactorServer.serverUrl" })}
              description={intl.formatMessage({
                id: "settings.reactorServer.browserLoginDescription",
              })}
              control={
                <Input
                  size="lg"
                  data-testid={TID_REACTOR_SERVER_URL_INPUT}
                  value={serverUrl}
                  disabled={isBusy || entering}
                  placeholder={intl.formatMessage({
                    id: "settings.reactorServer.serverUrlPlaceholder",
                  })}
                  className="font-mono"
                  onChange={(event) => setServerUrl(event.target.value)}
                  onKeyDown={onEnter}
                />
              }
            />
          </SettingsGroupCard>
        )}
        {errorNode}
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            data-testid={TID_REACTOR_SERVER_LOGIN}
            disabled={!canSubmitOAuth}
            onClick={() => void handleLogin()}
          >
            {submitSpinner ?? (
              <>
                <LogIn className="size-4" />
                {intl.formatMessage({ id: "settings.reactorServer.browserLogin" })}
              </>
            )}
          </Button>
        </div>
        {loginModeToggle}
      </div>
    );
  }

  if (variant === "login") {
    return (
      <div className="space-y-4">
        {apiModeSwitcher}
        <LoginField label={intl.formatMessage({ id: "settings.reactorServer.username" })}>
          <Input
            size="lg"
            className="h-10"
            data-testid={TID_REACTOR_SERVER_USERNAME_INPUT}
            value={username}
            disabled={isBusy || entering}
            autoComplete="username"
            autoFocus
            onChange={(event) => setUsername(event.target.value)}
            onKeyDown={onEnter}
          />
        </LoginField>
        <LoginField label={intl.formatMessage({ id: "settings.reactorServer.password" })}>
          <div className="relative">
            <Input
              size="lg"
              type={passwordVisible ? "text" : "password"}
              data-testid={TID_REACTOR_SERVER_PASSWORD_INPUT}
              value={password}
              disabled={isBusy || entering}
              autoComplete="current-password"
              className="h-10 pr-10"
              onChange={(event) => setPassword(event.target.value)}
              onKeyDown={onEnter}
            />
            {/* 与模型设置的 API Key 输入同款交互：密码默认遮蔽，可临时显示以便核对长口令。 */}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={isBusy || entering}
              className="absolute top-1/2 right-1.5 -translate-y-1/2"
              aria-label={intl.formatMessage({
                id: passwordVisible ? "login.password.hide" : "login.password.show",
              })}
              onClick={() => setPasswordVisible((visible) => !visible)}
            >
              {passwordVisible ? (
                <EyeOffIcon className="size-3.5" />
              ) : (
                <EyeIcon className="size-3.5" />
              )}
            </Button>
          </div>
        </LoginField>
        {/* 登录页不显示地址说明：首次登录的人还没有"网关端口"的概念，
            这行只会增加噪音；设置页仍保留该说明（见下方 settings 变体）。
            锁定地址时整块隐藏：Web 端的地址由 web 容器下发，用户无从选择，
            展示一个不可编辑的内网服务名只会让人困惑。 */}
        {lockedServerUrl?.trim() ? null : (
          <LoginField label={intl.formatMessage({ id: "settings.reactorServer.serverUrl" })}>
            <Input
              size="lg"
              data-testid={TID_REACTOR_SERVER_URL_INPUT}
              value={serverUrl}
              disabled={isBusy || entering}
              placeholder={intl.formatMessage({
                id: "settings.reactorServer.serverUrlPlaceholder",
              })}
              className="h-10 font-mono"
              onChange={(event) => setServerUrl(event.target.value)}
              onKeyDown={onEnter}
            />
          </LoginField>
        )}

        {errorNode}

        <Button
          className="h-10 w-full justify-center text-ui-base"
          size="lg"
          data-testid={TID_REACTOR_SERVER_LOGIN}
          disabled={apiModeSwitchPending ? isBusy || entering : !canSubmit}
          onClick={() => void handleLogin()}
        >
          {/* 提交中给「转圈 + 登录中…」：只转圈不给字，用户无法确认点击是否生效。 */}
          {submitSpinner ?? <LogIn className="size-4" />}
          {submitSpinner ? (
            <span>{intl.formatMessage({ id: "welcome.loggingIn" })}</span>
          ) : (
            submitLabel
          )}
        </Button>
        {/* 登录页只留账号密码；浏览器授权仅在服务端未开兼容面时作为兜底出现，
            否则关掉 webcompat 的部署会把所有人锁在门外。 */}
        {webcompatUnavailable ? loginModeToggle : null}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SettingsGroupCard>
        <SettingsRow
          controlLayout="wide"
          label={intl.formatMessage({ id: "settings.reactorServer.username" })}
          control={
            <Input
              size="lg"
              data-testid={TID_REACTOR_SERVER_USERNAME_INPUT}
              value={username}
              disabled={isBusy || entering}
              autoComplete="username"
              onChange={(event) => setUsername(event.target.value)}
              onKeyDown={onEnter}
            />
          }
        />
        <SettingsRow
          controlLayout="wide"
          label={intl.formatMessage({ id: "settings.reactorServer.password" })}
          control={
            <Input
              size="lg"
              type="password"
              data-testid={TID_REACTOR_SERVER_PASSWORD_INPUT}
              value={password}
              disabled={isBusy || entering}
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
              onKeyDown={onEnter}
            />
          }
        />
        {/* 锁定地址时设置页同样不显示该行：Web 用户改不了它，暴露只会造成误解 */}
        {lockedServerUrl?.trim() ? null : (
          <SettingsRow
            controlLayout="wide"
            label={intl.formatMessage({ id: "settings.reactorServer.serverUrl" })}
            description={intl.formatMessage({ id: "settings.reactorServer.serverUrlDescription" })}
            control={
              <Input
                size="lg"
                data-testid={TID_REACTOR_SERVER_URL_INPUT}
                value={serverUrl}
                disabled={isBusy || entering}
                placeholder={intl.formatMessage({
                  id: "settings.reactorServer.serverUrlPlaceholder",
                })}
                className="font-mono"
                onChange={(event) => setServerUrl(event.target.value)}
                onKeyDown={onEnter}
              />
            }
          />
        )}
      </SettingsGroupCard>

      {errorNode}

      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          data-testid={TID_REACTOR_SERVER_LOGIN}
          disabled={!canSubmit}
          onClick={() => void handleLogin()}
        >
          {submitSpinner ?? (
            <>
              <LogIn className="size-4" />
              {submitLabel}
            </>
          )}
        </Button>
      </div>
      {loginModeToggle}
    </div>
  );
}

function LoginField({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-ui-base font-medium text-foreground">{label}</span>
      {children}
      {hint ? <span className="text-ui-base leading-5 text-foreground-subtle">{hint}</span> : null}
    </label>
  );
}

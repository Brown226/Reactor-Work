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
 * ## 协议说明
 *
 * 登录页与设置页都固定使用账号密码表单，不再提供「旧版登录 / 新版登录」切换。
 * 从 1.5 起全面迁移到 Server-V2 协议，由 Host 启动时固定装配。
 */
import {
  ChevronDownIcon,
  EyeIcon,
  EyeOffIcon,
  Loader2,
  LogIn,
  TriangleAlertIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { isCredentialDecryptError } from "@zcode/shared";
// 应急口令判定要在 UI 层也用同一份常量：不能在这里另抄一个字符串，
// 否则服务端接口改了口令、登录页还按旧值放行/拦住。
import { REACTOR_SERVER_LOCAL_MODE_PASSWORD } from "@zcode/services";
import {
  TID_REACTOR_SERVER_LOGIN,
  TID_REACTOR_SERVER_PASSWORD_INPUT,
  TID_REACTOR_SERVER_STATUS,
  TID_REACTOR_SERVER_URL_INPUT,
  TID_REACTOR_SERVER_URL_TOGGLE,
  TID_REACTOR_SERVER_USERNAME_INPUT,
} from "@zcode/shared/test-ids";
import { Alert, AlertDescription } from "@/components/ui/alert.js";
import { Button } from "@/components/ui/button.js";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible.js";
import { Input } from "@/components/ui/input.js";
import { useReactorServer } from "@/hooks/useReactorServer.js";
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
  initialServerUrl,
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
  /**
   * 预填的服务端地址。作为「服务端地址」输入框的初始值，用户可随时改指向另一台服务端。
   * 登录页传入时地址区默认折叠为一行摘要（点开可查看/修改）；未提供时地址框照常平铺显示。
   * 来源：安装包内置的 server-preset.json（桌面端 main 经 loadWindow 的 query 传入）。
   */
  initialServerUrl?: string;
}) {
  const { intl } = useZCodeIntl();
  const { status, busy, error, loginWithPassword } = useReactorServer();
  const [serverUrl, setServerUrl] = useState(
    lockedServerUrl?.trim() || initialServerUrl?.trim() || "",
  );
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  // 登录页：安装包预置了服务端地址时，地址区默认折叠成一行摘要（点开可看可改）。
  const [serverSettingsOpen, setServerSettingsOpen] = useState(false);
  const configuredServerUrl = status?.serverUrl ?? null;
  // 仅桌面端「安装包预置地址」这条路径才折叠；没预置（普通安装）时地址框照常显示，
  // 否则首次登录的人连填地址的地方都找不到。锁定地址（Web 端）本来就不显示地址区。
  const hasPresetServerUrl = !lockedServerUrl?.trim() && Boolean(initialServerUrl?.trim());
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
  // 登录成功到应用重启完成之间的过渡：避免「点完没反应，界面突然整块换掉」的断裂感。
  const [entering, setEntering] = useState(false);
  // 本地应急模式（2026-12-13 修复）：口令填在「服务端地址」框，不需要账号密码。
  // 原先 canSubmit 强制要求账号 + 密码，口令这条路在 UI 层就被按钮禁用挡住——
  // 应急场景下用户只能瞎填两个字符去"骗"过校验，等于没有这条路。
  const localModePassphrase =
    REACTOR_SERVER_LOCAL_MODE_PASSWORD.length > 0 &&
    serverUrl.trim() === REACTOR_SERVER_LOCAL_MODE_PASSWORD;
  const canSubmit =
    !isBusy &&
    !entering &&
    serverUrl.trim().length > 0 &&
    (localModePassphrase || (username.trim().length > 0 && password.length > 0));

  const handleLogin = useCallback(async () => {
    // 本地应急模式：地址框填固定口令即可跳过网络请求，因此不看账号密码。
    if (!canSubmit) return;
    // runUserActionAsync 失败时会 rethrow（埋点要拿到失败），而所有调用点都是
    // fire-and-forget（`void handleLogin()`）。不在这里接住就会变成 unhandled
    // rejection——用户看不到任何提示，只知道按钮转完圈又变回来了。
    let ok = false;
    try {
      ok = await runUserActionAsync({
        input: { featureId: "settings.account", action: "login", trigger: "button" },
        operation: () =>
          loginWithPassword({
            serverUrl: serverUrl.trim(),
            username: username.trim(),
            password,
          }),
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
    canSubmit,
    loginWithPassword,
    onLoggedIn,
    password,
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
  const rawError = error ?? status?.lastError ?? null;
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

  const submitLabel = entering
    ? intl.formatMessage({ id: "settings.reactorServer.entering" })
    : intl.formatMessage({ id: submitLabelId });
  const submitSpinner =
    busy === "login" || entering ? <Loader2 className="size-4 animate-spin" /> : null;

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

  if (variant === "login" && status === null) {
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

  if (variant === "settings" && status === null) {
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

  if (variant === "login") {
    return (
      <div className="space-y-4">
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
            展示一个不可编辑的内网服务名只会让人困惑。
            安装包预置了地址（桌面端）时默认折叠成一行摘要：登录只要填账号密码，
            点开仍能查看和修改地址，地址有出入时用户可以自行改。 */}
        {lockedServerUrl?.trim() ? null : hasPresetServerUrl ? (
          <Collapsible open={serverSettingsOpen} onOpenChange={setServerSettingsOpen}>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                data-testid={TID_REACTOR_SERVER_URL_TOGGLE}
                className="flex w-full items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-left text-ui-sm text-foreground-subtle transition-colors hover:border-border-hover hover:bg-hover"
              >
                <span className="shrink-0">
                  {intl.formatMessage({ id: "settings.reactorServer.serverUrl" })}
                </span>
                <span
                  className="min-w-0 flex-1 truncate text-right font-mono text-ui-xs"
                  title={serverUrl}
                >
                  {serverUrl}
                </span>
                <ChevronDownIcon
                  aria-hidden="true"
                  className={`size-3.5 shrink-0 transition-transform ${
                    serverSettingsOpen ? "rotate-180" : ""
                  }`}
                />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="pt-3">
                <LoginField label={intl.formatMessage({ id: "settings.reactorServer.serverUrl" })}>
                  <Input
                    size="lg"
                    autoFocus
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
              </div>
            </CollapsibleContent>
          </Collapsible>
        ) : (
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
          disabled={!canSubmit}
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

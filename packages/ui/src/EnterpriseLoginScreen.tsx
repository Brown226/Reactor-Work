/**
 * EnterpriseLoginScreen —— 企业服务端登录页，**产品唯一的登录入口**。
 *
 * 这里刻意只做「登录」一件事：企业账号 / 密码 / 服务端地址。没有其它登录方式，
 * 因为本产品的模型与身份都由企业服务端统一提供；登录态由
 * `IReactorServerService` 在 host 侧持有，页面只负责收集输入。
 */
import { DesktopWindowControls } from "@/DesktopWindowControls.js";
import { ReactorLogo } from "@/components/ui/ReactorLogo.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ReactorServerLoginForm } from "@/login/ReactorServerLoginForm.js";
import { ThemeHeroVisual } from "@/openWorkspacePageThemeHero.js";

export type LoginCompleteReason = "enterprise";

export function EnterpriseLoginScreen({
  onComplete,
  showWindowControls = false,
  lockedServerUrl,
  initialServerUrl,
}: {
  onComplete: (reason: LoginCompleteReason) => void | Promise<void>;
  /** 自绘标题栏平台（Windows / 非 macOS 桌面）必须显示最小化/最大化/关闭，否则登录页无法关窗或缩窗。 */
  showWindowControls?: boolean;
  /**
   * 由宿主锁定的服务端地址（Web 端：web 容器经 /api/server-info 下发）。
   * 传入后登录页不再显示地址输入框；桌面端不传，保持可编辑。
   */
  lockedServerUrl?: string;
  /**
   * 预填的服务端地址（桌面端安装包内置预设）。登录页里该地址区默认折叠成一行摘要，
   * 点开可查看/修改；不传时地址输入框照常平铺显示。
   */
  initialServerUrl?: string;
}) {
  const { intl } = useZCodeIntl();

  return (
    <main className="relative flex h-full min-h-dvh items-center justify-center overflow-hidden bg-background px-4 py-6 text-foreground">
      <ThemeHeroVisual className="absolute inset-0" />
      <div className="pointer-events-none absolute top-0 right-0 left-0 z-10 flex h-12 w-full items-center [app-region:drag]" />
      {showWindowControls ? (
        <div className="absolute right-1 top-1 z-30 mt-px mr-px flex h-12 items-center px-2">
          <DesktopWindowControls />
        </div>
      ) : null}
      <section className="relative z-10 flex w-full max-w-[26rem] flex-col overflow-hidden rounded-2xl border border-card-border bg-card shadow-md">
        <div className="flex flex-col gap-6 px-7 py-8">
          <header className="flex items-center gap-3">
            <ReactorLogo className="size-10" />
            <div className="min-w-0">
              <h1 className="text-ui-xl font-semibold leading-tight tracking-tight text-foreground">
                {intl.formatMessage({ id: "login.title" })}
              </h1>
              <p className="mt-0.5 text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "login.enterprise.eyebrow" })}
              </p>
            </div>
          </header>

          <ReactorServerLoginForm
            variant="login"
            onLoggedIn={() => onComplete("enterprise")}
            {...(lockedServerUrl?.trim() ? { lockedServerUrl } : {})}
            {...(initialServerUrl?.trim() ? { initialServerUrl } : {})}
          />
        </div>

        {/* 帮助文案沉到底栏：它是登录失败后的去处，不该和输入框抢视线。 */}
        <footer className="border-t border-border bg-surface px-7 py-4">
          <p className="text-ui-xs leading-5 text-foreground-subtle">
            {intl.formatMessage({ id: "login.enterprise.helpAdmin" })}
          </p>
        </footer>
      </section>
    </main>
  );
}


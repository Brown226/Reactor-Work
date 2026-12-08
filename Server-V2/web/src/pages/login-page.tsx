import { AlertCircleIcon, Loading03Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Navigate, useLocation } from "react-router-dom"

import { useAppToast } from "@/components/animated-toast-provider"
import { LanguageToggle } from "@/components/language-toggle"
import { LoginForm, type LoginProvider } from "@/components/login-form"
import { ThemeToggle } from "@/components/theme-toggle"
import { useAuth } from "@/hooks/use-auth"
import { useBranding } from "@/hooks/use-branding"
import { api } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { DEFAULT_CONSOLE_PATH, PASSWORD_CHANGE_PATH } from "@/lib/routes"

const oauthErrorKeys: Record<string, string> = {
  admin_role_required: "login.oauthAdminRequired",
  seats_exceeded: "login.seatsExceeded",
  seats_unavailable: "login.seatsUnavailable",
}

export function LoginPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const { isLoading, sessionFailed, refresh, acceptLogin, logout, user } = useAuth()
  const location = useLocation()
  const [oauthSubmitting, setOauthSubmitting] = useState("")
  const [providers, setProviders] = useState<LoginProvider[]>([])
  const { branding } = useBranding()
  const shownOauthError = useRef("")
  const oauthError = new URLSearchParams(location.search).get("oauth_error")

  useEffect(() => {
    document.title = `${t("login.submit")} · ${branding.product_name}`
  }, [branding, t])

  useEffect(() => {
    if (isLoading || sessionFailed || user) return
    const controller = new AbortController()
    api<{ providers: LoginProvider[] }>("/api/auth/v1/providers", {
      signal: controller.signal,
    })
      .then(({ providers: configuredProviders }) => {
        setProviders(configuredProviders)
      })
      .catch((reason: Error) => {
        if (reason.name !== "AbortError") {
          setProviders([])
        }
      })
    return () => controller.abort()
  }, [isLoading, sessionFailed, user])

  useEffect(() => {
    if (!oauthError || shownOauthError.current === oauthError) return
    shownOauthError.current = oauthError
    showToast({
      status: "error",
      title: t(oauthErrorKeys[oauthError] ?? "login.oauthFailed"),
    })
  }, [oauthError, showToast, t])

  if (isLoading)
    return (
      <main className="flex min-h-screen items-center justify-center gap-2 text-sm font-normal" role="status">
        <HugeiconsIcon
          icon={Loading03Icon}
          aria-hidden="true"
          className="size-4 motion-safe:animate-spin"
        />
        {t("accountSettings.loadingProfile")}
      </main>
    )
  if (user?.must_change_password)
    return <Navigate to={PASSWORD_CHANGE_PATH} replace />
  if (sessionFailed)
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-4">
        <p role="alert">{t("login.sessionFailed")}</p>
        <Button onClick={() => void refresh()}>
          {t("accountSettings.retry")}
        </Button>
      </main>
    )
  // 管理台只服务管理员与组管理员：普通用户在这里登录后不进入任何页面，
  // 而是明确告知去独立的 Web 工作台（3030 那个入口）。真正的业务工作台不在本 SPA。
  if (user && user.role !== "admin" && user.role !== "group_admin")
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center">
        <HugeiconsIcon
          icon={AlertCircleIcon}
          aria-hidden="true"
          className="size-6 text-muted-foreground"
        />
        <h1 className="text-lg font-semibold">{t("login.adminOnlyTitle")}</h1>
        <p role="alert" className="max-w-md text-sm text-muted-foreground">
          {t("login.adminOnlyDescription")}
        </p>
        <Button variant="outline" onClick={() => void logout()}>
          {t("login.adminOnlySignOut")}
        </Button>
      </main>
    )
  if (user) return <Navigate to={DEFAULT_CONSOLE_PATH} replace />

  const startOAuthLogin = (provider: LoginProvider) => {
    setOauthSubmitting(provider.id)
    window.location.assign(
      `/api/auth/v1/oauth/${encodeURIComponent(provider.id)}/web-start`
    )
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-muted p-4">
      <div className="relative w-full max-w-sm md:max-w-4xl">
        <div className="absolute bottom-full end-0 z-10 mb-2 flex items-center gap-1 [&>button:hover]:!bg-foreground/5 [&>button[aria-expanded=true]]:!bg-foreground/5">
          <LanguageToggle variant="ghost" />
          <ThemeToggle variant="ghost" />
        </div>
        <LoginForm
          oauthSubmitting={oauthSubmitting}
          providers={providers}
          teamName={branding.workspace_name}
          toolName={branding.product_name}
          onOAuthLogin={startOAuthLogin}
          onAuthenticated={acceptLogin}
        />
        <p className="mt-4 text-center text-xs text-muted-foreground">
          {t("login.footerServer", "服务端")} {window.location.origin}
          <span aria-hidden="true"> · </span>
          {t("login.footerHelp", "忘记密码请联系系统管理员")}
        </p>
      </div>
    </main>
  )
}

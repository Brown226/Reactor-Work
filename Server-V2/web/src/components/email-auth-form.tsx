import {
  AlertCircleIcon,
  EyeOffIcon,
  Loading03Icon,
  ViewIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { ForgotPasswordDialog } from "@/components/forgot-password-dialog"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { api } from "@/lib/api"
import { requestErrorToast } from "@/lib/request-error-toast"
import type { AuthUser } from "@/lib/auth-context"

type Methods = {
  password_enabled: boolean
  email_code_enabled: boolean
  email_code_auto_registration_enabled: boolean
}

// Reactor：登录只保留「账号 + 密码」一种方式（AD/LDAP 账号、本地管理员账号名均可），
// 上游的邮箱验证码登录/注册/重置 UI 已移除；后端仍按 login_name 或邮箱串匹配标识符，
// 保证没有账号名的本地存量用户也能登录。
export function EmailAuthForm({
  admin = false,
  disabled = false,
  hasProviders = false,
  onAuthenticated,
  onLoginMethodsChange,
}: {
  admin?: boolean
  disabled?: boolean
  hasProviders?: boolean
  onAuthenticated: (user: AuthUser) => Promise<void> | void
  onLoginMethodsChange?: (available: boolean) => void
}) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [methods, setMethods] = useState<Methods | null>(null)
  const [methodsRevision, setMethodsRevision] = useState(0)
  const [account, setAccount] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [methodsError, setMethodsError] = useState("")
  const [forgotPasswordOpen, setForgotPasswordOpen] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    api<Methods>("/api/auth/v1/methods", { signal: controller.signal })
      .then((value) => {
        setMethods(value)
        onLoginMethodsChange?.(value.password_enabled)
      })
      .catch((reason: Error) => {
        if (reason.name !== "AbortError") {
          setMethodsError(reason.message)
          showToast(
            requestErrorToast(reason, {
              label: t("statistics.retry"),
              onClick: () => {
                setMethodsError("")
                setMethodsRevision((value) => value + 1)
              },
            })
          )
        }
      })
    return () => controller.abort()
  }, [methodsRevision, onLoginMethodsChange, showToast, t])

  const submit = async () => {
    if (busy) return
    setBusy(true)
    try {
      const user = await api<AuthUser>(
        `/api/auth/v1/${admin ? "admin/login" : "login"}`,
        {
          method: "POST",
          body: JSON.stringify({ email: account, password }),
        }
      )
      await onAuthenticated(user)
    } catch (reason) {
      showToast({ status: "error", title: (reason as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const locked = disabled || busy
  const canLogin = methods?.password_enabled ?? false
  const title = t("login.submit")

  return (
    <div className="space-y-4">
      {!methods && !methodsError && (
        <p role="status">{t("login.loadingMethods", "正在加载登录方式…")}</p>
      )}
      {!methods && methodsError && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setMethodsError("")
            setMethodsRevision((value) => value + 1)
          }}
        >
          {t("statistics.retry")}
        </Button>
      )}
      {methods && !canLogin && !hasProviders && (
        <Alert variant="destructive">
          <HugeiconsIcon icon={AlertCircleIcon} strokeWidth={2} />
          <AlertTitle>
            {t("login.noMethodsTitle", "没有可用的登录方式")}
          </AlertTitle>
          <AlertDescription>
            {t("login.noMethods", "请联系管理员启用至少一种登录方式。")}
          </AlertDescription>
        </Alert>
      )}
      {canLogin && (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <fieldset disabled={locked} className="space-y-4">
            <legend className="sr-only">{title}</legend>
            <Field>
              <FieldLabel htmlFor="auth-email">
                {t("login.account", "账号")}
              </FieldLabel>
              <Input
                id="auth-email"
                type="text"
                autoComplete="username"
                required
                maxLength={254}
                value={account}
                onChange={(event) => setAccount(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="auth-password">
                {t("login.password")}
              </FieldLabel>
              <div className="relative">
                <Input
                  id="auth-password"
                  type={showPassword ? "text" : "password"}
                  className="pe-10"
                  autoComplete="current-password"
                  required
                  maxLength={1024}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <div className="absolute inset-y-0 end-0.5 flex items-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={
                      showPassword
                        ? t("login.hidePassword", "隐藏密码")
                        : t("login.showPassword", "显示密码")
                    }
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword((visible) => !visible)}
                  >
                    <HugeiconsIcon
                      icon={showPassword ? EyeOffIcon : ViewIcon}
                      strokeWidth={2}
                    />
                  </Button>
                </div>
              </div>
            </Field>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto px-0"
                onClick={() => setForgotPasswordOpen(true)}
              >
                {t("login.forgotPassword")}
              </Button>
            </div>
            <Button
              type="submit"
              size="lg"
              className="w-full"
              disabled={locked}
              aria-busy={busy}
            >
              {busy && (
                <HugeiconsIcon
                  icon={Loading03Icon}
                  className="size-4 animate-spin motion-reduce:animate-none"
                  strokeWidth={2}
                  aria-hidden="true"
                />
              )}
              {title}
            </Button>
          </fieldset>
        </form>
      )}
      {canLogin && forgotPasswordOpen ? (
        <ForgotPasswordDialog
          initialEmail={account}
          onClose={() => setForgotPasswordOpen(false)}
          onResetSuccess={(email) => {
            setAccount(email)
            setPassword("")
          }}
        />
      ) : null}
    </div>
  )
}

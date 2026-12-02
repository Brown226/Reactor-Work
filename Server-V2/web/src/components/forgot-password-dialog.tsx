import {
  CheckmarkCircle02Icon,
  EyeOffIcon,
  ViewIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useEffect, useId, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { api } from "@/lib/api"

type Step = "email" | "reset" | "done"
type FieldErrors = Partial<Record<"code" | "password" | "confirm", string>>

function errorMessage(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason)
}

export function ForgotPasswordDialog({
  initialEmail,
  onClose,
  onResetSuccess,
}: {
  initialEmail: string
  onClose: () => void
  onResetSuccess: (email: string) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const [step, setStep] = useState<Step>("email")
  const [email, setEmail] = useState(() =>
    initialEmail.includes("@") ? initialEmail.trim() : ""
  )
  const [code, setCode] = useState("")
  const [password, setPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [sending, setSending] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [remaining, setRemaining] = useState(0)
  const [notice, setNotice] = useState("")
  const [formError, setFormError] = useState("")
  const [errors, setErrors] = useState<FieldErrors>({})

  useEffect(() => {
    if (remaining <= 0) return
    const timer = window.setTimeout(
      () => setRemaining((current) => Math.max(0, current - 1)),
      1000
    )
    return () => window.clearTimeout(timer)
  }, [remaining])

  const busy = sending || resetting

  async function sendCode() {
    if (sending || resetting || remaining > 0 || !email.trim()) return
    setSending(true)
    setFormError("")
    try {
      const result = await api<{ retry_after?: number }>(
        "/api/auth/v1/email/code",
        {
          method: "POST",
          body: JSON.stringify({ email: email.trim(), purpose: "reset" }),
        }
      )
      setStep("reset")
      setNotice(t("login.codeSent"))
      setRemaining(Math.max(1, Number(result.retry_after) || 30))
    } catch (reason) {
      setFormError(errorMessage(reason))
    } finally {
      setSending(false)
    }
  }

  async function resetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (resetting || sending) return
    const nextErrors: FieldErrors = {}
    if (!/^\d{6}$/.test(code)) {
      nextErrors.code = t("login.recoveryCodeInvalid")
    }
    if (Array.from(password).length < 12) {
      nextErrors.password = t("login.passwordHint")
    }
    if (confirmPassword !== password) {
      nextErrors.confirm = t("accountSettings.passwordMismatch")
    }
    setErrors(nextErrors)
    const firstError = (["code", "password", "confirm"] as const).find(
      (key) => nextErrors[key]
    )
    if (firstError) {
      document.getElementById(`${id}-${firstError}`)?.focus()
      return
    }
    setResetting(true)
    setFormError("")
    try {
      await api("/api/auth/v1/email/reset-password", {
        method: "POST",
        body: JSON.stringify({
          email: email.trim(),
          code,
          password,
        }),
      })
      onResetSuccess(email.trim())
      setStep("done")
    } catch (reason) {
      setFormError(errorMessage(reason))
    } finally {
      setResetting(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        closeLabel={t("common.close")}
        showCloseButton={!busy}
      >
        <DialogHeader className="pe-8">
          <DialogTitle>{t("login.resetPassword")}</DialogTitle>
          <DialogDescription>
            {step === "done"
              ? t("login.passwordReset")
              : t("login.recoveryDescription")}
          </DialogDescription>
        </DialogHeader>

        {step === "done" ? (
          <div
            className="flex flex-col items-center gap-4 py-4 text-center"
            role="status"
            aria-label={t("login.passwordReset")}
          >
            <HugeiconsIcon
              icon={CheckmarkCircle02Icon}
              className="size-10 text-primary"
              strokeWidth={1.6}
              aria-hidden="true"
            />
          </div>
        ) : (
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault()
              if (step === "email") void sendCode()
              else void resetPassword(event)
            }}
          >
            {step === "email" ? (
              <Field>
                <FieldLabel htmlFor={`${id}-email`}>
                  {t("login.email")}
                </FieldLabel>
                <Input
                  id={`${id}-email`}
                  type="email"
                  autoComplete="email"
                  autoFocus
                  required
                  maxLength={254}
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value)
                    setFormError("")
                  }}
                />
              </Field>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3 rounded-md bg-muted/60 px-3 py-2 text-sm">
                  <span className="min-w-0 truncate">{email}</span>
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="h-auto shrink-0 px-0"
                    disabled={busy}
                    onClick={() => {
                      setStep("email")
                      setCode("")
                      setPassword("")
                      setConfirmPassword("")
                      setErrors({})
                      setFormError("")
                      setNotice("")
                      setRemaining(0)
                    }}
                  >
                    {t("login.changeEmail")}
                  </Button>
                </div>

                {notice ? (
                  <p className="text-sm text-muted-foreground" role="status">
                    {notice}
                  </p>
                ) : null}

                <Field data-invalid={Boolean(errors.code)}>
                  <FieldLabel htmlFor={`${id}-code`}>
                    {t("login.code")}
                  </FieldLabel>
                  <div className="relative">
                    <Input
                      id={`${id}-code`}
                      className="pe-28"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      autoFocus
                      value={code}
                      aria-invalid={Boolean(errors.code)}
                      aria-describedby={
                        errors.code ? `${id}-code-error` : undefined
                      }
                      onChange={(event) => {
                        setCode(
                          event.target.value.replace(/\D/g, "").slice(0, 6)
                        )
                        setErrors((current) => ({
                          ...current,
                          code: undefined,
                        }))
                      }}
                    />
                    <div className="absolute inset-y-0 end-1 flex items-center">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={remaining > 0 || busy}
                        loading={sending}
                        onClick={() => void sendCode()}
                      >
                        {remaining > 0
                          ? t("login.resendIn", { seconds: remaining })
                          : t("login.sendCode")}
                      </Button>
                    </div>
                  </div>
                  {errors.code ? (
                    <FieldError id={`${id}-code-error`}>
                      {errors.code}
                    </FieldError>
                  ) : null}
                </Field>

                <Field data-invalid={Boolean(errors.password)}>
                  <FieldLabel htmlFor={`${id}-password`}>
                    {t("login.newPassword")}
                  </FieldLabel>
                  <div className="relative">
                    <Input
                      id={`${id}-password`}
                      type={showPassword ? "text" : "password"}
                      className="pe-10"
                      autoComplete="new-password"
                      maxLength={1024}
                      value={password}
                      aria-invalid={Boolean(errors.password)}
                      aria-describedby={
                        errors.password ? `${id}-password-error` : undefined
                      }
                      onChange={(event) => {
                        setPassword(event.target.value)
                        setErrors((current) => ({
                          ...current,
                          password: undefined,
                        }))
                      }}
                    />
                    <div className="absolute inset-y-0 end-0.5 flex items-center">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground hover:text-foreground"
                        aria-label={t(
                          showPassword
                            ? "login.hidePassword"
                            : "login.showPassword"
                        )}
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
                  {errors.password ? (
                    <FieldError id={`${id}-password-error`}>
                      {errors.password}
                    </FieldError>
                  ) : null}
                </Field>

                <Field data-invalid={Boolean(errors.confirm)}>
                  <FieldLabel htmlFor={`${id}-confirm`}>
                    {t("accountSettings.confirmPassword")}
                  </FieldLabel>
                  <Input
                    id={`${id}-confirm`}
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    maxLength={1024}
                    value={confirmPassword}
                    aria-invalid={Boolean(errors.confirm)}
                    aria-describedby={
                      errors.confirm ? `${id}-confirm-error` : undefined
                    }
                    onChange={(event) => {
                      setConfirmPassword(event.target.value)
                      setErrors((current) => ({
                        ...current,
                        confirm: undefined,
                      }))
                    }}
                  />
                  {errors.confirm ? (
                    <FieldError id={`${id}-confirm-error`}>
                      {errors.confirm}
                    </FieldError>
                  ) : null}
                </Field>
              </>
            )}

            {formError ? (
              <p className="text-sm text-destructive" role="alert">
                {formError}
              </p>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onClose}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                loading={step === "email" ? sending : resetting}
                disabled={busy}
              >
                {step === "email"
                  ? t("login.sendCode")
                  : t("login.resetPassword")}
              </Button>
            </DialogFooter>
          </form>
        )}

        {step === "done" ? (
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              {t("login.backToLogin")}
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

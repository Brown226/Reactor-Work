import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"

import { ChangePasswordDialog } from "@/components/change-password-dialog"
import { useAuth } from "@/hooks/use-auth"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { getProfile, type Profile } from "@/lib/profile"
import { DEFAULT_CONSOLE_PATH } from "@/lib/routes"

export function PasswordChangeRequiredPage() {
  const { t } = useTranslation()
  const { user, updateUser, logout } = useAuth()
  const navigate = useNavigate()
  const [profile, setProfile] = useState<Profile | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let cancelled = false
    getProfile()
      .then((result) => {
        if (cancelled) return
        setProfile(result)
        setError("")
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [revision])

  const retry = () => {
    setLoading(true)
    setError("")
    setRevision((value) => value + 1)
  }

  if (loading) {
    return (
      <main className="grid min-h-screen place-items-center p-4">
        <p role="status" className="text-sm text-muted-foreground">
          {t("pages.rolesOps.passwordChange.loading")}
        </p>
      </main>
    )
  }

  if (error || !profile || !user) {
    return (
      <main className="grid min-h-screen place-items-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>{t("pages.rolesOps.passwordChange.title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground" role="alert">
              {error || t("pages.rolesOps.passwordChange.loadFailed")}
            </p>
            <div className="flex gap-2">
              <Button onClick={retry}>{t("statistics.retry")}</Button>
              <Button variant="outline" onClick={() => void logout()}>
                {t("common.logout")}
              </Button>
            </div>
          </CardContent>
        </Card>
      </main>
    )
  }

  if (!profile.has_password) {
    return (
      <main className="grid min-h-screen place-items-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>{t("pages.rolesOps.passwordChange.title")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t("pages.rolesOps.passwordChange.notSet")}
            </p>
            <Button variant="outline" onClick={() => void logout()}>
              {t("common.logout")}
            </Button>
          </CardContent>
        </Card>
      </main>
    )
  }

  return (
    <main className="grid min-h-screen place-items-center bg-muted p-4">
      <ChangePasswordDialog
        csrfToken={profile.csrf_token}
        hasPassword={profile.has_password}
        dismissible={false}
        onSaved={() => {
          updateUser({ ...user, must_change_password: false })
          navigate(
            user.role === "user" ? "/client" : DEFAULT_CONSOLE_PATH,
            { replace: true }
          )
        }}
        onClose={() => undefined}
      />
    </main>
  )
}

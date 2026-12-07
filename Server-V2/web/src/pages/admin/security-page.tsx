import { useTranslation } from "react-i18next"
import { Navigate } from "react-router-dom"

import { DesktopClientPolicyCard } from "@/components/desktop-client-policy-card"
import { NetworkSettingsRow } from "@/components/network-settings-row"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { useAuth } from "@/hooks/use-auth"
import { DEFAULT_CONSOLE_PATH } from "@/lib/routes"

export function SecurityPage() {
  const { user } = useAuth()
  const { t } = useTranslation()
  if (user?.role !== "admin")
    return <Navigate to={DEFAULT_CONSOLE_PATH} replace />

  return (
    <section className="flex flex-1 flex-col gap-4 p-4 pt-0">
      <DesktopClientPolicyCard />
      <Card>
        <CardHeader>
          <CardTitle>{t("pages.security.networkIsolation.title")}</CardTitle>
          <CardDescription>
            {t("pages.security.networkIsolation.description")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <NetworkSettingsRow settingKey="model_network" />
          <NetworkSettingsRow settingKey="mcp" />
        </CardContent>
      </Card>
    </section>
  )
}

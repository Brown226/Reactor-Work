import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from "react"
import { Loading03Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { FileInput } from "@/components/ui/file-input"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { api, ApiError } from "@/lib/api"
import { publishLicenseStatus, type LicenseInfo } from "@/lib/license"
import { cn } from "@/lib/utils"

type MachineCodeResponse = {
  machine_code: string
}

/**
 * 许可模块是上游的可选装配：宿主没有许可支持时，`/license/*` 对管理端和主管端
 * 都固定返回 404（见 backend/internal/app/app.go 的 "A host without license
 * support returns 404 to both console roles"）。开源基线即属此列。
 *
 * 因此 404 不是故障，不能弹「请求失败」——那是把「本部署没有这个能力」误报成
 * 网络/服务异常。这里单独识别出来，交给卡片按「未启用」呈现。
 */
function isLicenseModuleAbsent(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}

function LicenseRow({
  label,
  children,
  valueClassName,
}: {
  label: string
  children: ReactNode
  valueClassName?: string
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,3fr)] items-center gap-4 px-4 py-3 text-sm">
      <dt className="min-w-0 break-words text-foreground">{label}</dt>
      <dd className={cn("min-w-0 break-words text-end", valueClassName)}>
        {children}
      </dd>
    </div>
  )
}

function formatDate(value: number | undefined, locale: string) {
  if (value == null) return "—"
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
    new Date(value * 1000)
  )
  return locale.startsWith("zh")
    ? date.replace(/(\d)([年月日])/g, "$1 $2").replace(/([年月])(\d)/g, "$1 $2")
    : date
}

export function PaidLicenseCard({ className }: { className?: string }) {
  const { i18n, t } = useTranslation()
  const { showToast } = useAppToast()
  const [info, setInfo] = useState<LicenseInfo | null>(null)
  const [machineCode, setMachineCode] = useState("")
  const [file, setFile] = useState<File | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [importing, setImporting] = useState(false)
  // 许可模块未装配时整张卡片降级为说明文案，并隐藏导入入口：
  // 导入会打到同一个 404 端点，留着按钮只会让管理员再撞一次错。
  const [moduleAbsent, setModuleAbsent] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [status, machine] = await Promise.all([
        api<LicenseInfo>("/api/admin/v1/license/status"),
        api<MachineCodeResponse>("/api/admin/v1/license/machine-code"),
      ])
      setInfo(status)
      setMachineCode(machine.machine_code)
      setModuleAbsent(false)
    } catch (error) {
      if (isLicenseModuleAbsent(error)) {
        setModuleAbsent(true)
        return
      }
      showToast({ status: "error", title: (error as Error).message })
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(timer)
  }, [load])

  async function importLicense(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!file) return
    const formElement = event.currentTarget

    setImporting(true)
    try {
      const form = new FormData()
      form.append("file", file)
      const next = await api<LicenseInfo>("/api/admin/v1/license/import", {
        method: "POST",
        body: form,
      })
      setInfo(next)
      publishLicenseStatus(next)
      window.dispatchEvent(new Event("monkeyai-license-changed"))
      setFile(null)
      formElement.reset()
      setImportOpen(false)
      showToast({
        status: "success",
        title: t("pages.license.importSuccess"),
      })
    } catch (error) {
      if (isLicenseModuleAbsent(error)) {
        setModuleAbsent(true)
        setImportOpen(false)
        return
      }
      showToast({ status: "error", title: (error as Error).message })
    } finally {
      setImporting(false)
    }
  }

  const unavailable = info?.state === "invalid"
  const expired = info?.state === "expired"
  const dangerClassName = "text-red-600 dark:text-red-400"

  if (moduleAbsent) {
    return (
      <Card className={className}>
        <CardHeader>
          <CardTitle>{t("pages.license.title")}</CardTitle>
          <CardDescription>{t("pages.license.description")}</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            {t("pages.license.moduleAbsent", {
              defaultValue:
                "当前部署未启用付费授权模块，无需导入授权；如需启用请参考部署文档。",
            })}
          </p>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>{t("pages.license.title")}</CardTitle>
        <CardDescription>{t("pages.license.description")}</CardDescription>
        <CardAction className="flex items-center gap-2">
          <Button
            nativeButton={false}
            render={
              <a
                href="https://baizhi.cloud/consult"
                target="_blank"
                rel="noopener noreferrer"
              />
            }
            variant="outline"
          >
            {t("pages.license.applyForTrial")}
          </Button>
          <Dialog
            open={importOpen}
            onOpenChange={(open) => {
              if (importing && !open) return
              setImportOpen(open)
              if (!open) setFile(null)
            }}
          >
            <DialogTrigger render={<Button type="button" />}>
              {t("pages.license.importAuthorization")}
            </DialogTrigger>
            <DialogContent closeLabel={t("common.close")}>
              <DialogHeader>
                <DialogTitle>{t("pages.license.importTitle")}</DialogTitle>
              </DialogHeader>
              <form
                className="flex min-w-0 flex-col gap-6"
                onSubmit={importLicense}
              >
                <FileInput
                  accept=".lic,application/octet-stream,text/plain"
                  chooseLabel={t("pages.license.chooseFile")}
                  file={file}
                  onChange={setFile}
                />
                <DialogFooter>
                  <Button
                    type="submit"
                    disabled={!file || importing}
                    aria-busy={importing}
                  >
                    {importing && (
                      <HugeiconsIcon
                        icon={Loading03Icon}
                        className="animate-spin motion-reduce:animate-none"
                        data-icon="inline-start"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                    )}
                    {t("pages.license.import")}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </CardAction>
      </CardHeader>
      <CardContent className="gap-6">
        {loading && (
          <p className="text-sm text-muted-foreground">
            {t("pages.license.loading")}
          </p>
        )}
        <dl className="divide-y rounded-lg border">
          {info !== null && info.state !== "missing" && (
            <>
              <LicenseRow
                label={t("pages.license.client")}
                valueClassName={unavailable ? dangerClassName : undefined}
              >
                {unavailable
                  ? t("pages.license.unavailable")
                  : info.client_name || info.client_id || "—"}
              </LicenseRow>
              <LicenseRow
                label={t("pages.license.validityPeriod")}
                valueClassName={
                  unavailable || expired ? dangerClassName : undefined
                }
              >
                {unavailable
                  ? t("pages.license.unavailable")
                  : `${formatDate(info.not_valid_before, i18n.language)} - ${formatDate(info.not_valid_after, i18n.language)}`}
              </LicenseRow>
              <LicenseRow
                label={t("pages.license.seats")}
                valueClassName={unavailable ? dangerClassName : undefined}
              >
                {unavailable
                  ? t("pages.license.unavailable")
                  : info.max_members == null
                    ? "—"
                    : t("pages.license.seatsAllowed", {
                        count: info.max_members,
                      })}
              </LicenseRow>
            </>
          )}
          {info !== null && (
            <>
              <LicenseRow label={t("licenseCapabilities.cloudComputer")}>
                {t(
                  info.state === "valid" && info.allow_cloud_computer === true
                    ? "licenseCapabilities.granted"
                    : "licenseCapabilities.notGranted"
                )}
              </LicenseRow>
              <LicenseRow label={t("licenseCapabilities.customBranding")}>
                {t(
                  info.state === "valid" && info.allow_custom_branding === true
                    ? "licenseCapabilities.granted"
                    : "licenseCapabilities.notGranted"
                )}
              </LicenseRow>
            </>
          )}
          <LicenseRow label={t("pages.license.machineTitle")}>
            <bdi dir="ltr" className="break-all font-mono">
              {machineCode || "—"}
            </bdi>
          </LicenseRow>
        </dl>
      </CardContent>
    </Card>
  )
}

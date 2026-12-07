import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoading } from "@/components/table-loading"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import {
  DESKTOP_APPROVAL_MODES,
  getDesktopPolicy,
  putDesktopPolicy,
  type DesktopApprovalMode,
  type DesktopPolicy,
} from "@/lib/reactor-batch2-api"

type PolicyForm = {
  defaultApprovalMode: DesktopApprovalMode
  commandBlacklist: string
  egressAllowlist: string
  monthlyTokenLimit: string
  alertThresholds: string
  productDocsUrl: string
}

const EMPTY_FORM: PolicyForm = {
  defaultApprovalMode: "build",
  commandBlacklist: "",
  egressAllowlist: "",
  monthlyTokenLimit: "",
  alertThresholds: "80, 100",
  productDocsUrl: "",
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function splitLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function toForm(policy: DesktopPolicy): PolicyForm {
  return {
    defaultApprovalMode: policy.defaultApprovalMode,
    commandBlacklist: policy.commandBlacklist.join("\n"),
    egressAllowlist: policy.egressAllowlist.join("\n"),
    monthlyTokenLimit: policy.quota.monthlyTokenLimit?.toString() ?? "",
    alertThresholds: policy.quota.alertThresholds.join(", "),
    productDocsUrl: policy.productDocsUrl ?? "",
  }
}

function validDocsUrl(value: string): boolean {
  if (!value) return true
  if (value.length > 500) return false
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

export function DesktopPolicyPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }),
    [locale]
  )
  const [policy, setPolicy] = useState<DesktopPolicy | null>(null)
  const [form, setForm] = useState<PolicyForm>({ ...EMPTY_FORM })
  const [revision, setRevision] = useState(0)
  const [response, setResponse] = useState<{
    key: string
    error?: string
  }>()
  const [saving, setSaving] = useState(false)
  const requestKey = String(revision)
  const loading = response?.key !== requestKey
  const loadError = response?.key === requestKey ? (response.error ?? "") : ""

  const applyPolicy = useCallback((next: DesktopPolicy) => {
    setPolicy(next)
    setForm(toForm(next))
  }, [])

  useEffect(() => {
    let cancelled = false
    getDesktopPolicy()
      .then((next) => {
        if (cancelled) return
        applyPolicy(next)
        setResponse({ key: requestKey })
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        const message = messageOf(reason)
        setResponse({ key: requestKey, error: message })
        showToast({ status: "error", title: message })
      })
    return () => {
      cancelled = true
    }
  }, [applyPolicy, requestKey, revision, showToast])

  const modeItems = useMemo(
    () =>
      DESKTOP_APPROVAL_MODES.map((value) => ({
        value,
        label: t(`pages.batch2.desktopPolicy.approvalModes.${value}`),
      })),
    [t]
  )

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const monthlyText = form.monthlyTokenLimit.trim()
    const monthlyTokenLimit = monthlyText === "" ? null : Number(monthlyText)
    if (
      monthlyTokenLimit !== null &&
      (!Number.isInteger(monthlyTokenLimit) || monthlyTokenLimit <= 0)
    ) {
      showToast({
        status: "error",
        title: t("pages.batch2.desktopPolicy.invalidLimit"),
      })
      return
    }

    const rawThresholds = form.alertThresholds
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
    const thresholds = rawThresholds.map(Number)
    if (
      thresholds.some(
        (value) => !Number.isInteger(value) || value < 1 || value > 100
      )
    ) {
      showToast({
        status: "error",
        title: t("pages.batch2.desktopPolicy.invalidThresholds"),
      })
      return
    }

    const productDocsUrl = form.productDocsUrl.trim()
    if (!validDocsUrl(productDocsUrl)) {
      showToast({
        status: "error",
        title: t("pages.batch2.desktopPolicy.invalidDocsUrl"),
      })
      return
    }

    setSaving(true)
    try {
      const saved = await putDesktopPolicy({
        defaultApprovalMode: form.defaultApprovalMode,
        commandBlacklist: splitLines(form.commandBlacklist),
        egressAllowlist: splitLines(form.egressAllowlist),
        quota: {
          monthlyTokenLimit,
          alertThresholds: [...new Set(thresholds)],
        },
        productDocsUrl: productDocsUrl || null,
      })
      const latest =
        saved && (saved.updatedAt || saved.policyVersion)
          ? saved
          : await getDesktopPolicy()
      applyPolicy(latest)
      showToast({
        status: "success",
        title: t("pages.batch2.desktopPolicy.saved"),
      })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <section className="flex flex-1 items-center justify-center p-4">
        <TableLoading />
      </section>
    )
  }

  if (loadError || !policy) {
    return (
      <section className="flex flex-1 flex-col items-center justify-center gap-3 p-4">
        <p role="alert" className="text-sm text-destructive">
          {t("pages.batch2.desktopPolicy.loadFailed", {
            error: loadError,
          })}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => setRevision((value) => value + 1)}
        >
          {t("pages.batch2.desktopPolicy.retry")}
        </Button>
      </section>
    )
  }

  return (
    <section className="flex flex-1 flex-col gap-4 p-4 pt-px">
      <Card className="max-w-4xl">
        <CardHeader className="border-b">
          <CardTitle>{t("pages.batch2.desktopPolicy.title")}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {t("pages.batch2.desktopPolicy.description")}
          </p>
        </CardHeader>
        <CardContent className="gap-6">
          <form className="flex flex-col gap-6" onSubmit={save}>
            {/* 2026-12-07：审批模式后端只存储、桌面端不读取（用户档位优先），
                收进警告区并标注“未生效”，避免管理员误以为它干预用户档位。
                命令黑名单与出网白名单确有强制点，不在此区。 */}
            <section
              aria-label={t("pages.batch2.desktopPolicy.notEffectiveTitle")}
              className="flex flex-col gap-5 rounded-lg border border-amber-500/40 bg-amber-500/5 p-4"
            >
              <div className="space-y-1">
                <h3 className="flex items-center gap-2 text-sm font-medium">
                  <Badge variant="outline" className="border-amber-500/60">
                    {t("pages.batch2.desktopPolicy.notEffectiveBadge")}
                  </Badge>
                  {t("pages.batch2.desktopPolicy.notEffectiveTitle")}
                </h3>
                <p className="text-xs text-muted-foreground">
                  {t("pages.batch2.desktopPolicy.notEffectiveHint")}
                </p>
              </div>

              <Field>
                <FieldLabel htmlFor="desktop-policy-mode">
                  {t("pages.batch2.desktopPolicy.defaultApprovalMode")}
                </FieldLabel>
                <Select
                  items={modeItems}
                  value={form.defaultApprovalMode}
                  onValueChange={(value) => {
                    if (value) {
                      setForm({
                        ...form,
                        defaultApprovalMode: value as DesktopApprovalMode,
                      })
                    }
                  }}
                >
                  <SelectTrigger
                    id="desktop-policy-mode"
                    className="w-full max-w-md"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {modeItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <FieldDescription>
                  {t(
                    `pages.batch2.desktopPolicy.approvalModeDescriptions.${form.defaultApprovalMode}`
                  )}
                </FieldDescription>
              </Field>
            </section>

            <FieldGroup className="gap-5">
              <Field>
                <FieldLabel htmlFor="desktop-policy-command-blacklist">
                  {t("pages.batch2.desktopPolicy.commandBlacklist")}
                </FieldLabel>
                <Textarea
                  id="desktop-policy-command-blacklist"
                  className="min-h-28 font-mono"
                  value={form.commandBlacklist}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      commandBlacklist: event.target.value,
                    })
                  }
                />
                <FieldDescription>
                  {t("pages.batch2.desktopPolicy.commandBlacklistHint")}
                </FieldDescription>
              </Field>

              <Field>
                <FieldLabel htmlFor="desktop-policy-egress-allowlist">
                  {t("pages.batch2.desktopPolicy.egressAllowlist")}
                </FieldLabel>
                <Textarea
                  id="desktop-policy-egress-allowlist"
                  className="min-h-28 font-mono"
                  value={form.egressAllowlist}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      egressAllowlist: event.target.value,
                    })
                  }
                />
                <FieldDescription>
                  {t("pages.batch2.desktopPolicy.egressAllowlistHint")}
                </FieldDescription>
              </Field>
            </FieldGroup>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="desktop-policy-monthly-limit">
                  {t("pages.batch2.desktopPolicy.monthlyTokenLimit")}
                </FieldLabel>
                <Input
                  id="desktop-policy-monthly-limit"
                  type="number"
                  min={1}
                  step={1}
                  value={form.monthlyTokenLimit}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      monthlyTokenLimit: event.target.value,
                    })
                  }
                />
                <FieldDescription>
                  {t("pages.batch2.desktopPolicy.monthlyTokenLimitHint")}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="desktop-policy-alert-thresholds">
                  {t("pages.batch2.desktopPolicy.alertThresholds")}
                </FieldLabel>
                <Input
                  id="desktop-policy-alert-thresholds"
                  value={form.alertThresholds}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      alertThresholds: event.target.value,
                    })
                  }
                />
                <FieldDescription>
                  {t("pages.batch2.desktopPolicy.alertThresholdsHint")}
                </FieldDescription>
              </Field>
            </div>

            <Field>
              <FieldLabel htmlFor="desktop-policy-docs-url">
                {t("pages.batch2.desktopPolicy.productDocsUrl")}
              </FieldLabel>
              <Input
                id="desktop-policy-docs-url"
                type="url"
                value={form.productDocsUrl}
                placeholder="https://example.com/docs"
                onChange={(event) =>
                  setForm({
                    ...form,
                    productDocsUrl: event.target.value,
                  })
                }
              />
              <FieldDescription>
                {t("pages.batch2.desktopPolicy.productDocsUrlHint")}
              </FieldDescription>
            </Field>

            <div className="flex justify-end">
              <Button type="submit" loading={saving}>
                {t("pages.batch2.desktopPolicy.save")}
              </Button>
            </div>
          </form>

          <div className="rounded-lg border bg-muted/30 p-4">
            <dl className="grid gap-4 sm:grid-cols-3">
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("pages.batch2.desktopPolicy.updatedAt")}
                </dt>
                <dd className="mt-1 text-sm">
                  {policy.updatedAt
                    ? dateFormatter.format(new Date(policy.updatedAt))
                    : t("pages.batch2.desktopPolicy.notProvided")}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("pages.batch2.desktopPolicy.updatedBy")}
                </dt>
                <dd className="mt-1 break-all text-sm">
                  {policy.updatedBy ||
                    t("pages.batch2.desktopPolicy.notProvided")}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">
                  {t("pages.batch2.desktopPolicy.policyVersion")}
                </dt>
                <dd className="mt-1 break-all font-mono text-xs">
                  {policy.policyVersion ||
                    t("pages.batch2.desktopPolicy.notProvided")}
                </dd>
              </div>
            </dl>
            {policy.allowedInterfaceModes.length > 0 && (
              <div className="mt-4 border-t pt-4">
                <p className="text-xs text-muted-foreground">
                  {t("pages.batch2.desktopPolicy.allowedInterfaceModes")}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {policy.allowedInterfaceModes.map((mode) => (
                    <Badge key={mode} variant="outline">
                      {mode}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </section>
  )
}

import { useEffect, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  getDesktopPolicy,
  putDesktopPolicy,
  type DesktopPolicy,
} from "@/lib/reactor-batch2-api"

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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

export function ProductDocsCard({ className }: { className?: string }) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [policy, setPolicy] = useState<DesktopPolicy | null>(null)
  const [value, setValue] = useState("")
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    let cancelled = false
    getDesktopPolicy()
      .then((next) => {
        if (cancelled) return
        setPolicy(next)
        setValue(next.productDocsUrl ?? "")
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(messageOf(reason))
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
    setRevision((current) => current + 1)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!policy || saving) return
    const productDocsUrl = value.trim()
    if (!validDocsUrl(productDocsUrl)) {
      showToast({
        status: "error",
        title: t("pages.security.desktopPolicy.invalidDocsUrl"),
      })
      return
    }
    setSaving(true)
    try {
      const saved = await putDesktopPolicy({
        defaultApprovalMode: policy.defaultApprovalMode,
        commandBlacklist: policy.commandBlacklist,
        // 出网白名单已下线：保存时保持清空，避免在其它页面保存时被悄悄恢复。
        egressAllowlist: [],
        quota: policy.quota,
        productDocsUrl: productDocsUrl || null,
      })
      setPolicy(saved ?? { ...policy, productDocsUrl: productDocsUrl || null })
      showToast({
        status: "success",
        title: t("pages.security.desktopPolicy.saved"),
      })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>{t("pages.security.desktopPolicy.productDocsUrl")}</CardTitle>
        <CardDescription>
          {t("pages.security.desktopPolicy.productDocsUrlHint")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <p className="text-sm text-muted-foreground">
            {t("pages.security.desktopPolicy.loading")}
          </p>
        ) : error ? (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-destructive">
              {t("pages.security.desktopPolicy.loadFailed", { error })}
            </p>
            <Button type="button" variant="outline" onClick={retry}>
              {t("pages.security.desktopPolicy.retry")}
            </Button>
          </div>
        ) : (
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <Field>
              <FieldLabel htmlFor="product-docs-url">
                {t("pages.security.desktopPolicy.productDocsUrl")}
              </FieldLabel>
              <Input
                id="product-docs-url"
                type="url"
                value={value}
                placeholder="https://example.com/docs"
                onChange={(event) => setValue(event.target.value)}
              />
              <FieldDescription>
                {t("pages.security.desktopPolicy.productDocsUrlHint")}
              </FieldDescription>
            </Field>
            <div className="flex justify-end">
              <Button type="submit" loading={saving}>
                {t("pages.security.desktopPolicy.save")}
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  )
}

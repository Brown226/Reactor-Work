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
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Textarea } from "@/components/ui/textarea"
import {
  getDesktopPolicy,
  putDesktopPolicy,
  type DesktopPolicy,
} from "@/lib/reactor-batch2-api"

type PolicyForm = {
  commandBlacklist: string
}

const EMPTY_FORM: PolicyForm = {
  commandBlacklist: "",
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
    commandBlacklist: policy.commandBlacklist.join("\n"),
  }
}

export function DesktopClientPolicyCard() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [policy, setPolicy] = useState<DesktopPolicy | null>(null)
  const [form, setForm] = useState<PolicyForm>({ ...EMPTY_FORM })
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
        setForm(toForm(next))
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
    setRevision((value) => value + 1)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!policy || saving) return
    setSaving(true)
    try {
      const saved = await putDesktopPolicy({
        defaultApprovalMode: policy.defaultApprovalMode,
        commandBlacklist: splitLines(form.commandBlacklist),
        // 出网白名单已下线：保存时清空旧配置，端侧判定逻辑保留但不再生效。
        egressAllowlist: [],
        quota: policy.quota,
        // 产品文档地址已移到「其他」页维护，这里保存时保持原值。
        productDocsUrl: policy.productDocsUrl,
      })
      const latest =
        saved && (saved.updatedAt || saved.policyVersion)
          ? saved
          : await getDesktopPolicy()
      setPolicy(latest)
      setForm(toForm(latest))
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
    <Card>
      <CardHeader>
        <CardTitle>{t("pages.security.desktopPolicy.title")}</CardTitle>
        <CardDescription>
          {t("pages.security.desktopPolicy.description")}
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
          <form className="flex flex-col gap-5" onSubmit={submit}>
            <FieldGroup className="gap-5">
              <Field>
                <FieldLabel htmlFor="desktop-command-blacklist">
                  {t("pages.security.desktopPolicy.commandBlacklist")}
                </FieldLabel>
                <Textarea
                  id="desktop-command-blacklist"
                  className="min-h-24 font-mono"
                  value={form.commandBlacklist}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      commandBlacklist: event.target.value,
                    })
                  }
                />
                <FieldDescription>
                  {t("pages.security.desktopPolicy.commandBlacklistHint")}
                </FieldDescription>
              </Field>
            </FieldGroup>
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

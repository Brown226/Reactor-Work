import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoading } from "@/components/table-loading"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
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
  interfaceModeApi,
  type InterfaceModePolicy,
  type InterfaceModeScopeKind,
} from "@/lib/reactor-governance-api"

const SCOPES: InterfaceModeScopeKind[] = [
  "off",
  "all",
  "role",
  "group",
  "user",
]
const ROLES = ["admin", "user", "group_admin"] as const

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function splitIDs(value: string): string[] {
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function currentPolicyLabel(
  policy: InterfaceModePolicy,
  t: (key: string, options?: Record<string, unknown>) => string
) {
  if (policy.scopeKind === "off") {
    return t("pages.governance.interfaceMode.currentOff")
  }
  if (policy.scopeKind === "all") {
    return t("pages.governance.interfaceMode.currentAll")
  }
  if (policy.scopeKind === "role") {
    return t("pages.governance.interfaceMode.currentRoles", {
      value: policy.roles
        .map((role) =>
          t(`pages.governance.interfaceMode.roleOptions.${role}`, {
            defaultValue: role,
          })
        )
        .join(", "),
    })
  }
  if (policy.scopeKind === "group") {
    return t("pages.governance.interfaceMode.currentGroups", {
      count: policy.groupIds.length,
    })
  }
  return t("pages.governance.interfaceMode.currentUsers", {
    count: policy.uids.length,
  })
}

export function InterfaceModePage() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [policy, setPolicy] = useState<InterfaceModePolicy | null>(null)
  const [scopeKind, setScopeKind] =
    useState<InterfaceModeScopeKind>("off")
  const [roles, setRoles] = useState<string[]>([])
  const [groupIDs, setGroupIDs] = useState("")
  const [uids, setUIDs] = useState("")
  const [revision, setRevision] = useState(0)
  const [response, setResponse] = useState<{
    key: string
    error?: string
  }>()
  const [saving, setSaving] = useState(false)
  const requestKey = String(revision)
  const loading = response?.key !== requestKey
  const loadError =
    response?.key === requestKey ? (response.error ?? "") : ""

  const applyPolicy = useCallback((next: InterfaceModePolicy) => {
    setPolicy(next)
    setScopeKind(next.scopeKind)
    setRoles(next.roles)
    setGroupIDs(next.groupIds.join(", "))
    setUIDs(next.uids.join(", "))
  }, [])

  useEffect(() => {
    let cancelled = false
    interfaceModeApi
      .getPolicy()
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

  const scopeItems = useMemo(
    () =>
      SCOPES.map((value) => ({
        value,
        label: t(`pages.governance.interfaceMode.scopes.${value}`),
      })),
    [t]
  )

  const save = async () => {
    const groupIds = splitIDs(groupIDs)
    const scopeUIDs = splitIDs(uids)
    if (scopeKind === "role" && roles.length === 0) {
      showToast({
        status: "error",
        title: t("pages.governance.interfaceMode.emptyScope"),
      })
      return
    }
    if (scopeKind === "group" && groupIds.length === 0) {
      showToast({
        status: "error",
        title: t("pages.governance.interfaceMode.emptyScope"),
      })
      return
    }
    if (scopeKind === "user" && scopeUIDs.length === 0) {
      showToast({
        status: "error",
        title: t("pages.governance.interfaceMode.emptyScope"),
      })
      return
    }
    setSaving(true)
    try {
      const next = await interfaceModeApi.putPolicy({
        scopeKind,
        roles: scopeKind === "role" ? roles : [],
        groupIds: scopeKind === "group" ? groupIds : [],
        uids: scopeKind === "user" ? scopeUIDs : [],
        updatedAt: null,
        updatedBy: null,
      })
      applyPolicy(next)
      showToast({
        status: "success",
        title: t("pages.governance.interfaceMode.saved"),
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
          {t("pages.governance.common.loadFailed", { error: loadError })}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => setRevision((value) => value + 1)}
        >
          {t("pages.governance.common.retry")}
        </Button>
      </section>
    )
  }

  return (
    <section className="flex flex-1 flex-col gap-4 p-4 pt-px">
      <Card className="max-w-4xl">
        <CardHeader className="border-b">
          <CardTitle>{t("pages.governance.interfaceMode.title")}</CardTitle>
          <Badge variant="outline" className="w-fit">
            {t("pages.governance.interfaceMode.adminAlways")}
          </Badge>
        </CardHeader>
        <CardContent className="gap-6">
          <Field>
            <FieldLabel htmlFor="interface-mode-scope">
              {t("pages.governance.interfaceMode.scope")}
            </FieldLabel>
            <Select
              items={scopeItems}
              value={scopeKind}
              onValueChange={(value) => {
                if (value)
                  setScopeKind(value as InterfaceModeScopeKind)
              }}
            >
              <SelectTrigger
                id="interface-mode-scope"
                className="w-full"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {scopeItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <p className="text-sm text-muted-foreground">
              {t(
                `pages.governance.interfaceMode.scopeDescriptions.${scopeKind}`
              )}
            </p>
          </Field>

          {scopeKind === "role" && (
            <FieldGroup>
              <Field>
                <FieldLabel>
                  {t("pages.governance.interfaceMode.roles")}
                </FieldLabel>
                <div className="flex flex-wrap gap-4">
                  {ROLES.map((role) => (
                    <label
                      key={role}
                      className="flex items-center gap-2 text-sm"
                    >
                      <Checkbox
                        checked={roles.includes(role)}
                        onCheckedChange={(checked) =>
                          setRoles((current) =>
                            checked
                              ? [...new Set([...current, role])]
                              : current.filter((entry) => entry !== role)
                          )
                        }
                      />
                      {t(
                        `pages.governance.interfaceMode.roleOptions.${role}`
                      )}
                    </label>
                  ))}
                </div>
              </Field>
            </FieldGroup>
          )}

          {scopeKind === "group" && (
            <Field>
              <FieldLabel htmlFor="interface-mode-groups">
                {t("pages.governance.interfaceMode.groupIds")}
              </FieldLabel>
              <Textarea
                id="interface-mode-groups"
                value={groupIDs}
                onChange={(event) => setGroupIDs(event.target.value)}
                placeholder={t(
                  "pages.governance.interfaceMode.groupPlaceholder"
                )}
              />
              <p className="text-sm text-muted-foreground">
                {t("pages.governance.interfaceMode.uuidHint")}
              </p>
            </Field>
          )}

          {scopeKind === "user" && (
            <Field>
              <FieldLabel htmlFor="interface-mode-users">
                {t("pages.governance.interfaceMode.uids")}
              </FieldLabel>
              <Textarea
                id="interface-mode-users"
                value={uids}
                onChange={(event) => setUIDs(event.target.value)}
                placeholder={t(
                  "pages.governance.interfaceMode.userPlaceholder"
                )}
              />
              <p className="text-sm text-muted-foreground">
                {t("pages.governance.interfaceMode.uuidHint")}
              </p>
            </Field>
          )}

          <div className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
            <p>{t("pages.governance.interfaceMode.current")}</p>
            <p className="mt-1 text-foreground">
              {currentPolicyLabel(policy, t)}
            </p>
          </div>

          <div className="flex justify-end">
            <Button
              type="button"
              loading={saving}
              onClick={() => void save()}
            >
              {t("pages.governance.common.save")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </section>
  )
}

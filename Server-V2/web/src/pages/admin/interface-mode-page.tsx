import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import {
  GroupSelect,
  type GroupSelectOption,
  type GroupSelectUser,
} from "@/components/group-select"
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
import { useSubjects } from "@/lib/resources"
import type { AuthorizationGroupNode } from "@/lib/authorization-groups"
import {
  interfaceModeApi,
  type InterfaceModeAudience,
  type InterfaceModePolicy,
  type InterfaceModeScopeKind,
} from "@/lib/reactor-governance-api"

const SCOPES: InterfaceModeScopeKind[] = ["off", "all", "role", "group", "user"]
const ROLES = ["admin", "user", "group_admin"] as const

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function flattenGroupOptions(
  nodes: AuthorizationGroupNode[],
  parentId: string | null = null
): GroupSelectOption[] {
  return nodes.flatMap((node) => [
    { id: node.value, name: node.labelKey, parentId },
    ...flattenGroupOptions(node.children ?? [], node.value),
  ])
}

function currentPolicyLabel(
  audience: InterfaceModeAudience,
  t: (key: string, options?: Record<string, unknown>) => string
) {
  if (audience.scopeKind === "off") {
    return t("pages.governance.interfaceMode.currentOff")
  }
  if (audience.scopeKind === "all") {
    return t("pages.governance.interfaceMode.currentAll")
  }
  if (audience.scopeKind === "role") {
    return t("pages.governance.interfaceMode.currentRoles", {
      value: audience.roles
        .map((role) =>
          t(`pages.governance.interfaceMode.roleOptions.${role}`, {
            defaultValue: role,
          })
        )
        .join(", "),
    })
  }
  if (audience.scopeKind === "group") {
    return t("pages.governance.interfaceMode.currentGroups", {
      count: audience.groupIds.length,
    })
  }
  return t("pages.governance.interfaceMode.currentUsers", {
    count: audience.uids.length,
  })
}

type ScopeEditorProps = {
  idPrefix: string
  /** 范围说明文案前缀：编程界面与电脑控制各用各的措辞。 */
  descriptionPrefix: string
  value: InterfaceModeAudience
  onChange: (next: InterfaceModeAudience) => void
  groupOptions: GroupSelectOption[]
  memberOptions: GroupSelectUser[]
}

/** 受众编辑器：授权范围 + 角色/分组/用户选择。界面模式与电脑控制共用。 */
function ScopeEditor({
  idPrefix,
  descriptionPrefix,
  value,
  onChange,
  groupOptions,
  memberOptions,
}: ScopeEditorProps) {
  const { t, i18n } = useTranslation()
  const scopeItems = useMemo(
    () =>
      SCOPES.map((item) => ({
        value: item,
        label: t(`pages.governance.interfaceMode.scopes.${item}`),
      })),
    [t]
  )
  return (
    <>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-scope`}>
          {t("pages.governance.interfaceMode.scope")}
        </FieldLabel>
        <Select
          items={scopeItems}
          value={value.scopeKind}
          onValueChange={(next) => {
            if (next)
              onChange({ ...value, scopeKind: next as InterfaceModeScopeKind })
          }}
        >
          <SelectTrigger id={`${idPrefix}-scope`} className="w-full">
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
          {t(`${descriptionPrefix}.${value.scopeKind}`)}
        </p>
      </Field>

      {value.scopeKind === "role" && (
        <FieldGroup>
          <Field>
            <FieldLabel>{t("pages.governance.interfaceMode.roles")}</FieldLabel>
            <div className="flex flex-wrap gap-4">
              {ROLES.map((role) => (
                <label key={role} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={value.roles.includes(role)}
                    onCheckedChange={(checked) =>
                      onChange({
                        ...value,
                        roles: checked
                          ? [...new Set([...value.roles, role])]
                          : value.roles.filter((entry) => entry !== role),
                      })
                    }
                  />
                  {t(`pages.governance.interfaceMode.roleOptions.${role}`)}
                </label>
              ))}
            </div>
          </Field>
        </FieldGroup>
      )}

      {value.scopeKind === "group" && (
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-groups`}>
            {t("pages.governance.interfaceMode.groupIds")}
          </FieldLabel>
          <GroupSelect
            id={`${idPrefix}-groups`}
            options={groupOptions}
            users={memberOptions}
            value={{ groupIds: value.groupIds, userIds: [] }}
            onValueChange={(next) =>
              onChange({ ...value, groupIds: [...next.groupIds] })
            }
            label={t("pages.governance.interfaceMode.groupIds")}
            placeholder={t("pages.models.authorizationPlaceholder")}
            emptyText={t("pages.models.noMatchingAuthorization")}
            locale={i18n.resolvedLanguage ?? i18n.language}
            multiple
            selectionMode="groups"
            searchable
            searchPlaceholder={t("pages.models.searchAuthorization")}
            noResultsText={t("pages.models.noMatchingAuthorization")}
          />
        </Field>
      )}

      {value.scopeKind === "user" && (
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-users`}>
            {t("pages.governance.interfaceMode.uids")}
          </FieldLabel>
          <GroupSelect
            id={`${idPrefix}-users`}
            options={groupOptions}
            users={memberOptions}
            value={{ groupIds: [], userIds: value.uids }}
            onValueChange={(next) =>
              onChange({ ...value, uids: [...next.userIds] })
            }
            label={t("pages.governance.interfaceMode.uids")}
            placeholder={t("pages.models.authorizationPlaceholder")}
            emptyText={t("pages.models.noMatchingAuthorization")}
            locale={i18n.resolvedLanguage ?? i18n.language}
            multiple
            selectionMode="users"
            searchable
            searchPlaceholder={t("pages.models.searchAuthorization")}
            noResultsText={t("pages.models.noMatchingAuthorization")}
          />
        </Field>
      )}
    </>
  )
}

function isValidScope(audience: InterfaceModeAudience): boolean {
  if (audience.scopeKind === "role") return audience.roles.length > 0
  if (audience.scopeKind === "group") return audience.groupIds.length > 0
  if (audience.scopeKind === "user") return audience.uids.length > 0
  return true
}

export function InterfaceModePage() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const subjects = useSubjects()
  const [policy, setPolicy] = useState<InterfaceModePolicy | null>(null)
  const [audience, setAudience] = useState<InterfaceModeAudience>({
    scopeKind: "off",
    roles: [],
    groupIds: [],
    uids: [],
  })
  const [cuaAudience, setCuaAudience] = useState<InterfaceModeAudience>({
    scopeKind: "off",
    roles: [],
    groupIds: [],
    uids: [],
  })
  const [revision, setRevision] = useState(0)
  const [response, setResponse] = useState<{
    key: string
    error?: string
  }>()
  const [saving, setSaving] = useState(false)
  const requestKey = String(revision)
  const loading = response?.key !== requestKey
  const loadError = response?.key === requestKey ? (response.error ?? "") : ""

  const groupOptions = useMemo(
    () => flattenGroupOptions(subjects.groups),
    [subjects.groups]
  )
  const memberOptions = useMemo<GroupSelectUser[]>(
    () =>
      subjects.members.map((member) => ({
        id: member.id,
        name: member.name,
        email: member.email,
        groupIds: member.groupId ? [member.groupId] : [],
      })),
    [subjects.members]
  )

  const applyPolicy = useCallback((next: InterfaceModePolicy) => {
    setPolicy(next)
    setAudience({
      scopeKind: next.scopeKind,
      roles: next.roles,
      groupIds: next.groupIds,
      uids: next.uids,
    })
    setCuaAudience(next.computerUse)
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

  const save = async () => {
    if (!isValidScope(audience) || !isValidScope(cuaAudience)) {
      showToast({
        status: "error",
        title: t("pages.governance.interfaceMode.emptyScope"),
      })
      return
    }
    setSaving(true)
    try {
      const next = await interfaceModeApi.putPolicy({
        scopeKind: audience.scopeKind,
        roles: audience.scopeKind === "role" ? audience.roles : [],
        groupIds: audience.scopeKind === "group" ? audience.groupIds : [],
        uids: audience.scopeKind === "user" ? audience.uids : [],
        computerUse: cuaAudience,
        updatedAt: null,
        updatedBy: null,
      })
      applyPolicy(next)
      showToast({
        status: "success",
        title: t("pages.governance.interfaceMode.savedAll"),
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
          <ScopeEditor
            idPrefix="interface-mode"
            descriptionPrefix="pages.governance.interfaceMode.scopeDescriptions"
            value={audience}
            onChange={setAudience}
            groupOptions={groupOptions}
            memberOptions={memberOptions}
          />
          <div className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
            <p>{t("pages.governance.interfaceMode.current")}</p>
            <p className="mt-1 text-foreground">
              {currentPolicyLabel(policy, t)}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="max-w-4xl">
        <CardHeader className="border-b">
          <CardTitle>
            {t("pages.governance.interfaceMode.computerUse.title")}
          </CardTitle>
          <Badge variant="outline" className="w-fit">
            {t("pages.governance.interfaceMode.computerUse.adminAlways")}
          </Badge>
        </CardHeader>
        <CardContent className="gap-6">
          <p className="text-sm text-muted-foreground">
            {t("pages.governance.interfaceMode.computerUse.description")}
          </p>
          <ScopeEditor
            idPrefix="computer-use"
            descriptionPrefix="pages.governance.interfaceMode.computerUse.scopeDescriptions"
            value={cuaAudience}
            onChange={setCuaAudience}
            groupOptions={groupOptions}
            memberOptions={memberOptions}
          />
          <div className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
            <p>{t("pages.governance.interfaceMode.current")}</p>
            <p className="mt-1 text-foreground">
              {currentPolicyLabel(policy.computerUse, t)}
            </p>
          </div>
        </CardContent>
      </Card>

      <div className="flex max-w-4xl justify-end">
        <Button type="button" loading={saving} onClick={() => void save()}>
          {t("pages.governance.common.save")}
        </Button>
      </div>
    </section>
  )
}

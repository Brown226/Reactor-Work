import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Code2, Globe, Monitor, ShieldCheck } from "lucide-react"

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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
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

/** 四个策略页签。顺序按「影响面从大到小」排：开发者 > 电脑控制 > 浏览器 > Web 登录。 */
const POLICY_TABS = ["developer", "computerUse", "browserUse", "webAccess"] as const
type PolicyTab = (typeof POLICY_TABS)[number]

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

/**
 * Web 登录受众的当前值文案。
 *
 * off 在这里表示「不限制」而不是「不开放」——与界面模式/电脑控制相反，
 * 直接复用 currentPolicyLabel 会把它显示成「不开放（管理员除外）」，与事实相反。
 */
function currentWebAccessLabel(
  audience: InterfaceModeAudience,
  t: (key: string, options?: Record<string, unknown>) => string
): string {
  if (audience.scopeKind === "off") {
    return t("pages.governance.interfaceMode.webAccess.currentUnrestricted")
  }
  return currentPolicyLabel(audience, t)
}

type ScopeEditorProps = {
  idPrefix: string
  /** 范围说明文案前缀：每个策略各用各的措辞。 */
  descriptionPrefix: string
  value: InterfaceModeAudience
  onChange: (next: InterfaceModeAudience) => void
  groupOptions: GroupSelectOption[]
  memberOptions: GroupSelectUser[]
}

/** 受众编辑器：授权范围 + 角色/分组/用户选择。四个策略共用。 */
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
  const [browserAudience, setBrowserAudience] = useState<InterfaceModeAudience>({
    scopeKind: "off",
    roles: [],
    groupIds: [],
    uids: [],
  })
  // Web 登录受众：off = 不限制（所有企业账号可登录），与上面三张卡的 off 语义相反。
  const [webAudience, setWebAudience] = useState<InterfaceModeAudience>({
    scopeKind: "off",
    roles: [],
    groupIds: [],
    uids: [],
  })
  const [activeTab, setActiveTab] = useState<PolicyTab>("developer")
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
    setBrowserAudience(next.browserUse)
    setWebAudience(next.webAccess)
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
    if (
      !isValidScope(audience) ||
      !isValidScope(cuaAudience) ||
      !isValidScope(browserAudience) ||
      !isValidScope(webAudience)
    ) {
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
        browserUse: browserAudience,
        webAccess: webAudience,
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

  // 页签元数据：标题、图标、当前生效值。四个策略共用同一张卡片，页签一屏看全。
  const tabMeta: Record<
    PolicyTab,
    {
      icon: typeof Code2
      titleKey: string
      descriptionKey: string
      adminAlwaysKey: string
      idPrefix: string
      scopePrefix: string
      value: InterfaceModeAudience
      setValue: (next: InterfaceModeAudience) => void
      currentLabel: string
    }
  > = {
    developer: {
      icon: Code2,
      titleKey: "pages.governance.interfaceMode.title",
      descriptionKey: "pages.governance.interfaceMode.description",
      adminAlwaysKey: "pages.governance.interfaceMode.adminAlways",
      idPrefix: "interface-mode",
      scopePrefix: "pages.governance.interfaceMode.scopeDescriptions",
      value: audience,
      setValue: setAudience,
      currentLabel: currentPolicyLabel(policy, t),
    },
    computerUse: {
      icon: Monitor,
      titleKey: "pages.governance.interfaceMode.computerUse.title",
      descriptionKey:
        "pages.governance.interfaceMode.computerUse.description",
      adminAlwaysKey:
        "pages.governance.interfaceMode.computerUse.adminAlways",
      idPrefix: "computer-use",
      scopePrefix:
        "pages.governance.interfaceMode.computerUse.scopeDescriptions",
      value: cuaAudience,
      setValue: setCuaAudience,
      currentLabel: currentPolicyLabel(policy.computerUse, t),
    },
    browserUse: {
      icon: Globe,
      titleKey: "pages.governance.interfaceMode.browserUse.title",
      descriptionKey:
        "pages.governance.interfaceMode.browserUse.description",
      adminAlwaysKey: "pages.governance.interfaceMode.browserUse.adminAlways",
      idPrefix: "browser-use",
      scopePrefix:
        "pages.governance.interfaceMode.browserUse.scopeDescriptions",
      value: browserAudience,
      setValue: setBrowserAudience,
      currentLabel: currentPolicyLabel(policy.browserUse, t),
    },
    webAccess: {
      icon: ShieldCheck,
      titleKey: "pages.governance.interfaceMode.webAccess.title",
      descriptionKey:
        "pages.governance.interfaceMode.webAccess.description",
      adminAlwaysKey: "pages.governance.interfaceMode.webAccess.adminAlways",
      idPrefix: "web-access",
      scopePrefix:
        "pages.governance.interfaceMode.webAccess.scopeDescriptions",
      value: webAudience,
      setValue: setWebAudience,
      currentLabel: currentWebAccessLabel(policy.webAccess, t),
    },
  }

  return (
    <section className="flex flex-1 flex-col gap-4 p-4 pt-px">
      {/* 卡片撑满可用高度。左右两栏：左编辑当前策略，右总览四类策略的当前值——
          只有一栏时右半屏空着，切页签也看不到别的策略是什么状态。 */}
      <Card className="flex flex-1 flex-col">
        <CardHeader className="shrink-0 border-b">
          <CardTitle>{t("pages.governance.interfaceMode.pageTitle")}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {t("pages.governance.interfaceMode.pageDescription")}
          </p>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-4">
          <Tabs
            className="flex flex-1 flex-col"
            value={activeTab}
            onValueChange={(value) => setActiveTab(value as PolicyTab)}
          >
            {/* 页签只放图标+标题：状态在下方「当前生效策略」里，页签内再放一份会挤压标题。 */}
            <TabsList className="w-full shrink-0">
              {POLICY_TABS.map((tab) => {
                const meta = tabMeta[tab]
                const Icon = meta.icon
                return (
                  <TabsTrigger
                    key={tab}
                    value={tab}
                    className="min-w-0 gap-2 px-4"
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="truncate">{t(meta.titleKey)}</span>
                  </TabsTrigger>
                )
              })}
            </TabsList>

            {POLICY_TABS.map((tab) => {
              const meta = tabMeta[tab]
              const Icon = meta.icon
              return (
                <TabsContent
                  key={tab}
                  value={tab}
                  className="min-h-[20rem] flex-1 pt-5"
                >
                  {/* 左栏只放表单，右栏是这项能力「控制什么」的说明面板。
                      说明文字留在左栏会和表单抢视线，也不该和下拉框挤同一列。 */}
                  <div className="grid gap-8 lg:grid-cols-[minmax(0,36rem)_minmax(0,1fr)]">
                    <div className="flex flex-col gap-5">
                      <ScopeEditor
                        idPrefix={meta.idPrefix}
                        descriptionPrefix={meta.scopePrefix}
                        value={meta.value}
                        onChange={meta.setValue}
                        groupOptions={groupOptions}
                        memberOptions={memberOptions}
                      />
                    </div>

                    <aside className="flex flex-col gap-4 rounded-lg border bg-muted/30 p-4">
                      <div className="flex items-start gap-3">
                        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <div className="flex flex-col gap-1">
                          <h3 className="text-sm font-medium">
                            {t(meta.titleKey)}
                          </h3>
                          <p className="text-sm leading-relaxed text-muted-foreground">
                            {t(meta.descriptionKey)}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-col gap-1 border-t pt-3">
                        <span className="text-sm text-muted-foreground">
                          {t("pages.governance.interfaceMode.current")}
                        </span>
                        <span className="text-sm font-medium">
                          {meta.currentLabel}
                        </span>
                      </div>
                      <Badge variant="outline" className="w-fit font-normal">
                        {t(meta.adminAlwaysKey)}
                      </Badge>
                    </aside>
                  </div>
                </TabsContent>
              )
            })}
          </Tabs>

          {/* 一次提交四份策略，按钮写明「保存全部」，避免误以为只存当前页签。 */}
          <div className="flex shrink-0 items-center justify-end gap-3 border-t pt-4">
            <span className="text-sm text-muted-foreground">
              {t("pages.governance.interfaceMode.saveAllHint")}
            </span>
            <Button type="button" loading={saving} onClick={() => void save()}>
              {t("pages.governance.interfaceMode.saveAll")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </section>
  )
}

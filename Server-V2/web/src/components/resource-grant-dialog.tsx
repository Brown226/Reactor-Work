import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { AuthorizationSelect } from "@/components/authorization-select"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  grantScopeKind,
  grantsForScope,
  savePackageGrants,
  selection,
  useSubjects,
  type GrantScopeKind,
  type ResourceRow,
} from "@/lib/resources"
import type {
  AuthorizationGroupNode,
  AuthorizationSelection,
} from "@/lib/authorization-groups"

/** 技能 / 专家 / 连接器三类资源的授权编辑弹窗。 */
export type GrantResourceKind = "skill" | "expert" | "connector"

const SCOPES: GrantScopeKind[] = ["off", "all", "role", "group", "user"]
const ROLES = ["admin", "user", "group_admin"] as const
type GrantRole = (typeof ROLES)[number]

/**
 * 列表页直接改「可用范围」。
 *
 * 与插件页的 reactor_plugin_policy 同一套五种模式（不开放/全部/角色/分组/用户），
 * 互斥：选一种只配那一种。底层仍是 resource_access_grants，因此额外保留
 * access_level（只读/读写）与 usage_requirement（是否需二次确认）——
 * 这两项插件没有，是资源模型独有的能力。
 *
 * 为什么互斥：一条 grant 只表达一种范围（迁移 000111 的 CHECK 约束），
 * 允许叠加会让「按角色 + 按分组」的并集语义在 UI 上难以解释。
 */
export function ResourceGrantDialog({
  open,
  onOpenChange,
  kind,
  resource,
  resourceName,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  kind: GrantResourceKind
  /** 当前行的资源（用于 revision 与现有 grants）。 */
  resource: Pick<ResourceRow, "id" | "revision" | "grants"> | null
  resourceName: string
  /** 保存成功后回调，让列表刷新。 */
  onSaved?: (next: { grants: ResourceRow["grants"]; revision: number }) => void
}) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const subjects = useSubjects()

  // 初值直接从当前资源取。调用方用 key 保证换资源时重挂载，
  // 这样不需要在 effect 里同步 setState（会触发级联渲染）。
  const initial = useMemo(() => {
    const grants = resource?.grants ?? []
    return {
      scopeKind: grantScopeKind(grants),
      roles: grants
        .map((g) => g.role)
        .filter((role): role is GrantRole => Boolean(role)),
      selection: selection(grants),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时取一次初值
  }, [])

  const [scopeKind, setScopeKind] = useState<GrantScopeKind>(initial.scopeKind)
  const [roles, setRoles] = useState<GrantRole[]>(initial.roles)
  const [authorization, setAuthorization] = useState<AuthorizationSelection>(
    initial.selection
  )
  const [saving, setSaving] = useState(false)

  const scopeItems = useMemo(
    () =>
      SCOPES.map((item) => ({
        value: item,
        label: t(`pages.governance.interfaceMode.scopes.${item}`),
      })),
    [t]
  )

  const groupNames = useMemo(() => {
    const map = new Map<string, string>()
    const walk = (nodes: AuthorizationGroupNode[]) => {
      for (const node of nodes) {
        map.set(node.value, t(node.labelKey))
        if (node.children) walk(node.children)
      }
    }
    walk(subjects.groups)
    return map
  }, [subjects.groups, t])

  const memberNames = useMemo(
    () => new Map(subjects.members.map((m) => [m.id, m.name || m.email])),
    [subjects.members]
  )

  // role / group / user 必须选具体范围；off / all 本身就是完整语义。
  const emptySelection =
    scopeKind === "role"
      ? roles.length === 0
      : scopeKind === "group"
        ? authorization.groupIds.length === 0
        : scopeKind === "user"
          ? authorization.memberIds.length === 0
          : false

  const save = async () => {
    if (!resource) return
    if (emptySelection) {
      showToast({ status: "error", title: t("resources.grantEmptyScope") })
      return
    }
    setSaving(true)
    try {
      const next = await savePackageGrants(
        kind,
        resource,
        authorization,
        false,
        grantsForScope(scopeKind, { roles, ...authorization })
      )
      onSaved?.(next)
      showToast({ status: "success", title: t("resources.grantSaved") })
      onOpenChange(false)
    } catch (error) {
      showToast({
        status: "error",
        title: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSaving(false)
    }
  }

  // 「全部」的说明已经紧跟在下拉框下面，底部不再重复一遍。
  const summary =
    scopeKind === "role"
      ? t("resources.grantRoleSummary", {
          names: roles
            .map((role) =>
              t(`pages.governance.interfaceMode.roleOptions.${role}`, {
                defaultValue: role,
              })
            )
            .join("、"),
        })
      : scopeKind === "group"
        ? t("resources.grantGroupSummary", {
            names: authorization.groupIds
              .map((id) => groupNames.get(id) ?? id)
              .join("、"),
          })
        : scopeKind === "user"
          ? t("resources.grantMemberSummary", {
              names: authorization.memberIds
                .map((id) => memberNames.get(id) ?? id)
                .join("、"),
            })
          : null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("resources.grantTitle")}</DialogTitle>
          <DialogDescription>{resourceName}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor={`grant-scope-${resource?.id ?? "new"}`}>
              {t("resources.grantScope")}
            </FieldLabel>
            <Select
              items={scopeItems}
              value={scopeKind}
              onValueChange={(value) => {
                if (value) setScopeKind(value as GrantScopeKind)
              }}
            >
              <SelectTrigger
                id={`grant-scope-${resource?.id ?? "new"}`}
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
              {t(`resources.grantScopeDescriptions.${scopeKind}`)}
            </p>
          </Field>

          {scopeKind === "role" && (
            <FieldGroup>
              <Field>
                <FieldLabel>{t("resources.grantRoles")}</FieldLabel>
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
                      {t(`pages.governance.interfaceMode.roleOptions.${role}`)}
                    </label>
                  ))}
                </div>
              </Field>
            </FieldGroup>
          )}

          {(scopeKind === "group" || scopeKind === "user") && (
            <Field>
              <FieldLabel htmlFor={`resource-grant-${resource?.id ?? "new"}`}>
                {scopeKind === "group"
                  ? t("resources.grantGroups")
                  : t("resources.grantMembers")}
              </FieldLabel>
              <AuthorizationSelect
                id={`resource-grant-${resource?.id ?? "new"}`}
                groups={subjects.groups}
                members={subjects.members}
                // 范围互斥：选「分组」就只能挑分组，选「成员」就只能挑人，
                // 否则列表里会同时出现另一类，选中了也不会被保存。
                selectionMode={scopeKind === "group" ? "groups" : "users"}
                disabled={saving}
                value={authorization}
                onValueChange={setAuthorization}
              />
            </Field>
          )}

          {scopeKind === "off" && (
            <Badge variant="destructiveOutline" className="w-fit font-normal">
              {t("resources.grantOffWarning")}
            </Badge>
          )}

          {summary && !emptySelection && (
            <p className="text-sm text-muted-foreground">{summary}</p>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            loading={saving}
            disabled={!resource || emptySelection}
            onClick={() => void save()}
          >
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

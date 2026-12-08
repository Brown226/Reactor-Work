import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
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
  GroupSelect,
  type GroupSelectOption,
  type GroupSelectUser,
} from "@/components/group-select"
import { useSubjects } from "@/lib/resources"
import type { AuthorizationGroupNode } from "@/lib/authorization-groups"
import {
  listPluginPolicies,
  savePluginPolicies,
  type PluginAudienceScopeKind,
  type PluginPolicy,
} from "@/lib/plugin-market-api"

const SCOPES: PluginAudienceScopeKind[] = ["off", "all", "role", "group", "user"]
const ROLES = ["admin", "user", "group_admin"] as const

function flattenGroupOptions(
  nodes: AuthorizationGroupNode[],
  parentId: string | null = null
): GroupSelectOption[] {
  return nodes.flatMap((node) => [
    { id: node.value, name: node.labelKey, parentId },
    ...flattenGroupOptions(node.children ?? [], node.value),
  ])
}

/** 受众是否为空（role/group/user 至少选一项）。 */
function isValidScope(audience: PluginPolicy): boolean {
  if (audience.scopeKind === "role") return audience.roles.length > 0
  if (audience.scopeKind === "group") return audience.groupIds.length > 0
  if (audience.scopeKind === "user") return audience.uids.length > 0
  return true
}

/**
 * 单个插件的可用性编辑器（弹窗）。
 *
 * 从「全局面板」改成「按行弹窗」：插件数量增长后，全局面板要一页页翻，
 * 而且配置某个插件时看不到它在市场里的状态（版本/是否上架）。挂在行操作里，
 * 一次只处理一个插件，语义更直接。
 *
 * 语义：没有策略行 = 对所有人可用；off = 除管理员外都不可用（下架）。
 */
export function PluginPolicyDialog({
  pluginId,
  pluginLabel,
  open,
  onOpenChange,
  onSaved,
}: {
  pluginId: string
  pluginLabel: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 保存成功后回调，让列表刷新当前策略徽标。 */
  onSaved?: (policy: PluginPolicy | null) => void
}) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const subjects = useSubjects()
  const [policy, setPolicy] = useState<PluginPolicy | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const groupOptions = useMemo<GroupSelectOption[]>(
    () => flattenGroupOptions(subjects.groups ?? []),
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

  // 每次打开都重新拉一次：插件策略可能被其他管理员改过，缓存会显示过期值。
  useEffect(() => {
    if (!open) return
    let cancelled = false
    listPluginPolicies()
      .then((all) => {
        if (cancelled) return
        const found = all.find((item) => item.pluginId === pluginId)
        setPolicy(
          found ?? { pluginId, scopeKind: "all", roles: [], groupIds: [], uids: [] }
        )
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          showToast({
            status: "error",
            title: error instanceof Error ? error.message : String(error),
          })
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, pluginId, showToast])

  const save = useCallback(async () => {
    if (!policy) return
    if (!isValidScope(policy)) {
      showToast({
        status: "error",
        title: t("pages.batch3.pluginPolicy.emptyScope"),
      })
      return
    }
    setSaving(true)
    try {
      // 全量接口：先取现有全部策略，替换本插件这一条，再整体提交。
      const all = await listPluginPolicies()
      const others = all.filter((item) => item.pluginId !== pluginId)
      // all = 恢复默认可用 → 删除这一行，而不是写入一条 all 策略。
      const next =
        policy.scopeKind === "all" ? others : [...others, { ...policy, pluginId }]
      await savePluginPolicies(next)
      showToast({
        status: "success",
        title: t("pages.batch3.pluginPolicy.saved"),
      })
      onSaved?.(policy.scopeKind === "all" ? null : policy)
      onOpenChange(false)
    } catch (error) {
      showToast({
        status: "error",
        title: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSaving(false)
    }
  }, [policy, pluginId, showToast, t, onOpenChange, onSaved])

  const reset = useCallback(async () => {
    setSaving(true)
    try {
      const all = await listPluginPolicies()
      await savePluginPolicies(all.filter((item) => item.pluginId !== pluginId))
      showToast({
        status: "success",
        title: t("pages.batch3.pluginPolicy.saved"),
      })
      onSaved?.(null)
      onOpenChange(false)
    } catch (error) {
      showToast({
        status: "error",
        title: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSaving(false)
    }
  }, [pluginId, showToast, t, onOpenChange, onSaved])

  const scopeItems = useMemo(
    () =>
      SCOPES.map((item) => ({
        value: item,
        label: t(`pages.governance.interfaceMode.scopes.${item}`),
      })),
    [t]
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("pages.batch3.pluginPolicy.title")}</DialogTitle>
          <DialogDescription>
            {pluginLabel}
            {" · "}
            <span className="font-mono text-xs">{pluginId}</span>
          </DialogDescription>
        </DialogHeader>

        {loading || !policy ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t("pages.batch3.pluginPolicy.loading")}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <Field>
              <FieldLabel htmlFor={`plugin-policy-scope-${pluginId}`}>
                {t("pages.batch3.pluginPolicy.scope")}
              </FieldLabel>
              <Select
                items={scopeItems}
                value={policy.scopeKind}
                onValueChange={(value) => {
                  if (value)
                    setPolicy({
                      ...policy,
                      scopeKind: value as PluginAudienceScopeKind,
                    })
                }}
              >
                <SelectTrigger
                  id={`plugin-policy-scope-${pluginId}`}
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
                {t(`pages.batch3.pluginPolicy.scopeDescriptions.${policy.scopeKind}`)}
              </p>
            </Field>

            {policy.scopeKind === "role" && (
              <FieldGroup>
                <Field>
                  <FieldLabel>
                    {t("pages.batch3.pluginPolicy.roles")}
                  </FieldLabel>
                  <div className="flex flex-wrap gap-4">
                    {ROLES.map((role) => (
                      <label
                        key={role}
                        className="flex items-center gap-2 text-sm"
                      >
                        <Checkbox
                          checked={policy.roles.includes(role)}
                          onCheckedChange={(checked) =>
                            setPolicy({
                              ...policy,
                              roles: checked
                                ? [...new Set([...policy.roles, role])]
                                : policy.roles.filter((entry) => entry !== role),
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

            {policy.scopeKind === "group" && (
              <Field>
                <FieldLabel>{t("pages.batch3.pluginPolicy.groups")}</FieldLabel>
                <GroupSelect
                  multiple
                  selectionMode="groups"
                  searchable
                  value={{ groupIds: policy.groupIds, userIds: [] }}
                  onValueChange={(next) =>
                    setPolicy({ ...policy, groupIds: [...next.groupIds] })
                  }
                  options={groupOptions}
                  users={memberOptions}
                  label={t("pages.batch3.pluginPolicy.groups")}
                  placeholder={t("pages.batch3.pluginPolicy.groupsPlaceholder")}
                  emptyText={t("pages.models.noMatchingAuthorization")}
                  searchPlaceholder={t("pages.models.searchAuthorization")}
                  noResultsText={t("pages.models.noMatchingAuthorization")}
                />
              </Field>
            )}

            {policy.scopeKind === "user" && (
              <Field>
                <FieldLabel>{t("pages.batch3.pluginPolicy.users")}</FieldLabel>
                <GroupSelect
                  multiple
                  selectionMode="users"
                  searchable
                  value={{ groupIds: [], userIds: policy.uids }}
                  onValueChange={(next) =>
                    setPolicy({ ...policy, uids: [...next.userIds] })
                  }
                  options={groupOptions}
                  users={memberOptions}
                  label={t("pages.batch3.pluginPolicy.users")}
                  placeholder={t("pages.batch3.pluginPolicy.usersPlaceholder")}
                  emptyText={t("pages.models.noMatchingAuthorization")}
                  searchPlaceholder={t("pages.models.searchAuthorization")}
                  noResultsText={t("pages.models.noMatchingAuthorization")}
                />
              </Field>
            )}

            <p className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              {t("pages.batch3.pluginPolicy.adminAlways")}
            </p>
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={saving || loading}
            onClick={() => void reset()}
          >
            {t("pages.batch3.pluginPolicy.reset")}
          </Button>
          <Button
            type="button"
            loading={saving}
            disabled={loading || !policy}
            onClick={() => void save()}
          >
            {t("pages.batch3.pluginPolicy.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

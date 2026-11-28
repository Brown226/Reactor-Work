import { Fragment, useEffect, useMemo, useState } from "react"
import { RefreshIcon, ShieldKeyIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoadError } from "@/components/table-load-error"
import { TableLoading } from "@/components/table-loading"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  listRolePermissions,
  updateRolePermissions,
  type PermissionPoint,
  type RoleKey,
  type RolePermissionCatalog,
  type RolePermissionView,
} from "@/lib/reactor-roles-ops-api"

type Selection = Record<RoleKey, Set<string>>

const ROLE_ORDER: RoleKey[] = ["admin", "group_admin", "user"]

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function selectionFromRoles(
  roles: readonly RolePermissionView[]
): Selection {
  const result: Selection = {
    admin: new Set(),
    group_admin: new Set(),
    user: new Set(),
  }
  for (const role of roles) {
    result[role.key] = new Set(role.permissions)
  }
  return result
}

function orderedRoles(roles: readonly RolePermissionView[]): RolePermissionView[] {
  return [...roles].sort(
    (left, right) =>
      ROLE_ORDER.indexOf(left.key) - ROLE_ORDER.indexOf(right.key)
  )
}

export function RolePermissionsPage() {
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
        hour12: false,
      }),
    [locale]
  )
  const [catalog, setCatalog] = useState<RolePermissionCatalog | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [search, setSearch] = useState("")
  const [savingRole, setSavingRole] = useState<RoleKey | null>(null)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let cancelled = false
    listRolePermissions()
      .then((result) => {
        if (cancelled) return
        setError("")
        setCatalog(result)
        setSelection(selectionFromRoles(result.roles))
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

  const reload = () => {
    setLoading(true)
    setError("")
    setRevision((value) => value + 1)
  }

  const roles = useMemo(
    () => orderedRoles(catalog?.roles ?? []),
    [catalog?.roles]
  )
  const permissions = useMemo(
    () => catalog?.permissions ?? [],
    [catalog?.permissions]
  )
  const permissionGroups = useMemo(() => {
    const groups = new Map<string, PermissionPoint[]>()
    for (const permission of permissions) {
      const items = groups.get(permission.group) ?? []
      items.push(permission)
      groups.set(permission.group, items)
    }
    return [...groups.entries()]
  }, [permissions])
  const normalizedSearch = search.trim().toLowerCase()
  const visiblePermissions = useMemo(
    () =>
      permissions.filter((permission) => {
        if (!normalizedSearch) return true
        return [
          permission.code,
          permission.label,
          permission.group,
          permission.description,
          permission.path,
        ].some((value) => value.toLowerCase().includes(normalizedSearch))
      }),
    [normalizedSearch, permissions]
  )
  const visibleCodes = useMemo(
    () => new Set(visiblePermissions.map((permission) => permission.code)),
    [visiblePermissions]
  )

  const dirtyRoles = useMemo(() => {
    if (!selection || !catalog) return new Set<RoleKey>()
    return new Set(
      catalog.roles
        .filter((role) => {
          const current = selection[role.key]
          if (!current || current.size !== role.permissions.length) return true
          return role.permissions.some((code) => !current.has(code))
        })
        .map((role) => role.key)
    )
  }, [catalog, selection])
  const roleLabel = (role: RolePermissionView) =>
    t(`pages.rolesOps.roleLabels.${role.key}`, { defaultValue: role.label })

  const toggle = (role: RoleKey, code: string, checked: boolean) => {
    setSelection((current) => {
      if (!current) return current
      const next = new Set(current[role])
      if (checked) next.add(code)
      else next.delete(code)
      return { ...current, [role]: next }
    })
  }

  const saveRole = async (role: RolePermissionView) => {
    if (!selection || savingRole) return
    const codes = [...selection[role.key]]
    if (
      role.key === "admin" &&
      (!codes.includes("admin:roles:read") ||
        !codes.includes("admin:roles:update"))
    ) {
      showToast({
        status: "error",
        title: t("pages.rolesOps.roles.adminLockout"),
      })
      return
    }
    setSavingRole(role.key)
    try {
      const result = await updateRolePermissions(
        role.key,
        codes,
        role.revision
      )
      setCatalog(result)
      setSelection(selectionFromRoles(result.roles))
      showToast({
        status: "success",
        title: t("pages.rolesOps.roles.saved", { role: roleLabel(role) }),
      })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
      reload()
    } finally {
      setSavingRole(null)
    }
  }

  if (loading && !catalog) {
    return (
      <section className="flex min-h-0 flex-1 flex-col p-4 pt-px">
        <TableLoading />
      </section>
    )
  }
  if (error && !catalog) {
    return (
      <section className="flex min-h-0 flex-1 flex-col p-4 pt-px">
        <TableLoadError
          error={error}
          onRetry={reload}
        />
      </section>
    )
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-4 p-4 pt-px">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">
            {t("pages.rolesOps.roles.title")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("pages.rolesOps.roles.description")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Input
            className="w-64"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("pages.rolesOps.roles.searchPlaceholder")}
          />
          <Button
            variant="outline"
            onClick={reload}
          >
            <HugeiconsIcon icon={RefreshIcon} data-icon="inline-start" />
            {t("pages.rolesOps.refresh")}
          </Button>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {roles.map((role) => (
          <Card key={role.key}>
            <CardHeader className="gap-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <HugeiconsIcon icon={ShieldKeyIcon} />
                  {roleLabel(role)}
                </CardTitle>
                <Badge variant="outline">{role.scope}</Badge>
              </div>
              <p className="text-sm text-muted-foreground">{role.description}</p>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">
                  {t("pages.rolesOps.roles.permissionCount", {
                    count: selection?.[role.key].size ?? role.permissions.length,
                  })}
                </span>
                {dirtyRoles.has(role.key) ? (
                  <Badge variant="secondary">
                    {t("pages.rolesOps.roles.unsaved")}
                  </Badge>
                ) : null}
              </div>
              <div className="text-xs text-muted-foreground">
                {t("pages.rolesOps.roles.revision", { revision: role.revision })}
                {role.updatedAt
                  ? ` · ${dateFormatter.format(new Date(role.updatedAt))}`
                  : ""}
              </div>
              <Button
                className="w-full"
                variant={dirtyRoles.has(role.key) ? "default" : "outline"}
                disabled={
                  !role.editable ||
                  !dirtyRoles.has(role.key) ||
                  savingRole !== null
                }
                onClick={() => void saveRole(role)}
              >
                {savingRole === role.key
                  ? t("pages.rolesOps.roles.saving")
                  : t("pages.rolesOps.roles.saveRole")}
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card className="min-h-0 flex-1">
        <CardHeader>
          <CardTitle>
            {t("pages.rolesOps.roles.matrixTitle", {
              count: visiblePermissions.length,
            })}
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {t("pages.rolesOps.roles.matrixDescription")}
          </p>
        </CardHeader>
        <CardContent className="min-h-0">
          <ScrollArea className="h-[min(62vh,720px)]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-72">
                    {t("pages.rolesOps.roles.permission")}
                  </TableHead>
                  {roles.map((role) => (
                    <TableHead key={role.key} className="w-32 text-center">
                      {roleLabel(role)}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {permissionGroups.map(([group, items]) => {
                  const groupItems = items.filter((item) =>
                    visibleCodes.has(item.code)
                  )
                  if (groupItems.length === 0) return null
                  return (
                    <Fragment key={group}>
                      <TableRow key={`group-${group}`}>
                        <TableCell
                          colSpan={roles.length + 1}
                          className="bg-muted/40 font-medium"
                        >
                          {group}
                        </TableCell>
                      </TableRow>
                      {groupItems.map((permission) => (
                        <TableRow key={permission.code}>
                          <TableCell>
                            <div className="font-medium">{permission.label}</div>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {permission.description}
                            </div>
                            <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                              {permission.method} {permission.path}
                            </div>
                          </TableCell>
                          {roles.map((role) => {
                            const checked =
                              selection?.[role.key].has(permission.code) ??
                              false
                            return (
                              <TableCell
                                key={`${role.key}-${permission.code}`}
                                className="text-center"
                              >
                                <Checkbox
                                  aria-label={`${roleLabel(role)} ${permission.label}`}
                                  checked={checked}
                                  disabled={!role.editable}
                                  onCheckedChange={(value) =>
                                    toggle(
                                      role.key,
                                      permission.code,
                                      value === true
                                    )
                                  }
                                />
                              </TableCell>
                            )
                          })}
                        </TableRow>
                      ))}
                    </Fragment>
                  )
                })}
              </TableBody>
            </Table>
          </ScrollArea>
        </CardContent>
      </Card>
    </section>
  )
}

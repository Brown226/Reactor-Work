import { useEffect, useMemo, useState, type FormEvent } from "react"
import {
  Delete02Icon,
  Edit02Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import {
  GroupSelect,
  type GroupSelectOption,
  type GroupSelectUser,
} from "@/components/group-select"
import { TableLoadError } from "@/components/table-load-error"
import { TableLoading } from "@/components/table-loading"
import { TablePagination } from "@/components/table-pagination"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  ackQuotaAlert,
  createQuotaAlertRule,
  deleteQuotaAlertRule,
  listQuotaAlertRules,
  listQuotaAlerts,
  updateQuotaAlertRule,
  type QuotaAlertRule,
  type QuotaAlertScopeType,
} from "@/lib/reactor-batch3-api"
import { useSubjects } from "@/lib/resources"
import type { AuthorizationGroupNode } from "@/lib/authorization-groups"

const DEFAULT_PAGE_SIZE = 20
const SCOPE_TYPES: QuotaAlertScopeType[] = ["all", "group", "user"]

type RuleForm = {
  scopeType: QuotaAlertScopeType
  scopeId: string
  thresholdPercent: string
  enabled: boolean
}

type RuleDialog = { mode: "create" } | { mode: "edit"; rule: QuotaAlertRule }

type PageTab = "rules" | "alerts"

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function toRuleForm(rule: QuotaAlertRule): RuleForm {
  return {
    scopeType: rule.scopeType,
    scopeId: rule.scopeId ?? "",
    thresholdPercent: String(rule.thresholdPercent),
    enabled: rule.enabled,
  }
}

function formatTimestamp(
  value: string | null,
  formatter: Intl.DateTimeFormat
): string {
  if (!value) return "—"
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : formatter.format(date)
}

function shortId(value: string): string {
  return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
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

export function QuotaAlertsPage() {
  const { i18n, t } = useTranslation()
  const { showToast } = useAppToast()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const subjects = useSubjects()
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
  const scopeNames = useMemo(() => {
    const groups = new Map(
      subjects.flatGroups.map((group) => [group.value, group.labelKey])
    )
    const members = new Map(
      subjects.members.map((member) => [member.id, member.name])
    )
    return { groups, members }
  }, [subjects.flatGroups, subjects.members])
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
  const numberFormatter = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        maximumFractionDigits: 2,
      }),
    [locale]
  )
  const [tab, setTab] = useState<PageTab>("rules")
  const [rulesPage, setRulesPage] = useState(1)
  const [rulesPageSize, setRulesPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [rulesRevision, setRulesRevision] = useState(0)
  const [rulesResponse, setRulesResponse] = useState<{
    key: string
    data?: Awaited<ReturnType<typeof listQuotaAlertRules>>
    error?: string
  }>()
  const [alertsPage, setAlertsPage] = useState(1)
  const [alertsPageSize, setAlertsPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [alertsRevision, setAlertsRevision] = useState(0)
  const [alertsResponse, setAlertsResponse] = useState<{
    key: string
    data?: Awaited<ReturnType<typeof listQuotaAlerts>>
    error?: string
  }>()
  const [dialog, setDialog] = useState<RuleDialog | null>(null)
  const [form, setForm] = useState<RuleForm | null>(null)
  const [busy, setBusy] = useState(false)
  const [ackingId, setAckingId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<QuotaAlertRule | null>(null)

  const rulesRequestKey = `${rulesPage}:${rulesPageSize}:${rulesRevision}`
  const rulesLoading = rulesResponse?.key !== rulesRequestKey
  const rulesError = rulesLoading ? "" : (rulesResponse?.error ?? "")
  const rulesData = rulesLoading ? undefined : rulesResponse?.data
  const rules = rulesData?.items ?? []
  const rulesTotal = rulesData?.total ?? 0

  const alertsRequestKey = `${alertsPage}:${alertsPageSize}:${alertsRevision}`
  const alertsLoading = alertsResponse?.key !== alertsRequestKey
  const alertsError = alertsLoading ? "" : (alertsResponse?.error ?? "")
  const alertsData = alertsLoading ? undefined : alertsResponse?.data
  const alerts = alertsData?.items ?? []
  const alertsTotal = alertsData?.total ?? 0

  useEffect(() => {
    let cancelled = false
    listQuotaAlertRules({ page: rulesPage, pageSize: rulesPageSize })
      .then((result) => {
        if (!cancelled) {
          setRulesResponse({ key: rulesRequestKey, data: result })
        }
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        const message = messageOf(reason)
        setRulesResponse({ key: rulesRequestKey, error: message })
        showToast({ status: "error", title: message })
      })
    return () => {
      cancelled = true
    }
  }, [rulesPage, rulesPageSize, rulesRequestKey, showToast])

  useEffect(() => {
    let cancelled = false
    listQuotaAlerts({ page: alertsPage, pageSize: alertsPageSize })
      .then((result) => {
        if (!cancelled) {
          setAlertsResponse({ key: alertsRequestKey, data: result })
        }
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        const message = messageOf(reason)
        setAlertsResponse({ key: alertsRequestKey, error: message })
        showToast({ status: "error", title: message })
      })
    return () => {
      cancelled = true
    }
  }, [alertsPage, alertsPageSize, alertsRequestKey, showToast])

  const refreshAll = () => {
    setRulesRevision((value) => value + 1)
    setAlertsRevision((value) => value + 1)
  }

  const openCreate = () => {
    setDialog({ mode: "create" })
    setForm({
      scopeType: "all",
      scopeId: "",
      thresholdPercent: "80",
      enabled: true,
    })
  }

  const openEdit = (rule: QuotaAlertRule) => {
    setDialog({ mode: "edit", rule })
    setForm(toRuleForm(rule))
  }

  const closeDialog = () => {
    if (busy) return
    setDialog(null)
    setForm(null)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!dialog || !form) return
    const thresholdPercent = Number(form.thresholdPercent)
    if (
      !Number.isInteger(thresholdPercent) ||
      thresholdPercent < 1 ||
      thresholdPercent > 100
    ) {
      showToast({
        status: "error",
        title: t("pages.batch3.quotaAlerts.invalidThreshold"),
      })
      return
    }
    const scopeId = form.scopeId.trim()
    if (form.scopeType !== "all" && !scopeId) {
      showToast({
        status: "error",
        title: t("pages.batch3.quotaAlerts.requiredScopeId"),
      })
      return
    }

    const payload = {
      scopeType: form.scopeType,
      scopeId: form.scopeType === "all" ? null : scopeId,
      thresholdPercent,
      enabled: form.enabled,
    }
    setBusy(true)
    try {
      if (dialog.mode === "edit") {
        await updateQuotaAlertRule(dialog.rule.id, payload)
        showToast({
          status: "success",
          title: t("pages.batch3.quotaAlerts.updated"),
        })
      } else {
        await createQuotaAlertRule(payload)
        showToast({
          status: "success",
          title: t("pages.batch3.quotaAlerts.created"),
        })
      }
      setDialog(null)
      setForm(null)
      if (dialog.mode === "create" && rulesPage !== 1) {
        setRulesPage(1)
      } else {
        setRulesRevision((value) => value + 1)
      }
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setBusy(true)
    try {
      await deleteQuotaAlertRule(deleteTarget.id)
      showToast({
        status: "success",
        title: t("pages.batch3.quotaAlerts.deleted"),
      })
      setDeleteTarget(null)
      if (rules.length === 1 && rulesPage > 1) {
        setRulesPage((value) => value - 1)
      } else {
        setRulesRevision((value) => value + 1)
      }
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const acknowledge = async (id: string) => {
    if (ackingId) return
    setAckingId(id)
    try {
      await ackQuotaAlert(id)
      showToast({
        status: "success",
        title: t("pages.batch3.quotaAlerts.acknowledgedSuccess"),
      })
      setAlertsRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setAckingId(null)
    }
  }

  const rulesPageCount = Math.max(1, Math.ceil(rulesTotal / rulesPageSize))
  const alertsPageCount = Math.max(1, Math.ceil(alertsTotal / alertsPageSize))
  const editing = dialog?.mode === "edit"

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (value === "rules" || value === "alerts") setTab(value)
        }}
        className="min-h-0 flex-1 gap-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <TabsList>
            <TabsTrigger value="rules">
              {t("pages.batch3.quotaAlerts.rulesTab", {
                count: rulesTotal,
              })}
            </TabsTrigger>
            <TabsTrigger value="alerts">
              {t("pages.batch3.quotaAlerts.alertsTab", {
                count: alertsTotal,
              })}
            </TabsTrigger>
          </TabsList>
          <div className="ms-auto flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={rulesLoading && alertsLoading}
              onClick={refreshAll}
            >
              {t("pages.batch3.quotaAlerts.refresh")}
            </Button>
            {tab === "rules" && (
              <Button type="button" onClick={openCreate}>
                <HugeiconsIcon icon={PlusSignIcon} data-icon="inline-start" />
                {t("pages.batch3.quotaAlerts.createRule")}
              </Button>
            )}
          </div>
        </div>

        <TabsContent value="rules" className="flex min-h-0 flex-1 flex-col">
          <Card className="min-h-0 flex-1">
            <CardContent className="min-h-0 flex-1 gap-4 px-0">
              <ScrollArea
                horizontal
                className="min-h-0 min-w-0 flex-1 [&_[data-slot=table-container]]:h-full [&_[data-slot=table-container]]:overflow-visible"
              >
                <Table
                  className={!rules.length ? "h-full" : undefined}
                  aria-label={t("pages.batch3.quotaAlerts.rulesTitle")}
                  aria-busy={rulesLoading}
                >
                  <TableHeader className="sticky top-0 z-10">
                    <TableRow>
                      <TableHead className="ps-[var(--card-spacing)]">
                        {t("pages.batch3.quotaAlerts.columns.scope")}
                      </TableHead>
                      <TableHead>
                        {t("pages.batch3.quotaAlerts.columns.threshold")}
                      </TableHead>
                      <TableHead>
                        {t("pages.batch3.quotaAlerts.columns.status")}
                      </TableHead>
                      <TableHead>
                        {t("pages.batch3.quotaAlerts.columns.updated")}
                      </TableHead>
                      <TableHead className="pe-[var(--card-spacing)] text-end">
                        {t("pages.batch3.quotaAlerts.columns.actions")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className={!rules.length ? "h-full" : undefined}>
                    {rules.length ? (
                      rules.map((rule) => (
                        <TableRow key={rule.id}>
                          <TableCell className="ps-[var(--card-spacing)] align-top">
                            <Badge
                              variant={
                                rule.scopeType === "all"
                                  ? "secondary"
                                  : "outline"
                              }
                            >
                              {t(
                                `pages.batch3.quotaAlerts.scopeTypes.${rule.scopeType}`
                              )}
                            </Badge>
                            {rule.scopeId && (
                              <p
                                className="mt-1 max-w-64 truncate text-xs text-muted-foreground"
                                title={rule.scopeId}
                              >
                                {(rule.scopeType === "group"
                                  ? scopeNames.groups.get(rule.scopeId)
                                  : scopeNames.members.get(rule.scopeId)) ??
                                  shortId(rule.scopeId)}
                              </p>
                            )}
                          </TableCell>
                          <TableCell className="align-top font-medium tabular-nums">
                            {rule.thresholdPercent}%
                          </TableCell>
                          <TableCell className="align-top">
                            <Badge
                              variant={
                                rule.enabled ? "successOutline" : "secondary"
                              }
                            >
                              {rule.enabled
                                ? t("pages.batch3.quotaAlerts.enabled")
                                : t("pages.batch3.quotaAlerts.disabled")}
                            </Badge>
                          </TableCell>
                          <TableCell className="whitespace-nowrap align-top text-muted-foreground">
                            {formatTimestamp(rule.updatedAt, dateFormatter)}
                          </TableCell>
                          <TableCell className="pe-[var(--card-spacing)] align-top">
                            <div className="flex flex-wrap justify-end gap-1">
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => openEdit(rule)}
                              >
                                <HugeiconsIcon
                                  icon={Edit02Icon}
                                  data-icon="inline-start"
                                />
                                {t("pages.batch3.quotaAlerts.edit")}
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                className="text-destructive"
                                disabled={busy}
                                onClick={() => setDeleteTarget(rule)}
                              >
                                <HugeiconsIcon
                                  icon={Delete02Icon}
                                  data-icon="inline-start"
                                />
                                {t("pages.batch3.quotaAlerts.delete")}
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableRow className="h-full">
                        <TableCell
                          colSpan={5}
                          className="h-full py-12 text-center text-muted-foreground"
                        >
                          {rulesLoading ? (
                            <TableLoading />
                          ) : rulesError ? (
                            <TableLoadError
                              error={rulesError}
                              onRetry={() =>
                                setRulesRevision((value) => value + 1)
                              }
                            />
                          ) : (
                            t("pages.batch3.quotaAlerts.emptyRules")
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </ScrollArea>
              <TablePagination
                page={rulesPage}
                pageSize={rulesPageSize}
                itemCount={rules.length}
                total={rulesTotal}
                loading={rulesLoading}
                error={Boolean(rulesError)}
                onPageSizeChange={(size) => {
                  setRulesPageSize(size)
                  setRulesPage(1)
                }}
                onPrevious={() => setRulesPage(Math.max(1, rulesPage - 1))}
                onNext={() =>
                  setRulesPage(Math.min(rulesPageCount, rulesPage + 1))
                }
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="alerts" className="flex min-h-0 flex-1 flex-col">
          <Card className="min-h-0 flex-1">
            <CardContent className="min-h-0 flex-1 gap-4 px-0">
              <ScrollArea
                horizontal
                className="min-h-0 min-w-0 flex-1 [&_[data-slot=table-container]]:h-full [&_[data-slot=table-container]]:overflow-visible"
              >
                <Table
                  className={!alerts.length ? "h-full" : undefined}
                  aria-label={t("pages.batch3.quotaAlerts.alertsTitle")}
                  aria-busy={alertsLoading}
                >
                  <TableHeader className="sticky top-0 z-10">
                    <TableRow>
                      <TableHead className="ps-[var(--card-spacing)]">
                        {t("pages.batch3.quotaAlerts.columns.time")}
                      </TableHead>
                      <TableHead>
                        {t("pages.batch3.quotaAlerts.columns.user")}
                      </TableHead>
                      <TableHead>
                        {t("pages.batch3.quotaAlerts.columns.rule")}
                      </TableHead>
                      <TableHead>
                        {t("pages.batch3.quotaAlerts.columns.usage")}
                      </TableHead>
                      <TableHead>
                        {t("pages.batch3.quotaAlerts.columns.balance")}
                      </TableHead>
                      <TableHead className="pe-[var(--card-spacing)] text-end">
                        {t("pages.batch3.quotaAlerts.columns.acknowledgement")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className={!alerts.length ? "h-full" : undefined}>
                    {alerts.length ? (
                      alerts.map((alert) => {
                        const acknowledged = Boolean(alert.acknowledgedAt)
                        return (
                          <TableRow key={alert.id}>
                            <TableCell className="whitespace-nowrap ps-[var(--card-spacing)] align-top">
                              <p>
                                {formatTimestamp(
                                  alert.createdAt,
                                  dateFormatter
                                )}
                              </p>
                              {alert.periodStart && (
                                <p className="text-xs text-muted-foreground">
                                  {t("pages.batch3.quotaAlerts.period", {
                                    period: formatTimestamp(
                                      alert.periodStart,
                                      dateFormatter
                                    ),
                                  })}
                                </p>
                              )}
                            </TableCell>
                            <TableCell className="max-w-64 align-top">
                              <p
                                className="truncate font-mono text-xs"
                                title={alert.userId}
                              >
                                {shortId(alert.userId)}
                              </p>
                            </TableCell>
                            <TableCell className="max-w-56 align-top">
                              <p
                                className="truncate font-mono text-xs"
                                title={alert.ruleId}
                              >
                                {shortId(alert.ruleId)}
                              </p>
                            </TableCell>
                            <TableCell className="align-top">
                              <p className="font-medium tabular-nums">
                                {numberFormatter.format(alert.percent)}%
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {t("pages.batch3.quotaAlerts.thresholdShort", {
                                  threshold: alert.thresholdPercent,
                                })}
                              </p>
                            </TableCell>
                            <TableCell className="whitespace-nowrap align-top tabular-nums">
                              {numberFormatter.format(alert.balance)} /{" "}
                              {numberFormatter.format(alert.quota)}
                            </TableCell>
                            <TableCell className="pe-[var(--card-spacing)] align-top">
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                <Badge
                                  variant={
                                    acknowledged
                                      ? "successOutline"
                                      : "warningOutline"
                                  }
                                >
                                  {acknowledged
                                    ? t("pages.batch3.quotaAlerts.acknowledged")
                                    : t(
                                        "pages.batch3.quotaAlerts.unacknowledged"
                                      )}
                                </Badge>
                                {!acknowledged && (
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    loading={ackingId === alert.id}
                                    disabled={Boolean(ackingId)}
                                    onClick={() => void acknowledge(alert.id)}
                                  >
                                    {t("pages.batch3.quotaAlerts.ack")}
                                  </Button>
                                )}
                              </div>
                              {alert.acknowledgedAt && (
                                <p className="mt-1 text-end text-xs text-muted-foreground">
                                  {formatTimestamp(
                                    alert.acknowledgedAt,
                                    dateFormatter
                                  )}
                                </p>
                              )}
                            </TableCell>
                          </TableRow>
                        )
                      })
                    ) : (
                      <TableRow className="h-full">
                        <TableCell
                          colSpan={6}
                          className="h-full py-12 text-center text-muted-foreground"
                        >
                          {alertsLoading ? (
                            <TableLoading />
                          ) : alertsError ? (
                            <TableLoadError
                              error={alertsError}
                              onRetry={() =>
                                setAlertsRevision((value) => value + 1)
                              }
                            />
                          ) : (
                            t("pages.batch3.quotaAlerts.emptyAlerts")
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </ScrollArea>
              <TablePagination
                page={alertsPage}
                pageSize={alertsPageSize}
                itemCount={alerts.length}
                total={alertsTotal}
                loading={alertsLoading}
                error={Boolean(alertsError)}
                onPageSizeChange={(size) => {
                  setAlertsPageSize(size)
                  setAlertsPage(1)
                }}
                onPrevious={() => setAlertsPage(Math.max(1, alertsPage - 1))}
                onNext={() =>
                  setAlertsPage(Math.min(alertsPageCount, alertsPage + 1))
                }
              />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) closeDialog()
        }}
      >
        <DialogContent
          className="max-h-[90vh] overflow-y-auto sm:max-w-xl"
          closeLabel={t("common.close")}
        >
          <DialogHeader>
            <DialogTitle>
              {editing
                ? t("pages.batch3.quotaAlerts.editTitle")
                : t("pages.batch3.quotaAlerts.createTitle")}
            </DialogTitle>
          </DialogHeader>
          {form && (
            <form className="flex flex-col gap-5" onSubmit={submit}>
              <FieldGroup className="gap-4">
                <Field>
                  <FieldLabel htmlFor="quota-rule-scope">
                    {t("pages.batch3.quotaAlerts.scopeType")}
                  </FieldLabel>
                  <Select
                    items={SCOPE_TYPES.map((value) => ({
                      value,
                      label: t(`pages.batch3.quotaAlerts.scopeTypes.${value}`),
                    }))}
                    value={form.scopeType}
                    onValueChange={(value) => {
                      if (
                        value === "all" ||
                        value === "group" ||
                        value === "user"
                      ) {
                        setForm({
                          ...form,
                          scopeType: value,
                          scopeId: value === "all" ? "" : form.scopeId,
                        })
                      }
                    }}
                  >
                    <SelectTrigger id="quota-rule-scope">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {SCOPE_TYPES.map((value) => (
                          <SelectItem key={value} value={value}>
                            {t(`pages.batch3.quotaAlerts.scopeTypes.${value}`)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="quota-rule-scope-id">
                    {t("pages.batch3.quotaAlerts.scopeId")}
                  </FieldLabel>
                  <GroupSelect
                    id="quota-rule-scope-id"
                    options={groupOptions}
                    users={memberOptions}
                    value={
                      form.scopeType === "group"
                        ? { groupIds: form.scopeId ? [form.scopeId] : [], userIds: [] }
                        : { groupIds: [], userIds: form.scopeId ? [form.scopeId] : [] }
                    }
                    onValueChange={(next) =>
                      setForm({
                        ...form,
                        scopeId:
                          form.scopeType === "group"
                            ? (next.groupIds[0] ?? "")
                            : (next.userIds[0] ?? ""),
                      })
                    }
                    label={t("pages.batch3.quotaAlerts.scopeId")}
                    placeholder={t("pages.models.authorizationPlaceholder")}
                    emptyText={t("pages.models.noMatchingAuthorization")}
                    locale={locale}
                    multiple={false}
                    selectionMode={
                      form.scopeType === "user" ? "users" : "groups"
                    }
                    disabled={form.scopeType === "all"}
                    searchable
                    searchPlaceholder={t("pages.models.searchAuthorization")}
                    noResultsText={t("pages.models.noMatchingAuthorization")}
                  />
                  <FieldDescription>
                    {t("pages.batch3.quotaAlerts.scopeIdHint")}
                  </FieldDescription>
                </Field>
                <Field className="max-w-xs">
                  <FieldLabel htmlFor="quota-rule-threshold">
                    {t("pages.batch3.quotaAlerts.thresholdPercent")}
                  </FieldLabel>
                  <Input
                    id="quota-rule-threshold"
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    value={form.thresholdPercent}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        thresholdPercent: event.target.value,
                      })
                    }
                  />
                  <FieldDescription>
                    {t("pages.batch3.quotaAlerts.thresholdPercentHint")}
                  </FieldDescription>
                </Field>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={form.enabled}
                    onCheckedChange={(checked) =>
                      setForm({ ...form, enabled: checked })
                    }
                  />
                  {t("pages.batch3.quotaAlerts.enabledLabel")}
                </label>
              </FieldGroup>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={closeDialog}
                >
                  {t("pages.governance.common.cancel")}
                </Button>
                <Button type="submit" loading={busy}>
                  {editing
                    ? t("pages.governance.common.save")
                    : t("pages.batch3.quotaAlerts.createRule")}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("pages.batch3.quotaAlerts.deleteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("pages.batch3.quotaAlerts.deleteDescription", {
                threshold: deleteTarget?.thresholdPercent ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              {t("pages.governance.common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              loading={busy}
              onClick={() => void confirmDelete()}
            >
              {t("pages.batch3.quotaAlerts.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

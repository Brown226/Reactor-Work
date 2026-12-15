import { useEffect, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  analyticsApi,
  type AnalyticsColumnRule,
  type AnalyticsDatasetDetail,
  type AnalyticsFeedback,
  type AnalyticsRegressionReport,
  type AnalyticsRowRule,
  type AnalyticsTrustedQuery,
} from "@/lib/analytics-api"

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  detail: AnalyticsDatasetDetail
}

const SUBJECTS = ["role", "user"] as const
const ROLES = [
  { value: "admin", key: "roleAdmin" },
  { value: "group_admin", key: "roleGroupAdmin" },
  { value: "user", key: "roleUser" },
] as const
const ROW_OPERATORS = [
  "=",
  "!=",
  "in",
  "not in",
  "like",
  "is null",
  "is not null",
] as const

type RowForm = {
  fieldId: string
  subjectType: string
  subjectId: string
  operator: string
  values: string
}

type ColumnForm = {
  fieldId: string
  subjectType: string
  subjectId: string
  mask: string
}

const EMPTY_ROW: RowForm = {
  fieldId: "",
  subjectType: "role",
  subjectId: "user",
  operator: "=",
  values: "",
}

const EMPTY_COLUMN: ColumnForm = {
  fieldId: "",
  subjectType: "role",
  subjectId: "user",
  mask: "hidden",
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function AnalyticsGovernanceDialog({
  open,
  onOpenChange,
  detail,
}: Props) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const datasetId = detail.dataset.id

  const roleLabel = (id: string) => {
    const role = ROLES.find((item) => item.value === id)
    return role ? t(`pages.analytics.${role.key}`) : id
  }
  const subjectText = (type: string, id: string) =>
    type === "role"
      ? `${t("pages.analytics.subjectRole")} · ${roleLabel(id)}`
      : `${t("pages.analytics.subjectUser")} · ${id}`

  const [rowRules, setRowRules] = useState<AnalyticsRowRule[]>([])
  const [columnRules, setColumnRules] = useState<AnalyticsColumnRule[]>([])
  const [trusted, setTrusted] = useState<AnalyticsTrustedQuery[]>([])
  const [feedback, setFeedback] = useState<AnalyticsFeedback[]>([])
  const [rowForm, setRowForm] = useState<RowForm>({ ...EMPTY_ROW })
  const [columnForm, setColumnForm] = useState<ColumnForm>({ ...EMPTY_COLUMN })
  const [report, setReport] = useState<AnalyticsRegressionReport | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    analyticsApi
      .listRowRules(datasetId)
      .then((items) => {
        if (!cancelled) setRowRules(items)
      })
      .catch((reason) => {
        if (!cancelled) showToast({ status: "error", title: messageOf(reason) })
      })
    analyticsApi
      .listColumnRules(datasetId)
      .then((items) => {
        if (!cancelled) setColumnRules(items)
      })
      .catch((reason) => {
        if (!cancelled) showToast({ status: "error", title: messageOf(reason) })
      })
    analyticsApi
      .listTrustedQueries(datasetId)
      .then((items) => {
        if (!cancelled) setTrusted(items)
      })
      .catch((reason) => {
        if (!cancelled) showToast({ status: "error", title: messageOf(reason) })
      })
    analyticsApi
      .listFeedback(datasetId)
      .then((items) => {
        if (!cancelled) setFeedback(items)
      })
      .catch((reason) => {
        if (!cancelled) showToast({ status: "error", title: messageOf(reason) })
      })
    return () => {
      cancelled = true
    }
  }, [open, datasetId, showToast])

  const submitRowRule = async (event: FormEvent) => {
    event.preventDefault()
    if (!rowForm.fieldId || !rowForm.subjectId.trim()) {
      showToast({ status: "error", title: t("pages.analytics.required") })
      return
    }
    const values = rowForm.values
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
    if (
      !["is null", "is not null"].includes(rowForm.operator) &&
      values.length === 0
    ) {
      showToast({ status: "error", title: t("pages.analytics.required") })
      return
    }
    setBusy(true)
    try {
      const created = await analyticsApi.createRowRule(datasetId, {
        fieldId: rowForm.fieldId,
        subjectType: rowForm.subjectType,
        subjectId: rowForm.subjectId.trim(),
        operator: rowForm.operator,
        values,
      })
      setRowRules((current) => [...current, created])
      setRowForm({ ...EMPTY_ROW, subjectType: rowForm.subjectType })
      showToast({ status: "success", title: t("pages.analytics.saved") })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const removeRowRule = async (rule: AnalyticsRowRule) => {
    try {
      await analyticsApi.deleteRowRule(rule.id)
      setRowRules((current) => current.filter((item) => item.id !== rule.id))
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    }
  }

  const submitColumnRule = async (event: FormEvent) => {
    event.preventDefault()
    if (!columnForm.fieldId || !columnForm.subjectId.trim()) {
      showToast({ status: "error", title: t("pages.analytics.required") })
      return
    }
    setBusy(true)
    try {
      const created = await analyticsApi.createColumnRule(datasetId, {
        fieldId: columnForm.fieldId,
        subjectType: columnForm.subjectType,
        subjectId: columnForm.subjectId.trim(),
        mask: columnForm.mask,
      })
      setColumnRules((current) => [...current, created])
      setColumnForm({ ...EMPTY_COLUMN, subjectType: columnForm.subjectType })
      showToast({ status: "success", title: t("pages.analytics.saved") })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const removeColumnRule = async (rule: AnalyticsColumnRule) => {
    try {
      await analyticsApi.deleteColumnRule(rule.id)
      setColumnRules((current) => current.filter((item) => item.id !== rule.id))
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    }
  }

  const toggleTrusted = async (item: AnalyticsTrustedQuery) => {
    try {
      const next = item.status === "active" ? "disabled" : "active"
      const updated = await analyticsApi.updateTrustedQuery(item.id, next)
      setTrusted((current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry))
      )
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    }
  }

  const removeTrusted = async (item: AnalyticsTrustedQuery) => {
    if (!window.confirm(t("pages.analytics.confirmDelete"))) return
    try {
      await analyticsApi.deleteTrustedQuery(item.id)
      setTrusted((current) => current.filter((entry) => entry.id !== item.id))
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    }
  }

  const updateFeedbackStatus = async (
    item: AnalyticsFeedback,
    status: string
  ) => {
    try {
      const updated = await analyticsApi.updateFeedback(item.id, status)
      setFeedback((current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry))
      )
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    }
  }

  const runRegression = async () => {
    setBusy(true)
    setReport(null)
    try {
      const result = await analyticsApi.runRegression(datasetId)
      setReport(result)
      showToast({
        status: result.failed > 0 ? "error" : "success",
        title: `${result.passed}/${result.total}`,
      })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            {t("pages.analytics.governance")} ·{" "}
            {detail.dataset.label || detail.dataset.table}
          </DialogTitle>
        </DialogHeader>

        <p className="text-xs text-muted-foreground">
          {t("pages.analytics.governanceHint")}
        </p>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">
            {t("pages.analytics.feedbackList")}
          </h3>
          {feedback.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              {t("pages.analytics.noFeedback")}
            </span>
          ) : (
            feedback.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-xs"
              >
                <div className="flex min-w-0 flex-col">
                  <span className="truncate">
                    {item.expected || item.note || item.question || item.id}
                  </span>
                  {item.question && item.expected && (
                    <span className="truncate text-muted-foreground">
                      {item.question}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <Badge variant="outline">
                    {item.status === "fixed"
                      ? t("pages.analytics.statusFixed")
                      : item.status === "dismissed"
                        ? t("pages.analytics.statusDismissed")
                        : t("pages.analytics.statusOpen")}
                  </Badge>
                  {item.status === "open" && (
                    <>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => void updateFeedbackStatus(item, "fixed")}
                      >
                        {t("pages.analytics.markFixed")}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          void updateFeedbackStatus(item, "dismissed")
                        }
                      >
                        {t("pages.analytics.dismiss")}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">
            {t("pages.analytics.rowRules")}
          </h3>
          <div className="flex flex-col gap-1">
            {rowRules.length === 0 ? (
              <span className="text-xs text-muted-foreground">
                {t("pages.analytics.noRules")}
              </span>
            ) : (
              rowRules.map((rule) => (
                <div
                  key={rule.id}
                  className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-xs"
                >
                  <span>
                    {rule.column} · {subjectText(rule.subjectType, rule.subjectId)} ·{" "}
                    {rule.operator} {rule.values.join(", ")}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => void removeRowRule(rule)}
                  >
                    {t("pages.analytics.delete")}
                  </Button>
                </div>
              ))
            )}
          </div>
          <form
            className="grid gap-2 rounded-md border p-2 sm:grid-cols-6"
            onSubmit={submitRowRule}
          >
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={rowForm.fieldId}
              onChange={(event) =>
                setRowForm({ ...rowForm, fieldId: event.target.value })
              }
              required
            >
              <option value="">{t("pages.analytics.field")}</option>
              {detail.fields.map((field) => (
                <option key={field.id} value={field.id}>
                  {field.label || field.column}
                </option>
              ))}
            </select>
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={rowForm.subjectType}
              onChange={(event) => {
                const subjectType = event.target.value
                setRowForm({
                  ...rowForm,
                  subjectType,
                  subjectId: subjectType === "role" ? "user" : "",
                })
              }}
            >
              {SUBJECTS.map((subject) => (
                <option key={subject} value={subject}>
                  {subject === "role"
                    ? t("pages.analytics.subjectRole")
                    : t("pages.analytics.subjectUser")}
                </option>
              ))}
            </select>
            {rowForm.subjectType === "role" ? (
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                value={rowForm.subjectId}
                onChange={(event) =>
                  setRowForm({ ...rowForm, subjectId: event.target.value })
                }
              >
                {ROLES.map((role) => (
                  <option key={role.value} value={role.value}>
                    {t(`pages.analytics.${role.key}`)}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                className="h-8 text-xs"
                placeholder={t("pages.analytics.subjectId")}
                value={rowForm.subjectId}
                onChange={(event) =>
                  setRowForm({ ...rowForm, subjectId: event.target.value })
                }
              />
            )}
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={rowForm.operator}
              onChange={(event) =>
                setRowForm({ ...rowForm, operator: event.target.value })
              }
            >
              {ROW_OPERATORS.map((operator) => (
                <option key={operator} value={operator}>
                  {operator}
                </option>
              ))}
            </select>
            <Input
              className="h-8 text-xs"
              placeholder={t("pages.analytics.values")}
              value={rowForm.values}
              onChange={(event) =>
                setRowForm({ ...rowForm, values: event.target.value })
              }
            />
            <Button type="submit" size="sm" disabled={busy}>
              {t("pages.analytics.addRowRule")}
            </Button>
          </form>
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">
            {t("pages.analytics.columnRules")}
          </h3>
          <div className="flex flex-col gap-1">
            {columnRules.length === 0 ? (
              <span className="text-xs text-muted-foreground">
                {t("pages.analytics.noRules")}
              </span>
            ) : (
              columnRules.map((rule) => (
                <div
                  key={rule.id}
                  className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-xs"
                >
                  <span>
                    {rule.label || rule.column} · {subjectText(rule.subjectType, rule.subjectId)} · {rule.mask}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => void removeColumnRule(rule)}
                  >
                    {t("pages.analytics.delete")}
                  </Button>
                </div>
              ))
            )}
          </div>
          <form
            className="grid gap-2 rounded-md border p-2 sm:grid-cols-5"
            onSubmit={submitColumnRule}
          >
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={columnForm.fieldId}
              onChange={(event) =>
                setColumnForm({ ...columnForm, fieldId: event.target.value })
              }
              required
            >
              <option value="">{t("pages.analytics.field")}</option>
              {detail.fields.map((field) => (
                <option key={field.id} value={field.id}>
                  {field.label || field.column}
                </option>
              ))}
            </select>
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={columnForm.subjectType}
              onChange={(event) => {
                const subjectType = event.target.value
                setColumnForm({
                  ...columnForm,
                  subjectType,
                  subjectId: subjectType === "role" ? "user" : "",
                })
              }}
            >
              {SUBJECTS.map((subject) => (
                <option key={subject} value={subject}>
                  {subject === "role"
                    ? t("pages.analytics.subjectRole")
                    : t("pages.analytics.subjectUser")}
                </option>
              ))}
            </select>
            {columnForm.subjectType === "role" ? (
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                value={columnForm.subjectId}
                onChange={(event) =>
                  setColumnForm({
                    ...columnForm,
                    subjectId: event.target.value,
                  })
                }
              >
                {ROLES.map((role) => (
                  <option key={role.value} value={role.value}>
                    {t(`pages.analytics.${role.key}`)}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                className="h-8 text-xs"
                placeholder={t("pages.analytics.subjectId")}
                value={columnForm.subjectId}
                onChange={(event) =>
                  setColumnForm({
                    ...columnForm,
                    subjectId: event.target.value,
                  })
                }
              />
            )}
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={columnForm.mask}
              onChange={(event) =>
                setColumnForm({ ...columnForm, mask: event.target.value })
              }
            >
              <option value="hidden">{t("pages.analytics.maskHidden")}</option>
              <option value="null">{t("pages.analytics.maskNull")}</option>
            </select>
            <Button type="submit" size="sm" disabled={busy}>
              {t("pages.analytics.addColumnRule")}
            </Button>
          </form>
        </section>

        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium">
              {t("pages.analytics.trustedQueries")}
            </h3>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void runRegression()}
            >
              {t("pages.analytics.runRegression")}
            </Button>
          </div>
          <div className="flex flex-col gap-1">
            {trusted.length === 0 ? (
              <span className="text-xs text-muted-foreground">
                {t("pages.analytics.noTrusted")}
              </span>
            ) : (
              trusted.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-xs"
                >
                  <span className="truncate">
                    {item.question || item.id} · {item.expectedRows.length}{" "}
                    {t("pages.analytics.rows")}
                  </span>
                  <div className="flex items-center gap-1">
                    <Badge variant="outline">
                      {item.status === "active"
                        ? t("pages.analytics.statusActive")
                        : t("pages.analytics.statusDisabled")}
                    </Badge>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => void toggleTrusted(item)}
                    >
                      {item.status === "active"
                        ? t("pages.analytics.disable")
                        : t("pages.analytics.enable")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => void removeTrusted(item)}
                    >
                      {t("pages.analytics.delete")}
                    </Button>
                  </div>
                </div>
              ))
            )}
          </div>

          {report && (
            <div className="rounded-md border p-2 text-xs">
              <div className="mb-1 flex gap-3">
                <span>
                  {t("pages.analytics.regressionResult")}: {report.passed}/
                  {report.total}
                </span>
                {report.failed > 0 && (
                  <span className="text-destructive">
                    {t("pages.analytics.failed")} {report.failed}
                  </span>
                )}
              </div>
              <div className="flex max-h-40 flex-col gap-1 overflow-auto">
                {report.items.map((item) => (
                  <div key={item.id} className="flex gap-2">
                    <span
                      className={
                        item.status === "passed"
                          ? "text-emerald-600"
                          : "text-destructive"
                      }
                    >
                      {item.status === "passed"
                        ? t("pages.analytics.passed")
                        : t("pages.analytics.failed")}
                    </span>
                    <span className="truncate">
                      {item.question || item.id}
                      {item.error ? ` · ${item.error}` : ""}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </DialogContent>
    </Dialog>
  )
}

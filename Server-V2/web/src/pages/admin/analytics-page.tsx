import { useEffect, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { AnalyticsGovernanceDialog } from "@/pages/admin/analytics-governance-dialog"
import { AnalyticsReleaseDialog } from "@/pages/admin/analytics-release-dialog"
import {
  analyticsApi,
  type AnalyticsDataset,
  type AnalyticsDatasetDetail,
  type AnalyticsDataSource,
  type AnalyticsDiagnosis,
  type AnalyticsField,
  type AnalyticsMetric,
  type AnalyticsPlan,
  type AnalyticsQueryResult,
} from "@/lib/analytics-api"

const ROLES = ["dimension", "identifier", "fact", "time", "filter"] as const
const AGGREGATIONS = [
  "sum",
  "avg",
  "min",
  "max",
  "count",
  "count_distinct",
] as const
const GRAINS = ["day", "week", "month", "quarter", "year"] as const

type SourceForm = {
  name: string
  kind: string
  host: string
  port: string
  database: string
  username: string
  password: string
  sslMode: string
}

type DatasetForm = {
  schema: string
  table: string
  label: string
}

type MetricForm = {
  id?: string
  name: string
  label: string
  expression: string
  aggregation: string
  unit: string
  description: string
}

const EMPTY_SOURCE: SourceForm = {
  name: "",
  kind: "postgres",
  host: "",
  port: "5432",
  database: "",
  username: "",
  password: "",
  sslMode: "disable",
}

const EMPTY_DATASET: DatasetForm = { schema: "public", table: "", label: "" }

const EMPTY_METRIC: MetricForm = {
  name: "",
  label: "",
  expression: "",
  aggregation: "sum",
  unit: "",
  description: "",
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "—"
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}

function roleLabelKey(role: string): string {
  return ROLES.includes(role as (typeof ROLES)[number]) ? role : "dimension"
}

export function AnalyticsPage() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()

  const [sources, setSources] = useState<AnalyticsDataSource[]>([])
  const [sourceId, setSourceId] = useState("")
  const [sourceLoading, setSourceLoading] = useState(true)
  const [sourceRevision, setSourceRevision] = useState(0)

  const [datasets, setDatasets] = useState<AnalyticsDataset[]>([])
  const [datasetId, setDatasetId] = useState("")
  const [datasetLoading, setDatasetLoading] = useState(false)
  const [datasetRevision, setDatasetRevision] = useState(0)

  const [detail, setDetail] = useState<AnalyticsDatasetDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailRevision, setDetailRevision] = useState(0)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  const [sourceForm, setSourceForm] = useState<SourceForm | null>(null)
  const [datasetForm, setDatasetForm] = useState<DatasetForm | null>(null)
  const [metricForm, setMetricForm] = useState<MetricForm | null>(null)
  const [queryOpen, setQueryOpen] = useState(false)
  const [governanceOpen, setGovernanceOpen] = useState(false)
  const [releaseOpen, setReleaseOpen] = useState(false)
  const [trustedQuestion, setTrustedQuestion] = useState("")
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [feedbackExpected, setFeedbackExpected] = useState("")
  const [feedbackNote, setFeedbackNote] = useState("")
  const [diagnosis, setDiagnosis] = useState<AnalyticsDiagnosis | null>(null)

  const [selectedMetrics, setSelectedMetrics] = useState<string[]>([])
  const [selectedDims, setSelectedDims] = useState<string[]>([])
  const [timeColumn, setTimeColumn] = useState("")
  const [timeStart, setTimeStart] = useState("")
  const [timeEnd, setTimeEnd] = useState("")
  const [grain, setGrain] = useState("day")
  const [running, setRunning] = useState(false)
  const [askQuestion, setAskQuestion] = useState("")
  const [asking, setAsking] = useState(false)
  const [result, setResult] = useState<AnalyticsQueryResult | null>(null)
  const activeSource = sources.find((item) => item.id === sourceId)

  useEffect(() => {
    let cancelled = false
    analyticsApi
      .listDataSources()
      .then((items) => {
        if (cancelled) return
        setSources(items)
        setSourceId((current) =>
          items.some((item) => item.id === current)
            ? current
            : (items[0]?.id ?? "")
        )
        if (items.length > 0) {
          setDatasetLoading(true)
        } else {
          setDatasetLoading(false)
          setDetailLoading(false)
        }
      })
      .catch((reason) => {
        if (!cancelled) setError(messageOf(reason))
      })
      .finally(() => {
        if (!cancelled) setSourceLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [sourceRevision])

  useEffect(() => {
    if (!sourceId) return
    let cancelled = false
    analyticsApi
      .listDatasets(sourceId)
      .then((items) => {
        if (cancelled) return
        setDatasets(items)
        setDetailLoading(items.length > 0)
        setDatasetId((current) =>
          items.some((item) => item.id === current)
            ? current
            : (items[0]?.id ?? "")
        )
      })
      .catch((reason) => {
        if (!cancelled) setError(messageOf(reason))
      })
      .finally(() => {
        if (!cancelled) setDatasetLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [sourceId, datasetRevision])

  useEffect(() => {
    if (!datasetId) return
    let cancelled = false
    analyticsApi
      .getDataset(datasetId)
      .then((data) => {
        if (cancelled) return
        setDetail(data)
        setSelectedMetrics(
          data.metrics
            .filter((metric) => metric.status === "active")
            .slice(0, 1)
            .map((metric) => metric.name)
        )
        setSelectedDims(
          data.fields
            .filter((field) => field.role === "dimension")
            .slice(0, 1)
            .map((field) => field.column)
        )
        setTimeColumn(data.dataset.timeField ?? "")
        setGrain(data.dataset.grain || "day")
        setTimeStart("")
        setTimeEnd("")
        setResult(null)
      })
      .catch((reason) => {
        if (!cancelled) setError(messageOf(reason))
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [datasetId, detailRevision])

  const selectSource = (id: string) => {
    setSourceId(id)
    setDatasets([])
    setDatasetId("")
    setDatasetLoading(true)
    setDetail(null)
    setDetailLoading(false)
    setResult(null)
  }

  const selectDataset = (id: string) => {
    setDatasetId(id)
    setDetail(null)
    setDetailLoading(true)
    setResult(null)
  }

  const activeMetrics =
    detail?.metrics.filter((m) => m.status === "active") ?? []
  const timeFields = detail?.fields.filter((f) => f.role === "time") ?? []

  const openSourceDialog = () => {
    setSourceForm({ ...EMPTY_SOURCE })
  }

  const submitSource = async (event: FormEvent) => {
    event.preventDefault()
    if (!sourceForm) return
    setBusy(true)
    try {
      const created = await analyticsApi.createDataSource({
        name: sourceForm.name.trim(),
        kind: sourceForm.kind,
        host: sourceForm.host.trim(),
        port:
          Number(sourceForm.port) ||
          (sourceForm.kind === "mysql" ? 3306 : 5432),
        database: sourceForm.database.trim(),
        username: sourceForm.username.trim(),
        password: sourceForm.password,
        sslMode: sourceForm.sslMode,
      })
      setSourceForm(null)
      setSourceRevision((value) => value + 1)
      selectSource(created.id)
      showToast({ status: "success", title: t("pages.analytics.created") })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const testSource = async (source: AnalyticsDataSource) => {
    setBusy(true)
    try {
      await analyticsApi.testDataSource(source.id)
      showToast({ status: "success", title: t("pages.analytics.tested") })
      setSourceRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
      setSourceRevision((value) => value + 1)
    } finally {
      setBusy(false)
    }
  }

  const submitDataset = async (event: FormEvent) => {
    event.preventDefault()
    if (!datasetForm || !sourceId) return
    setBusy(true)
    try {
      const created = await analyticsApi.createDataset({
        dataSourceId: sourceId,
        schema: datasetForm.schema.trim() || "public",
        table: datasetForm.table.trim(),
        label: datasetForm.label.trim(),
      })
      setDatasetForm(null)
      setDatasetRevision((value) => value + 1)
      selectDataset(created.dataset.id)
      showToast({ status: "success", title: t("pages.analytics.created") })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const patchField = async (
    field: AnalyticsField,
    patch: { role?: string; label?: string }
  ) => {
    try {
      const updated = await analyticsApi.updateField(field.id, patch)
      setDetail((current) =>
        current
          ? {
              ...current,
              fields: current.fields.map((item) =>
                item.id === updated.id ? updated : item
              ),
            }
          : current
      )
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    }
  }

  const openMetricDialog = (metric?: AnalyticsMetric) => {
    if (!metric) {
      setMetricForm({ ...EMPTY_METRIC })
      return
    }
    setMetricForm({
      id: metric.id,
      name: metric.name,
      label: metric.label,
      expression: metric.expression,
      aggregation: metric.aggregation,
      unit: metric.unit ?? "",
      description: metric.description ?? "",
    })
  }

  const submitMetric = async (event: FormEvent) => {
    event.preventDefault()
    if (!metricForm || !detail) return
    setBusy(true)
    try {
      if (metricForm.id) {
        await analyticsApi.updateMetric(metricForm.id, {
          name: metricForm.name.trim(),
          label: metricForm.label.trim(),
          expression: metricForm.expression.trim(),
          aggregation: metricForm.aggregation,
          unit: metricForm.unit.trim(),
          description: metricForm.description.trim(),
          status: "active",
        })
      } else {
        await analyticsApi.createMetric(detail.dataset.id, {
          name: metricForm.name.trim(),
          label: metricForm.label.trim(),
          expression: metricForm.expression.trim(),
          aggregation: metricForm.aggregation,
          unit: metricForm.unit.trim(),
          description: metricForm.description.trim(),
        })
      }
      setMetricForm(null)
      setDetailRevision((value) => value + 1)
      showToast({ status: "success", title: t("pages.analytics.saved") })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const deleteMetric = async (metric: AnalyticsMetric) => {
    if (!window.confirm(t("pages.analytics.confirmDeleteMetric"))) return
    try {
      await analyticsApi.deleteMetric(metric.id)
      setDetailRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    }
  }

  const toggle = (list: string[], value: string): string[] =>
    list.includes(value)
      ? list.filter((item) => item !== value)
      : [...list, value]

  const ask = async () => {
    if (!detail) {
      showToast({ status: "error", title: t("pages.analytics.needDataset") })
      return
    }
    const question = askQuestion.trim()
    if (!question) {
      showToast({ status: "error", title: t("pages.analytics.needQuestion") })
      return
    }
    setAsking(true)
    setResult(null)
    setDiagnosis(null)
    setFeedbackOpen(false)
    try {
      const data = await analyticsApi.ask({
        dataSourceId: detail.dataset.dataSourceId,
        datasetId: detail.dataset.id,
        question,
      })
      setResult(data)
      setAskQuestion("")
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setAsking(false)
    }
  }

  const runPlan = async () => {
    if (!detail) {
      showToast({ status: "error", title: t("pages.analytics.needDataset") })
      return
    }
    if (selectedMetrics.length === 0) {
      showToast({ status: "error", title: t("pages.analytics.needMetric") })
      return
    }
    const plan: AnalyticsPlan = {
      metrics: selectedMetrics.map((name) => ({ name })),
      dimensions: selectedDims.map((name) => ({ name })),
      limit: 1000,
    }
    if (timeColumn && (timeStart || timeEnd)) {
      plan.timeRange = {
        field: timeColumn,
        start: timeStart || undefined,
        end: timeEnd || undefined,
        grain,
      }
    }
    setRunning(true)
    setResult(null)
    setDiagnosis(null)
    setFeedbackOpen(false)
    try {
      const data = await analyticsApi.runPlan({
        dataSourceId: detail.dataset.dataSourceId,
        datasetId: detail.dataset.id,
        plan,
      })
      setResult(data)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setRunning(false)
    }
  }

  const saveTrusted = async () => {
    if (!detail || !result) return
    setBusy(true)
    try {
      await analyticsApi.createTrustedQuery(detail.dataset.id, {
        queryId: result.queryId,
        question: trustedQuestion.trim(),
      })
      setTrustedQuestion("")
      showToast({
        status: "success",
        title: t("pages.analytics.trustedSaved"),
      })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const submitFeedback = async () => {
    if (!result) return
    if (!feedbackExpected.trim() && !feedbackNote.trim()) {
      showToast({ status: "error", title: t("pages.analytics.required") })
      return
    }
    setBusy(true)
    try {
      await analyticsApi.submitFeedback(result.queryId, {
        expected: feedbackExpected.trim(),
        note: feedbackNote.trim(),
      })
      setFeedbackOpen(false)
      setFeedbackExpected("")
      setFeedbackNote("")
      showToast({
        status: "success",
        title: t("pages.analytics.feedbackSaved"),
      })
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const runDiagnosis = async () => {
    if (!result) return
    setBusy(true)
    try {
      setDiagnosis(await analyticsApi.diagnoseQuery(result.queryId))
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-4 p-4 pt-px md:h-[calc(100vh-5rem)] md:overflow-hidden">
      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      )}
      <div className="grid min-h-0 flex-1 gap-4 xl:grid-cols-[280px_280px_minmax(0,1fr)]">
        <Card className="min-h-0">
          <CardContent className="flex min-h-0 flex-1 flex-col gap-3 px-0">
            <div className="flex items-center justify-between px-[var(--card-spacing)]">
              <h2 className="text-sm font-medium">
                {t("pages.analytics.sources")}
              </h2>
              <Button type="button" size="xs" onClick={openSourceDialog}>
                {t("pages.analytics.newSource")}
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-[var(--card-spacing)]">
              {sourceLoading ? (
                <p className="text-sm text-muted-foreground">
                  {t("pages.analytics.loading")}
                </p>
              ) : sources.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("pages.analytics.emptySources")}
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {sources.map((source) => (
                    <li key={source.id}>
                      <div
                        className={`rounded-md border transition ${
                          sourceId === source.id
                            ? "border-primary bg-primary/5"
                            : "border-border hover:bg-muted/50"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => selectSource(source.id)}
                          className="w-full px-3 pt-2 text-left"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium">
                              {source.name}
                            </span>
                            <Badge variant="outline">{source.status}</Badge>
                          </div>
                          <div className="mt-1 truncate text-xs text-muted-foreground">
                            {source.kind || "postgres"} · {source.host}:
                            {source.port}/{source.database}
                          </div>
                          {source.lastError && (
                            <div className="mt-1 truncate text-xs text-destructive">
                              {source.lastError}
                            </div>
                          )}
                        </button>
                        <div className="px-3 pb-2 pt-2">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void testSource(source)}
                          >
                            {t("pages.analytics.test")}
                          </Button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="min-h-0">
          <CardContent className="flex min-h-0 flex-1 flex-col gap-3 px-0">
            <div className="flex items-center justify-between px-[var(--card-spacing)]">
              <h2 className="text-sm font-medium">
                {t("pages.analytics.datasets")}
              </h2>
              <Button
                type="button"
                size="xs"
                disabled={!sourceId}
                onClick={() =>
                  setDatasetForm({
                    ...EMPTY_DATASET,
                    schema:
                      activeSource?.kind === "mysql"
                        ? activeSource.database
                        : EMPTY_DATASET.schema,
                  })
                }
              >
                {t("pages.analytics.newDataset")}
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-[var(--card-spacing)]">
              {datasetLoading ? (
                <p className="text-sm text-muted-foreground">
                  {t("pages.analytics.loading")}
                </p>
              ) : datasets.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("pages.analytics.emptyDatasets")}
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {datasets.map((dataset) => (
                    <li key={dataset.id}>
                      <button
                        type="button"
                        onClick={() => selectDataset(dataset.id)}
                        className={`w-full rounded-md border px-3 py-2 text-left transition ${
                          datasetId === dataset.id
                            ? "border-primary bg-primary/5"
                            : "border-border hover:bg-muted/50"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium">
                            {dataset.label || dataset.table}
                          </span>
                          <Badge variant="outline">
                            {dataset.status === "published"
                              ? t("pages.analytics.published")
                              : t("pages.analytics.draft")}
                          </Badge>
                        </div>
                        <div className="mt-1 truncate text-xs text-muted-foreground">
                          {dataset.schema}.{dataset.table}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="min-h-0">
          <CardContent className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto">
            {detailLoading ? (
              <p className="text-sm text-muted-foreground">
                {t("pages.analytics.loading")}
              </p>
            ) : !detail ? (
              <p className="text-sm text-muted-foreground">
                {t("pages.analytics.emptyModel")}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-medium">
                      {detail.dataset.label || detail.dataset.table}
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      {detail.dataset.schema}.{detail.dataset.table}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">
                      {detail.dataset.status === "published"
                        ? t("pages.analytics.published")
                        : detail.dataset.status === "pending"
                          ? t("pages.analytics.statusPending")
                          : t("pages.analytics.draft")}
                    </Badge>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setReleaseOpen(true)}
                    >
                      {t("pages.analytics.release")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setGovernanceOpen(true)}
                    >
                      {t("pages.analytics.governance")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setQueryOpen(true)}
                    >
                      {t("pages.analytics.query")}
                    </Button>
                  </div>
                </div>

                <div>
                  <h3 className="mb-2 text-sm font-medium">
                    {t("pages.analytics.model")}
                  </h3>
                  <div className="overflow-auto rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("pages.analytics.column")}</TableHead>
                          <TableHead>{t("pages.analytics.dataType")}</TableHead>
                          <TableHead>{t("pages.analytics.label")}</TableHead>
                          <TableHead>{t("pages.analytics.role")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {detail.fields.map((field) => (
                          <TableRow key={field.id}>
                            <TableCell className="font-mono text-xs">
                              {field.column}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {field.dataType}
                            </TableCell>
                            <TableCell>
                              <Input
                                defaultValue={field.label}
                                className="h-8"
                                onBlur={(event) => {
                                  const label = event.target.value.trim()
                                  if (label && label !== field.label) {
                                    void patchField(field, { label })
                                  }
                                }}
                              />
                            </TableCell>
                            <TableCell>
                              <select
                                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                                value={field.role}
                                onChange={(event) =>
                                  void patchField(field, {
                                    role: event.target.value,
                                  })
                                }
                              >
                                {ROLES.map((role) => (
                                  <option key={role} value={role}>
                                    {t(`pages.analytics.${roleLabelKey(role)}`)}
                                  </option>
                                ))}
                              </select>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-sm font-medium">
                      {t("pages.analytics.metrics")}
                    </h3>
                    <Button
                      type="button"
                      size="xs"
                      onClick={() => openMetricDialog()}
                    >
                      {t("pages.analytics.addMetric")}
                    </Button>
                  </div>
                  {detail.metrics.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {t("pages.analytics.emptyMetrics")}
                    </p>
                  ) : (
                    <div className="overflow-auto rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>
                              {t("pages.analytics.metricLabel")}
                            </TableHead>
                            <TableHead>
                              {t("pages.analytics.expression")}
                            </TableHead>
                            <TableHead>
                              {t("pages.analytics.aggregation")}
                            </TableHead>
                            <TableHead className="text-end">
                              {t("pages.analytics.status")}
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {detail.metrics.map((metric) => (
                            <TableRow key={metric.id}>
                              <TableCell>
                                <div className="text-sm">
                                  {metric.label || metric.name}
                                </div>
                                <div className="font-mono text-xs text-muted-foreground">
                                  {metric.name}
                                </div>
                              </TableCell>
                              <TableCell className="font-mono text-xs">
                                {metric.expression}
                              </TableCell>
                              <TableCell className="text-xs">
                                {metric.aggregation}
                              </TableCell>
                              <TableCell>
                                <div className="flex justify-end gap-1">
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => openMetricDialog(metric)}
                                  >
                                    {t("pages.analytics.editMetric")}
                                  </Button>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => void deleteMetric(metric)}
                                  >
                                    {t("pages.analytics.delete")}
                                  </Button>
                                </div>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Dialog
        open={sourceForm !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setSourceForm(null)
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("pages.analytics.newSource")}</DialogTitle>
          </DialogHeader>
          {sourceForm && (
            <form className="flex flex-col gap-4" onSubmit={submitSource}>
              <FieldGroup className="gap-3">
                <Field>
                  <FieldLabel>{t("pages.analytics.sourceName")}</FieldLabel>
                  <Input
                    value={sourceForm.name}
                    onChange={(event) =>
                      setSourceForm({ ...sourceForm, name: event.target.value })
                    }
                    required
                  />
                </Field>
                <Field>
                  <FieldLabel>{t("pages.analytics.sourceKind")}</FieldLabel>
                  <select
                    className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                    value={sourceForm.kind}
                    onChange={(event) => {
                      const kind = event.target.value
                      const defaultPort = kind === "mysql" ? "3306" : "5432"
                      setSourceForm({
                        ...sourceForm,
                        kind,
                        port:
                          sourceForm.port === "5432" ||
                          sourceForm.port === "3306"
                            ? defaultPort
                            : sourceForm.port,
                      })
                    }}
                  >
                    <option value="postgres">
                      {t("pages.analytics.kindPostgres")}
                    </option>
                    <option value="mysql">
                      {t("pages.analytics.kindMysql")}
                    </option>
                  </select>
                </Field>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <Field>
                      <FieldLabel>{t("pages.analytics.host")}</FieldLabel>
                      <Input
                        value={sourceForm.host}
                        onChange={(event) =>
                          setSourceForm({
                            ...sourceForm,
                            host: event.target.value,
                          })
                        }
                        required
                      />
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel>{t("pages.analytics.port")}</FieldLabel>
                    <Input
                      value={sourceForm.port}
                      inputMode="numeric"
                      onChange={(event) =>
                        setSourceForm({
                          ...sourceForm,
                          port: event.target.value,
                        })
                      }
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel>{t("pages.analytics.database")}</FieldLabel>
                  <Input
                    value={sourceForm.database}
                    onChange={(event) =>
                      setSourceForm({
                        ...sourceForm,
                        database: event.target.value,
                      })
                    }
                    required
                  />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel>{t("pages.analytics.username")}</FieldLabel>
                    <Input
                      value={sourceForm.username}
                      onChange={(event) =>
                        setSourceForm({
                          ...sourceForm,
                          username: event.target.value,
                        })
                      }
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel>{t("pages.analytics.password")}</FieldLabel>
                    <Input
                      type="password"
                      value={sourceForm.password}
                      onChange={(event) =>
                        setSourceForm({
                          ...sourceForm,
                          password: event.target.value,
                        })
                      }
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel>{t("pages.analytics.sslMode")}</FieldLabel>
                  <select
                    className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                    value={sourceForm.sslMode}
                    onChange={(event) =>
                      setSourceForm({
                        ...sourceForm,
                        sslMode: event.target.value,
                      })
                    }
                  >
                    {["disable", "require", "verify-ca", "verify-full"].map(
                      (mode) => (
                        <option key={mode} value={mode}>
                          {mode}
                        </option>
                      )
                    )}
                  </select>
                </Field>
                <p className="text-xs text-muted-foreground">
                  {t("pages.analytics.sourceHint")}
                </p>
              </FieldGroup>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSourceForm(null)}
                  disabled={busy}
                >
                  {t("pages.analytics.cancel")}
                </Button>
                <Button type="submit" disabled={busy}>
                  {t("pages.analytics.create")}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={datasetForm !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setDatasetForm(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("pages.analytics.newDataset")}</DialogTitle>
          </DialogHeader>
          {datasetForm && (
            <form className="flex flex-col gap-4" onSubmit={submitDataset}>
              <FieldGroup className="gap-3">
                <Field>
                  <FieldLabel>{t("pages.analytics.schema")}</FieldLabel>
                  <Input
                    value={datasetForm.schema}
                    onChange={(event) =>
                      setDatasetForm({
                        ...datasetForm,
                        schema: event.target.value,
                      })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel>{t("pages.analytics.table")}</FieldLabel>
                  <Input
                    value={datasetForm.table}
                    onChange={(event) =>
                      setDatasetForm({
                        ...datasetForm,
                        table: event.target.value,
                      })
                    }
                    required
                  />
                </Field>
                <Field>
                  <FieldLabel>{t("pages.analytics.datasetLabel")}</FieldLabel>
                  <Input
                    value={datasetForm.label}
                    placeholder={datasetForm.table}
                    onChange={(event) =>
                      setDatasetForm({
                        ...datasetForm,
                        label: event.target.value,
                      })
                    }
                  />
                </Field>
              </FieldGroup>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setDatasetForm(null)}
                  disabled={busy}
                >
                  {t("pages.analytics.cancel")}
                </Button>
                <Button type="submit" disabled={busy}>
                  {t("pages.analytics.create")}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={metricForm !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setMetricForm(null)
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {metricForm?.id
                ? t("pages.analytics.editMetric")
                : t("pages.analytics.addMetric")}
            </DialogTitle>
          </DialogHeader>
          {metricForm && (
            <form className="flex flex-col gap-4" onSubmit={submitMetric}>
              <FieldGroup className="gap-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel>{t("pages.analytics.metricName")}</FieldLabel>
                    <Input
                      value={metricForm.name}
                      placeholder="sales"
                      onChange={(event) =>
                        setMetricForm({
                          ...metricForm,
                          name: event.target.value,
                        })
                      }
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel>{t("pages.analytics.metricLabel")}</FieldLabel>
                    <Input
                      value={metricForm.label}
                      placeholder={t("pages.analytics.metricLabel")}
                      onChange={(event) =>
                        setMetricForm({
                          ...metricForm,
                          label: event.target.value,
                        })
                      }
                    />
                  </Field>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <Field>
                      <FieldLabel>{t("pages.analytics.expression")}</FieldLabel>
                      <Input
                        value={metricForm.expression}
                        placeholder="amount"
                        onChange={(event) =>
                          setMetricForm({
                            ...metricForm,
                            expression: event.target.value,
                          })
                        }
                        required
                      />
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel>{t("pages.analytics.aggregation")}</FieldLabel>
                    <select
                      className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                      value={metricForm.aggregation}
                      onChange={(event) =>
                        setMetricForm({
                          ...metricForm,
                          aggregation: event.target.value,
                        })
                      }
                    >
                      {AGGREGATIONS.map((aggregation) => (
                        <option key={aggregation} value={aggregation}>
                          {t(
                            `pages.analytics.aggregation${aggregation
                              .split("_")
                              .map(
                                (part) =>
                                  part.charAt(0).toUpperCase() + part.slice(1)
                              )
                              .join("")}`
                          )}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                <Field>
                  <FieldLabel>{t("pages.analytics.unit")}</FieldLabel>
                  <Input
                    value={metricForm.unit}
                    onChange={(event) =>
                      setMetricForm({
                        ...metricForm,
                        unit: event.target.value,
                      })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel>{t("pages.analytics.metricDescription")}</FieldLabel>
                  <Textarea
                    value={metricForm.description}
                    rows={2}
                    onChange={(event) =>
                      setMetricForm({
                        ...metricForm,
                        description: event.target.value,
                      })
                    }
                  />
                </Field>
                <p className="text-xs text-muted-foreground">
                  {t("pages.analytics.metricHint")}
                </p>
              </FieldGroup>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setMetricForm(null)}
                  disabled={busy}
                >
                  {t("pages.analytics.cancel")}
                </Button>
                <Button type="submit" disabled={busy}>
                  {t("pages.analytics.save")}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={queryOpen} onOpenChange={setQueryOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              {t("pages.analytics.query")}
              {detail
                ? ` · ${detail.dataset.label || detail.dataset.table}`
                : ""}
            </DialogTitle>
          </DialogHeader>

          <div className="rounded-lg border bg-muted/30 p-3">
            <label className="mb-2 block text-sm font-medium">
              {t("pages.analytics.askLabel")}
            </label>
            <div className="flex gap-2">
              <Input
                value={askQuestion}
                onChange={(event) => setAskQuestion(event.target.value)}
                placeholder={t("pages.analytics.askPlaceholder")}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void ask()
                }}
              />
              <Button
                type="button"
                onClick={() => void ask()}
                disabled={asking || !askQuestion.trim()}
              >
                {asking
                  ? t("pages.analytics.asking")
                  : t("pages.analytics.ask")}
              </Button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("pages.analytics.askHint")}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h3 className="mb-2 text-sm font-medium">
                {t("pages.analytics.selectMetrics")}
              </h3>
              <div className="flex max-h-48 flex-col gap-1 overflow-auto rounded-md border p-2">
                {activeMetrics.length === 0 ? (
                  <span className="text-xs text-muted-foreground">
                    {t("pages.analytics.emptyMetrics")}
                  </span>
                ) : (
                  activeMetrics.map((metric) => (
                    <label
                      key={metric.id}
                      className="flex items-center gap-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={selectedMetrics.includes(metric.name)}
                        onChange={() =>
                          setSelectedMetrics((current) =>
                            toggle(current, metric.name)
                          )
                        }
                      />
                      <span>{metric.label || metric.name}</span>
                    </label>
                  ))
                )}
              </div>
            </div>
            <div>
              <h3 className="mb-2 text-sm font-medium">
                {t("pages.analytics.selectDimensions")}
              </h3>
              <div className="flex max-h-48 flex-col gap-1 overflow-auto rounded-md border p-2">
                {detail?.fields.filter((field) => field.role !== "fact")
                  .length ? (
                  detail.fields
                    .filter((field) => field.role !== "fact")
                    .map((field) => (
                      <label
                        key={field.id}
                        className="flex items-center gap-2 text-sm"
                      >
                        <input
                          type="checkbox"
                          checked={selectedDims.includes(field.column)}
                          onChange={() =>
                            setSelectedDims((current) =>
                              toggle(current, field.column)
                            )
                          }
                        />
                        <span>{field.label || field.column}</span>
                      </label>
                    ))
                ) : (
                  <span className="text-xs text-muted-foreground">—</span>
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                {t("pages.analytics.timeField")}
              </label>
              <select
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                value={timeColumn}
                onChange={(event) => setTimeColumn(event.target.value)}
              >
                <option value="">—</option>
                {timeFields.map((field) => (
                  <option key={field.id} value={field.column}>
                    {field.label || field.column}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                {t("pages.analytics.start")}
              </label>
              <Input
                type="date"
                value={timeStart}
                onChange={(event) => setTimeStart(event.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                {t("pages.analytics.end")}
              </label>
              <Input
                type="date"
                value={timeEnd}
                onChange={(event) => setTimeEnd(event.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                {t("pages.analytics.grain")}
              </label>
              <select
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                value={grain}
                onChange={(event) => setGrain(event.target.value)}
              >
                {GRAINS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {t("pages.analytics.queryHint")}
            </p>
            <Button
              type="button"
              onClick={() => void runPlan()}
              disabled={running}
            >
              {running
                ? t("pages.analytics.running")
                : t("pages.analytics.run")}
            </Button>
          </div>

          {result && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                <span>
                  {result.rows.length} {t("pages.analytics.rows")}
                </span>
                <span>
                  {t("pages.analytics.elapsed")}: {result.elapsedMs} ms
                </span>
                {result.truncated && (
                  <Badge variant="warningOutline">
                    {t("pages.analytics.truncated")}
                  </Badge>
                )}
                <div className="ml-auto flex gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void runDiagnosis()}
                  >
                    {t("pages.analytics.diagnosis")}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setFeedbackOpen((open) => !open)}
                  >
                    {t("pages.analytics.feedback")}
                  </Button>
                </div>
              </div>

              {diagnosis && (
                <div className="rounded-md border bg-muted/30 p-2 text-xs">
                  <div className="mb-1 font-medium">
                    {t("pages.analytics.diagnosis")}
                  </div>
                  {diagnosis.hints.length === 0 ? (
                    <p className="text-muted-foreground">
                      {t("pages.analytics.diagnosisEmpty")}
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-1">
                      {diagnosis.hints.map((hint, hintIndex) => (
                        <li
                          key={`${hint.code}-${hintIndex}`}
                          className={
                            hint.level === "error"
                              ? "text-destructive"
                              : hint.level === "warn"
                                ? "text-amber-600"
                                : "text-muted-foreground"
                          }
                        >
                          {hint.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {feedbackOpen && (
                <div className="flex flex-col gap-2 rounded-md border p-2">
                  <Textarea
                    className="min-h-16 text-xs"
                    placeholder={t("pages.analytics.feedbackExpected")}
                    value={feedbackExpected}
                    onChange={(event) =>
                      setFeedbackExpected(event.target.value)
                    }
                  />
                  <Input
                    className="h-8 text-xs"
                    placeholder={t("pages.analytics.feedbackNote")}
                    value={feedbackNote}
                    onChange={(event) => setFeedbackNote(event.target.value)}
                  />
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setFeedbackOpen(false)}
                    >
                      {t("pages.analytics.cancel")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => void submitFeedback()}
                    >
                      {t("pages.analytics.feedbackSubmit")}
                    </Button>
                  </div>
                </div>
              )}
              <div className="max-h-80 overflow-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {result.columns.map((column) => (
                        <TableHead key={column.name}>{column.name}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.rows.slice(0, 200).map((row, rowIndex) => (
                      <TableRow key={rowIndex}>
                        {row.map((cell, cellIndex) => (
                          <TableCell key={cellIndex} className="text-xs">
                            {formatCell(cell)}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <details className="text-xs">
                <summary className="cursor-pointer text-muted-foreground">
                  {t("pages.analytics.sql")}
                </summary>
                <pre className="mt-2 overflow-auto rounded-md bg-muted p-3 font-mono text-[11px]">
                  {result.sql}
                </pre>
              </details>
              <div className="flex flex-wrap items-center gap-2 border-t pt-2">
                <Input
                  className="h-8 max-w-xs text-xs"
                  placeholder={t("pages.analytics.trustedQuestion")}
                  value={trustedQuestion}
                  onChange={(event) => setTrustedQuestion(event.target.value)}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void saveTrusted()}
                >
                  {t("pages.analytics.trustedAdd")}
                </Button>
                <a
                  className="text-xs underline"
                  href={`/api/admin/v1/analytics/queries/${result.queryId}/export.csv`}
                >
                  {t("pages.analytics.exportCsv")}
                </a>
              </div>
            </div>
          )}
          {!result && !running && (
            <p className="text-xs text-muted-foreground">
              {t("pages.analytics.noResult")}
            </p>
          )}
        </DialogContent>
      </Dialog>

      {detail && (
        <AnalyticsGovernanceDialog
          key={detail.dataset.id}
          open={governanceOpen}
          onOpenChange={setGovernanceOpen}
          detail={detail}
        />
      )}
      {detail && (
        <AnalyticsReleaseDialog
          key={`release-${detail.dataset.id}`}
          open={releaseOpen}
          onOpenChange={setReleaseOpen}
          detail={detail}
          onChanged={() => setDetailRevision((value) => value + 1)}
        />
      )}
    </section>
  )
}

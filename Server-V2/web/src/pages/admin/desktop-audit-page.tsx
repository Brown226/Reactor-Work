import { useEffect, useMemo, useState, type FormEvent } from "react"
import { Search02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { DatePickerField } from "@/components/date-picker-field"
import { TableLoadError } from "@/components/table-load-error"
import { TableLoading } from "@/components/table-loading"
import { TablePagination } from "@/components/table-pagination"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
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
import { useTableQuery } from "@/hooks/use-table-query"
import { endOfLocalDay, startOfLocalDay } from "@/lib/date-range"
import {
  listDesktopAudit,
  type DesktopAuditCount,
  type DesktopAuditEvent,
} from "@/lib/reactor-batch2-api"
import { queryDate } from "@/lib/table-query"

const PAGE_SIZE = 50
const QUERY_KEYS = ["action", "uid", "from", "to"] as const

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function resultVariant(
  result: string
): "successOutline" | "destructiveOutline" | "outline" {
  const normalized = result.toLowerCase()
  if (
    normalized === "success" ||
    normalized === "allowed" ||
    normalized === "allow"
  ) {
    return "successOutline"
  }
  if (
    normalized === "failed" ||
    normalized === "failure" ||
    normalized === "denied" ||
    normalized === "blocked" ||
    normalized === "error"
  ) {
    return "destructiveOutline"
  }
  return "outline"
}

function totalTokens(event: DesktopAuditEvent): number | null {
  if (event.totalTokens !== null) return event.totalTokens
  if (event.inputTokens === null && event.outputTokens === null) return null
  return (event.inputTokens ?? 0) + (event.outputTokens ?? 0)
}

function AuditStatCard({
  title,
  items,
  emptyLabel,
}: {
  title: string
  items: DesktopAuditCount[]
  emptyLabel: string
}) {
  const max = items.reduce((value, item) => Math.max(value, item.count), 0)
  return (
    <div className="min-w-0 rounded-lg border p-3">
      <p className="mb-2 text-xs font-medium text-muted-foreground">{title}</p>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">{emptyLabel}</p>
      ) : (
        <ul className="space-y-1.5">
          {items.slice(0, 5).map((item) => (
            <li key={item.key} className="flex items-center gap-2 text-xs">
              <span className="w-28 shrink-0 truncate" title={item.key}>
                {item.key}
              </span>
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full rounded-full bg-primary"
                  style={{
                    width: `${max > 0 ? Math.max(4, Math.round((item.count / max) * 100)) : 0}%`,
                  }}
                />
              </span>
              <span className="w-10 shrink-0 text-end tabular-nums">
                {item.count}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function DesktopAuditPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const tableQuery = useTableQuery(QUERY_KEYS, PAGE_SIZE)
  const { filters, filterQuery, page, pageSize, setPage, setPageSize } =
    tableQuery
  const locale = i18n.resolvedLanguage ?? i18n.language
  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }),
    [locale]
  )
  const numberFormatter = useMemo(() => new Intl.NumberFormat(locale), [locale])
  const costFormatter = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        maximumFractionDigits: 6,
      }),
    [locale]
  )
  const [actionInput, setActionInput] = useState(filters.action ?? "")
  const [uidInput, setUIDInput] = useState(filters.uid ?? "")
  const [fromDate, setFromDate] = useState<Date | undefined>(() =>
    queryDate(filters.from)
  )
  const [toDate, setToDate] = useState<Date | undefined>(() =>
    queryDate(filters.to)
  )
  const [invalidRange, setInvalidRange] = useState(false)
  const [revision, setRevision] = useState(0)
  const [response, setResponse] = useState<{
    key: string
    data?: Awaited<ReturnType<typeof listDesktopAudit>>
    error?: string
  }>()
  const [previousFilterQuery, setPreviousFilterQuery] = useState(filterQuery)

  if (previousFilterQuery !== filterQuery) {
    setPreviousFilterQuery(filterQuery)
    setActionInput(filters.action ?? "")
    setUIDInput(filters.uid ?? "")
    setFromDate(queryDate(filters.from))
    setToDate(queryDate(filters.to))
    setInvalidRange(false)
  }

  const requestKey = JSON.stringify([
    page,
    pageSize,
    filters.action,
    filters.uid,
    filters.from,
    filters.to,
    revision,
  ])
  const loading = response?.key !== requestKey
  const error = response?.key === requestKey ? (response.error ?? "") : ""
  const rows = response?.key === requestKey ? (response.data?.items ?? []) : []
  const total = response?.key === requestKey ? (response.data?.total ?? 0) : 0
  const stats = response?.key === requestKey ? response.data?.stats : undefined
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  useEffect(() => {
    let cancelled = false
    listDesktopAudit({
      page,
      pageSize,
      action: filters.action,
      uid: filters.uid,
      from: filters.from,
      to: filters.to,
      stats: true,
    })
      .then((data) => {
        if (!cancelled) setResponse({ key: requestKey, data })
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
  }, [
    filters.action,
    filters.from,
    filters.to,
    filters.uid,
    page,
    pageSize,
    requestKey,
    revision,
    showToast,
  ])

  const applySearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const start = fromDate ? startOfLocalDay(fromDate) : undefined
    const end = toDate ? endOfLocalDay(toDate) : undefined
    if (start && end && start > end) {
      setInvalidRange(true)
      return
    }
    setInvalidRange(false)
    tableQuery.commit({
      action: actionInput.trim(),
      uid: uidInput.trim(),
      from: start?.toISOString() ?? "",
      to: end?.toISOString() ?? "",
    })
    setRevision((value) => value + 1)
  }

  const resetFilters = () => {
    setActionInput("")
    setUIDInput("")
    setFromDate(undefined)
    setToDate(undefined)
    setInvalidRange(false)
    tableQuery.commit({ action: "", uid: "", from: "", to: "" })
    setRevision((value) => value + 1)
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <div className="flex flex-wrap items-center gap-2 px-[var(--card-spacing)]">
            <form
              onSubmit={applySearch}
              className="flex flex-wrap items-center gap-2"
            >
              <Input
                className="w-44"
                value={actionInput}
                onChange={(event) => setActionInput(event.target.value)}
                placeholder={t(
                  "pages.batch2.desktopAudit.filters.actionPlaceholder"
                )}
                aria-label={t("pages.batch2.desktopAudit.filters.action")}
              />
              <Input
                className="w-64 font-mono"
                value={uidInput}
                onChange={(event) => setUIDInput(event.target.value)}
                placeholder={t(
                  "pages.batch2.desktopAudit.filters.uidPlaceholder"
                )}
                aria-label={t("pages.batch2.desktopAudit.filters.uid")}
              />
              <DatePickerField
                id="desktop-audit-from"
                className="w-40 sm:w-40"
                label={t("pages.batch2.desktopAudit.filters.from")}
                placeholder={t("pages.batch2.desktopAudit.filters.from")}
                locale={locale}
                value={fromDate}
                onChange={setFromDate}
                disabled={toDate ? { after: toDate } : undefined}
              />
              <DatePickerField
                id="desktop-audit-to"
                className="w-40 sm:w-40"
                label={t("pages.batch2.desktopAudit.filters.to")}
                placeholder={t("pages.batch2.desktopAudit.filters.to")}
                locale={locale}
                value={toDate}
                onChange={setToDate}
                disabled={fromDate ? { before: fromDate } : undefined}
              />
              <Button type="submit" disabled={loading}>
                <HugeiconsIcon icon={Search02Icon} data-icon="inline-start" />
                {t("pages.batch2.desktopAudit.filters.search")}
              </Button>
              <Button type="button" variant="outline" onClick={resetFilters}>
                {t("pages.batch2.desktopAudit.filters.reset")}
              </Button>
              {invalidRange && (
                <p role="alert" className="text-sm text-destructive">
                  {t("pages.batch2.desktopAudit.filters.invalidRange")}
                </p>
              )}
            </form>
            <div className="ms-auto flex items-center gap-2">
              <Badge variant="secondary">
                {t("pages.batch2.desktopAudit.total", { count: total })}
              </Badge>
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={() => setRevision((value) => value + 1)}
              >
                {t("pages.governance.common.refresh")}
              </Button>
            </div>
          </div>

          {stats ? (
            <div className="grid gap-3 px-[var(--card-spacing)] sm:grid-cols-3">
              <AuditStatCard
                title={t("pages.batch2.desktopAudit.stats.byAction")}
                items={stats.byAction}
                emptyLabel={t("pages.batch2.desktopAudit.stats.empty")}
              />
              <AuditStatCard
                title={t("pages.batch2.desktopAudit.stats.byOutcome")}
                items={stats.byOutcome}
                emptyLabel={t("pages.batch2.desktopAudit.stats.empty")}
              />
              <AuditStatCard
                title={t("pages.batch2.desktopAudit.stats.byUid")}
                items={stats.byUid}
                emptyLabel={t("pages.batch2.desktopAudit.stats.empty")}
              />
            </div>
          ) : null}

          <ScrollArea
            horizontal
            className="min-h-0 min-w-0 flex-1 [&_[data-slot=table-container]]:h-full [&_[data-slot=table-container]]:overflow-visible"
          >
            <Table
              className={!rows.length ? "h-full" : undefined}
              aria-label={t("pages.batch2.desktopAudit.title")}
              aria-busy={loading}
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead className="ps-[var(--card-spacing)]">
                    {t("pages.batch2.desktopAudit.columns.time")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.desktopAudit.columns.uid")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.desktopAudit.columns.action")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.desktopAudit.columns.tool")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.desktopAudit.columns.target")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.desktopAudit.columns.result")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.desktopAudit.columns.approval")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.desktopAudit.columns.policyMode")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.desktopAudit.columns.model")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.batch2.desktopAudit.columns.tokens")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.batch2.desktopAudit.columns.cost")}
                  </TableHead>
                  <TableHead className="w-20 pe-[var(--card-spacing)] text-end">
                    {t("pages.batch2.desktopAudit.columns.details")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={!rows.length ? "h-full" : undefined}>
                {rows.length ? (
                  rows.map((event) => {
                    const tokens = totalTokens(event)
                    return (
                      <TableRow key={event.id}>
                        <TableCell className="whitespace-nowrap ps-[var(--card-spacing)] text-muted-foreground">
                          {event.occurredAt &&
                          Number.isFinite(new Date(event.occurredAt).getTime())
                            ? dateFormatter.format(new Date(event.occurredAt))
                            : "—"}
                        </TableCell>
                        <TableCell className="max-w-48 truncate font-mono text-xs">
                          {event.uid || "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap font-medium">
                          {event.action || "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {event.toolName || "—"}
                        </TableCell>
                        <TableCell
                          className="max-w-48 truncate"
                          title={event.target ?? undefined}
                        >
                          {event.target || "—"}
                        </TableCell>
                        <TableCell>
                          {event.result ? (
                            <Badge variant={resultVariant(event.result)}>
                              {event.result}
                            </Badge>
                          ) : (
                            "—"
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {event.approval || "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {event.policyMode || "—"}
                        </TableCell>
                        <TableCell className="max-w-40 truncate">
                          {event.model || "—"}
                        </TableCell>
                        <TableCell className="text-end tabular-nums">
                          {tokens === null
                            ? "—"
                            : numberFormatter.format(tokens)}
                        </TableCell>
                        <TableCell className="text-end tabular-nums">
                          {event.cost === null
                            ? "—"
                            : costFormatter.format(event.cost)}
                        </TableCell>
                        <TableCell className="w-20 whitespace-nowrap pe-[var(--card-spacing)] text-end">
                          <Dialog>
                            <DialogTrigger
                              render={
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                />
                              }
                            >
                              {t("pages.batch2.desktopAudit.columns.details")}
                            </DialogTrigger>
                            <DialogContent
                              className="max-h-[85vh] overflow-y-auto sm:max-w-2xl"
                              closeLabel={t("common.close")}
                            >
                              <DialogHeader>
                                <DialogTitle>
                                  {t("pages.batch2.desktopAudit.details")}
                                </DialogTitle>
                              </DialogHeader>
                              <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">
                                {JSON.stringify(
                                  {
                                    eventId: event.eventId,
                                    uid: event.uid,
                                    sessionId: event.sessionId,
                                    action: event.action,
                                    toolName: event.toolName,
                                    target: event.target,
                                    result: event.result,
                                    approval: event.approval,
                                    policyMode: event.policyMode,
                                    model: event.model,
                                    inputTokens: event.inputTokens,
                                    outputTokens: event.outputTokens,
                                    totalTokens: event.totalTokens,
                                    cost: event.cost,
                                    occurredAt: event.occurredAt,
                                    details: event.details,
                                  },
                                  null,
                                  2
                                )}
                              </pre>
                            </DialogContent>
                          </Dialog>
                        </TableCell>
                      </TableRow>
                    )
                  })
                ) : (
                  <TableRow className="h-full">
                    <TableCell
                      colSpan={12}
                      className="h-full py-12 text-center text-muted-foreground"
                    >
                      {loading ? (
                        <TableLoading />
                      ) : error ? (
                        <TableLoadError
                          error={error}
                          onRetry={() => setRevision((value) => value + 1)}
                        />
                      ) : (
                        t("pages.batch2.desktopAudit.empty")
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </ScrollArea>

          <TablePagination
            page={page}
            pageSize={pageSize}
            itemCount={rows.length}
            total={total}
            loading={loading}
            error={Boolean(error)}
            onPageSizeChange={setPageSize}
            onPrevious={() => setPage(Math.max(1, page - 1))}
            onNext={() => setPage(Math.min(pageCount, page + 1))}
          />
        </CardContent>
      </Card>
    </section>
  )
}

import { useEffect, useMemo, useState } from "react"
import { Download04Icon, RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"

import { DatePickerField } from "@/components/date-picker-field"
import { TableLoadError } from "@/components/table-load-error"
import { TableLoading } from "@/components/table-loading"
import { TablePagination } from "@/components/table-pagination"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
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
import { CONSOLE_ROUTES } from "@/lib/routes"
import { formatTokens } from "@/lib/token-format"
import { listQuotaAlertRules } from "@/lib/reactor-batch3-api"
import {
  getUsageReport,
  type PlatformKey,
  type UsageGroupBy,
  type UsageRange,
  type UsageReport,
  type UsageRow,
} from "@/lib/reactor-roles-ops-api"

const GROUPS: UsageGroupBy[] = ["group", "model", "user", "date"]
const RANGES: UsageRange[] = ["24h", "7d", "30d"]
const PLATFORMS: Array<PlatformKey | "all"> = [
  "all",
  "desktop",
  "web",
  "untagged",
]
const ROOT_GROUP_KEY = "00000000-0000-0000-0000-000000000000"
const DEFAULT_PAGE_SIZE = 20

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function dateOnly(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function formatPercent(value: number): string {
  return `${Math.round(value * 1000) / 10}%`
}

function csvCell(value: string | number | null): string {
  const text = value === null ? "" : String(value)
  const guarded = /^[=+\-@]/.test(text) ? `'${text}` : text
  return `"${guarded.replaceAll('"', '""')}"`
}

function downloadCSV(
  rows: readonly UsageRow[],
  headers: readonly string[],
  groupBy: UsageGroupBy
) {
  const body = rows.map((row) =>
    [
      row.name || row.key,
      row.detail,
      row.requests,
      row.tokens,
      row.settledCredits,
      row.activeUsers,
      formatPercent(row.successRate),
      row.lastActivityAt ?? "",
    ]
      .map(csvCell)
      .join(",")
  )
  const csv = `\uFEFF${[headers.map(csvCell).join(","), ...body].join("\r\n")}`
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  const stamp = new Date()
    .toISOString()
    .slice(0, 19)
    .replaceAll("-", "")
    .replaceAll(":", "")
    .replace("T", "-")
  anchor.href = url
  anchor.download = `usage-${groupBy}-${stamp}.csv`
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function UsagePage() {
  const { i18n, t } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const numberFormatter = useMemo(() => new Intl.NumberFormat(locale), [locale])
  const dateTimeFormatter = useMemo(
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

  const [groupBy, setGroupBy] = useState<UsageGroupBy>("group")
  const [range, setRange] = useState<UsageRange>("7d")
  const [fromDate, setFromDate] = useState<Date>()
  const [toDate, setToDate] = useState<Date>()
  const [search, setSearch] = useState("")
  const [platform, setPlatform] = useState<PlatformKey | "all">("all")
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [reloadKey, setReloadKey] = useState(0)
  const [report, setReport] = useState<UsageReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [warnThresholds, setWarnThresholds] = useState<number[]>([])
  const [thresholdError, setThresholdError] = useState(false)

  const customIncomplete = Boolean(fromDate) !== Boolean(toDate)
  const customActive = Boolean(fromDate && toDate)

  useEffect(() => {
    let cancelled = false
    listQuotaAlertRules({ page: 1, pageSize: 100 })
      .then((result) => {
        if (cancelled) return
        setWarnThresholds(
          [
            ...new Set(
              result.items
                .filter((rule) => rule.enabled)
                .map((rule) => rule.thresholdPercent)
            ),
          ].sort((left, right) => left - right)
        )
        setThresholdError(false)
      })
      .catch(() => {
        if (!cancelled) setThresholdError(true)
      })
    return () => {
      cancelled = true
    }
  }, [reloadKey])

  useEffect(() => {
    if (customIncomplete) {
      return
    }
    let cancelled = false
    const timer = window.setTimeout(
      () => {
        setError("")
        setLoading(true)
        getUsageReport({
          groupBy,
          ...(customActive
            ? { from: dateOnly(fromDate!), to: dateOnly(toDate!) }
            : { range }),
          search,
          ...(platform === "all" ? {} : { platform }),
          limit: pageSize,
          offset: (page - 1) * pageSize,
        })
          .then((result) => {
            if (cancelled) return
            setReport(result)
            setError("")
          })
          .catch((reason: unknown) => {
            if (!cancelled) setError(messageOf(reason))
          })
          .finally(() => {
            if (!cancelled) setLoading(false)
          })
      },
      search.trim() ? 250 : 0
    )
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [
    customActive,
    customIncomplete,
    fromDate,
    groupBy,
    page,
    pageSize,
    platform,
    range,
    reloadKey,
    search,
    toDate,
  ])

  const rows = customIncomplete ? [] : (report?.items ?? [])
  const isLoading = loading && !customIncomplete
  const groupLabel = (row: UsageRow): string => {
    if (groupBy === "group" && row.key === ROOT_GROUP_KEY && !row.name) {
      return t("pages.rolesOps.usage.ungrouped")
    }
    return row.name || row.key
  }
  const retry = () => {
    setError("")
    setReloadKey((value) => value + 1)
  }
  const resetDates = () => {
    setFromDate(undefined)
    setToDate(undefined)
    setPage(1)
  }
  const csvHeaders = [
    t("pages.rolesOps.usage.columns.group"),
    t("pages.rolesOps.usage.columns.detail"),
    t("pages.rolesOps.usage.columns.requests"),
    t("pages.rolesOps.usage.columns.tokens"),
    t("pages.rolesOps.usage.columns.settledCredits"),
    t("pages.rolesOps.usage.columns.activeUsers"),
    t("pages.rolesOps.usage.columns.successRate"),
    t("pages.rolesOps.usage.columns.lastActivity"),
  ]
  const total = customIncomplete ? 0 : (report?.total ?? 0)

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-4 p-4 pt-px">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">
            {t("pages.rolesOps.usage.title")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("pages.rolesOps.usage.description", {
              timeZone: report?.timeZone ?? "Asia/Shanghai",
            })}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("pages.rolesOps.usage.groupBasis")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!rows.length}
            onClick={() => downloadCSV(rows, csvHeaders, groupBy)}
          >
            <HugeiconsIcon icon={Download04Icon} data-icon="inline-start" />
            {t("pages.rolesOps.usage.exportCurrentPage")}
          </Button>
          <Button type="button" variant="outline" onClick={retry}>
            <HugeiconsIcon icon={RefreshIcon} data-icon="inline-start" />
            {t("pages.rolesOps.refresh")}
          </Button>
        </div>
      </div>

      {error ? <TableLoadError error={error} onRetry={retry} /> : null}

      <Card>
        <CardContent className="space-y-3 pt-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <span className="text-xs text-muted-foreground">
                {t("pages.rolesOps.usage.groupBy")}
              </span>
              <div className="flex rounded-md border p-1">
                {GROUPS.map((value) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant={groupBy === value ? "default" : "ghost"}
                    onClick={() => {
                      setGroupBy(value)
                      setPage(1)
                    }}
                  >
                    {t(`pages.rolesOps.usage.groups.${value}`)}
                  </Button>
                ))}
              </div>
            </div>
            <div className="space-y-1">
              <span className="text-xs text-muted-foreground">
                {t("pages.rolesOps.usage.range")}
              </span>
              <div className="flex rounded-md border p-1">
                {RANGES.map((value) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant={
                      !customActive && range === value ? "default" : "ghost"
                    }
                    onClick={() => {
                      setRange(value)
                      setFromDate(undefined)
                      setToDate(undefined)
                      setPage(1)
                    }}
                  >
                    {t(`pages.rolesOps.platform.ranges.${value}`)}
                  </Button>
                ))}
              </div>
            </div>
            <DatePickerField
              id="usage-from"
              label={t("pages.rolesOps.usage.fromDate")}
              placeholder={t("pages.rolesOps.usage.fromDate")}
              locale={locale}
              value={fromDate}
              onChange={(value) => {
                setFromDate(value)
                if (value && toDate && value > toDate) setToDate(value)
                setPage(1)
              }}
            />
            <DatePickerField
              id="usage-to"
              label={t("pages.rolesOps.usage.toDate")}
              placeholder={t("pages.rolesOps.usage.toDate")}
              locale={locale}
              value={toDate}
              onChange={(value) => {
                setToDate(value)
                setPage(1)
              }}
              disabled={fromDate ? { before: fromDate } : undefined}
            />
            {fromDate || toDate ? (
              <Button type="button" variant="ghost" onClick={resetDates}>
                {t("pages.rolesOps.usage.clearDates")}
              </Button>
            ) : null}
            <div className="min-w-52 flex-1 space-y-1">
              <span className="text-xs text-muted-foreground">
                {t("pages.rolesOps.usage.search")}
              </span>
              <Input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setPage(1)
                }}
                placeholder={t("pages.rolesOps.usage.searchPlaceholder")}
              />
            </div>
            <div className="w-36 space-y-1">
              <span className="text-xs text-muted-foreground">
                {t("pages.rolesOps.platform.platform")}
              </span>
              <Select
                items={PLATFORMS.map((value) => ({
                  value,
                  label:
                    value === "all"
                      ? t("pages.rolesOps.platform.allPlatforms")
                      : t(`pages.rolesOps.platform.${value}`),
                }))}
                value={platform}
                onValueChange={(value) => {
                  setPlatform(value as PlatformKey | "all")
                  setPage(1)
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PLATFORMS.map((value) => (
                    <SelectItem
                      key={value}
                      value={value}
                      label={
                        value === "all"
                          ? t("pages.rolesOps.platform.allPlatforms")
                          : t(`pages.rolesOps.platform.${value}`)
                      }
                    >
                      {value === "all"
                        ? t("pages.rolesOps.platform.allPlatforms")
                        : t(`pages.rolesOps.platform.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {customIncomplete ? (
              <p className="text-sm text-destructive">
                {t("pages.rolesOps.usage.selectBothDates")}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t pt-3 text-sm">
            <span
              className="font-medium"
              title={t("pages.rolesOps.usage.thresholdDescription")}
            >
              {t("pages.rolesOps.usage.thresholdTitle")}
            </span>
            <span className="text-muted-foreground">
              {t("pages.rolesOps.usage.warnThresholds")}
            </span>
            {thresholdError ? (
              <span className="text-muted-foreground">
                {t("pages.rolesOps.usage.thresholdUnavailable")}
              </span>
            ) : warnThresholds.length ? (
              warnThresholds.map((threshold) => (
                <Badge key={threshold} variant="outline">
                  {threshold}%
                </Badge>
              ))
            ) : (
              <span className="text-muted-foreground">
                {t("pages.rolesOps.usage.noWarnThresholds")}
              </span>
            )}
            <span className="text-muted-foreground">
              {t("pages.rolesOps.usage.blockHint")}
            </span>
            <span className="ms-auto flex flex-wrap gap-2">
              <Link
                to={CONSOLE_ROUTES.quotaAlerts}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                {t("pages.rolesOps.usage.manageWarnings")}
              </Link>
              <Link
                to={CONSOLE_ROUTES.billingSettings}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                {t("pages.rolesOps.usage.manageQuota")}
              </Link>
            </span>
          </div>
        </CardContent>
      </Card>

      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <div className="max-h-[min(58vh,680px)] overflow-auto">
            <Table aria-busy={isLoading}>
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead className="ps-[var(--card-spacing)]">
                    {groupBy === "date"
                      ? t("pages.rolesOps.usage.columns.date")
                      : t(`pages.rolesOps.usage.groups.${groupBy}`)}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.rolesOps.usage.columns.requests")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.rolesOps.usage.columns.tokens")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.rolesOps.usage.columns.settledCredits")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.rolesOps.usage.columns.activeUsers")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.rolesOps.usage.columns.successRate")}
                  </TableHead>
                  <TableHead className="pe-[var(--card-spacing)]">
                    {t("pages.rolesOps.usage.columns.lastActivity")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.length ? (
                  rows.map((row) => (
                    <TableRow key={row.key}>
                      <TableCell className="ps-[var(--card-spacing)]">
                        <div className="font-medium">{groupLabel(row)}</div>
                        {row.detail ? (
                          <div className="mt-0.5 max-w-64 truncate font-mono text-xs text-muted-foreground">
                            {row.detail}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {numberFormatter.format(row.requests)}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {formatTokens(row.tokens)}
                      </TableCell>
                      <TableCell className="text-end font-mono">
                        {row.settledCredits}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {numberFormatter.format(row.activeUsers)}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {formatPercent(row.successRate)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {row.lastActivityAt
                          ? dateTimeFormatter.format(
                              new Date(row.lastActivityAt)
                            )
                          : "—"}
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow>
                    <TableCell colSpan={7} className="h-44 text-center">
                      {isLoading ? (
                        <TableLoading />
                      ) : customIncomplete ? (
                        t("pages.rolesOps.usage.selectBothDates")
                      ) : (
                        <div>
                          <div className="font-medium">
                            {t("pages.rolesOps.usage.emptyTitle")}
                          </div>
                          <div className="mt-1 text-sm text-muted-foreground">
                            {t("pages.rolesOps.usage.emptyDescription")}
                          </div>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          <TablePagination
            page={page}
            pageSize={pageSize}
            itemCount={rows.length}
            total={total}
            loading={isLoading}
            error={Boolean(error)}
            onPageSizeChange={(size) => {
              setPageSize(size)
              setPage(1)
            }}
            onPrevious={() => setPage((value) => Math.max(1, value - 1))}
            onNext={() => setPage((value) => value + 1)}
          />
        </CardContent>
      </Card>
    </section>
  )
}

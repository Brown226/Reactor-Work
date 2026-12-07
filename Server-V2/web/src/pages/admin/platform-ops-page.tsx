import { useEffect, useMemo, useState } from "react"
import { RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoadError } from "@/components/table-load-error"
import { TablePagination } from "@/components/table-pagination"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  getPlatformHeatmap,
  getPlatformOverview,
  getPlatformPresence,
  getPlatformSeries,
  listPlatformModels,
  listPlatformSessions,
  listPlatformUsers,
  type PlatformHeatmap,
  type PlatformInterval,
  type PlatformKey,
  type PlatformMetric,
  type PlatformModelsPage,
  type PlatformOverview,
  type PlatformPresence,
  type PlatformRange,
  type PlatformSeries,
  type PlatformSessionsPage,
  type PlatformUsersPage,
} from "@/lib/reactor-roles-ops-api"
import { formatTokens } from "@/lib/token-format"
import { ClientAnalysisPage } from "@/pages/admin/client-analysis-page"

const RANGES: PlatformRange[] = ["24h", "7d", "30d"]
const METRICS: PlatformMetric[] = ["requests", "tokens", "active"]
const INTERVALS: PlatformInterval[] = ["hour", "day"]
const PLATFORM_FILTERS: Array<PlatformKey | "all"> = [
  "all",
  "desktop",
  "web",
  "untagged",
]
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"]
const PAGE_SIZE = 20

// Reactor：客户端明细已并入平台运营（原独立「客户端」分析页成为第四个明细 Tab）。
type DetailTab = "sessions" | "models" | "users" | "clients"

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatRatio(value: number): string {
  return `${Math.round(value * 1000) / 10}%`
}

function HeatmapGrid({
  cells,
  label,
}: {
  cells: PlatformHeatmap["desktop"]
  label: string
}) {
  const indexed = useMemo(
    () => new Map(cells.map((cell) => [`${cell.weekday}:${cell.hour}`, cell.value])),
    [cells]
  )
  const max = useMemo(
    () => Math.max(0, ...cells.map((cell) => cell.value)),
    [cells]
  )
  return (
    <div className="min-w-0">
      <div className="mb-2 text-sm font-medium">{label}</div>
      <div className="overflow-x-auto">
        <div className="inline-grid min-w-[760px] grid-cols-[3rem_repeat(24,minmax(1.25rem,1fr))] gap-0.5 text-[10px]">
          <span />
          {Array.from({ length: 24 }, (_, hour) => (
            <span key={hour} className="text-center text-muted-foreground">
              {hour}
            </span>
          ))}
          {WEEKDAYS.map((weekday, dayIndex) => (
            <div key={weekday} className="contents">
              <span className="flex items-center text-muted-foreground">
                {weekday}
              </span>
              {Array.from({ length: 24 }, (_, hour) => {
                const value = indexed.get(`${dayIndex}:${hour}`) ?? 0
                const opacity = max === 0 ? 0 : 0.1 + (value / max) * 0.9
                return (
                  <span
                    key={`${weekday}-${hour}`}
                    title={`${weekday} ${hour}:00 · ${value}`}
                    className="aspect-square rounded-[2px] border border-border/50 bg-primary"
                    style={{ opacity, backgroundColor: value === 0 ? undefined : "var(--primary)" }}
                  />
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function PlatformOpsPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const dateTimeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
    [locale]
  )

  const [range, setRange] = useState<PlatformRange>("7d")
  const [metric, setMetric] = useState<PlatformMetric>("requests")
  const [interval, setInterval] = useState<PlatformInterval>("day")
  const [reloadKey, setReloadKey] = useState(0)
  const [overview, setOverview] = useState<PlatformOverview | null>(null)
  const [series, setSeries] = useState<PlatformSeries | null>(null)
  const [heatmap, setHeatmap] = useState<PlatformHeatmap | null>(null)
  const [presence, setPresence] = useState<PlatformPresence | null>(null)
  const [summaryLoadedKey, setSummaryLoadedKey] = useState("")
  const [error, setError] = useState("")
  const summaryKey = `${range}:${metric}:${interval}:${reloadKey}`
  const summaryLoading = summaryLoadedKey !== summaryKey

  const [detailTab, setDetailTab] = useState<DetailTab>("sessions")
  const [page, setPage] = useState(1)
  const [platformFilter, setPlatformFilter] = useState<PlatformKey | "all">(
    "all"
  )
  const [search, setSearch] = useState("")
  const [sessionsPage, setSessionsPage] =
    useState<PlatformSessionsPage | null>(null)
  const [modelsPage, setModelsPage] = useState<PlatformModelsPage | null>(null)
  const [usersPage, setUsersPage] = useState<PlatformUsersPage | null>(null)
  const [detailLoadedKey, setDetailLoadedKey] = useState("")
  const detailKey = `${detailTab}:${range}:${page}:${platformFilter}:${search}:${reloadKey}`
  const detailLoading = detailLoadedKey !== detailKey

  useEffect(() => {
    let cancelled = false
    const requestKey = summaryKey
    Promise.all([
      getPlatformOverview(range),
      getPlatformSeries(range, metric, interval),
      getPlatformHeatmap(range),
      getPlatformPresence(),
    ])
      .then(([nextOverview, nextSeries, nextHeatmap, nextPresence]) => {
        if (cancelled) return
        setOverview(nextOverview)
        setSeries(nextSeries)
        setHeatmap(nextHeatmap)
        setPresence(nextPresence)
        setError("")
        setSummaryLoadedKey(requestKey)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setError(messageOf(reason))
        setSummaryLoadedKey(requestKey)
      })
    return () => {
      cancelled = true
    }
  }, [interval, metric, range, reloadKey, summaryKey])

  useEffect(() => {
    let cancelled = false
    const requestKey = detailKey
    const common = {
      range,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
      ...(platformFilter === "all" ? {} : { platform: platformFilter }),
    } as const
    const request =
      detailTab === "sessions"
        ? listPlatformSessions({
            ...common,
            ...(search.trim() === "" ? {} : { uid: search.trim() }),
          })
        : detailTab === "models"
          ? listPlatformModels(common)
          : listPlatformUsers({
              ...common,
              ...(search.trim() === "" ? {} : { search: search.trim() }),
            })
    request
      .then((result) => {
        if (cancelled) return
        if (detailTab === "sessions") {
          setSessionsPage(result as PlatformSessionsPage)
        } else if (detailTab === "models") {
          setModelsPage(result as PlatformModelsPage)
        } else {
          setUsersPage(result as PlatformUsersPage)
        }
        setDetailLoadedKey(requestKey)
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          const message = messageOf(reason)
          setError(message)
          showToast({ status: "error", title: message })
          setDetailLoadedKey(requestKey)
        }
      })
    return () => {
      cancelled = true
    }
  }, [
    detailKey,
    detailTab,
    page,
    platformFilter,
    range,
    reloadKey,
    search,
    showToast,
  ])

  const platformCards = overview
    ? [
        [t("pages.rolesOps.platform.desktop"), overview.desktop],
        [t("pages.rolesOps.platform.web"), overview.web],
        [t("pages.rolesOps.platform.untagged"), overview.untagged],
        [t("pages.rolesOps.platform.total"), overview.totals],
      ] as const
    : []
  const seriesRows = useMemo(() => {
    if (!series) return []
    const rows = new Map<
      string,
      { bucket: string; label: string; desktop: number; web: number; untagged: number }
    >()
    for (const platform of ["desktop", "web", "untagged"] as const) {
      for (const point of series[platform]) {
        const row = rows.get(point.bucket) ?? {
          bucket: point.bucket,
          label: point.label,
          desktop: 0,
          web: 0,
          untagged: 0,
        }
        row[platform] = point.value
        rows.set(point.bucket, row)
      }
    }
    return [...rows.values()].sort((left, right) =>
      left.bucket.localeCompare(right.bucket)
    )
  }, [series])
  const coverage = overview?.coverage ?? null
  // 趋势表跟随 metric 选择器：只有 token 走 K/M/亿/B 进位，请求数和活跃数保持整数。
  const formatMetric = (value: number) =>
    metric === "tokens" ? formatTokens(value) : String(value)
  const activeDetail =
    detailTab === "sessions"
      ? sessionsPage
      : detailTab === "models"
        ? modelsPage
        : usersPage
  const total = activeDetail?.total ?? 0
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-4 p-4 pt-px">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">
            {t("pages.rolesOps.platform.title")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("pages.rolesOps.platform.description")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border p-1">
            {RANGES.map((value) => (
              <Button
                key={value}
                size="sm"
                variant={range === value ? "default" : "ghost"}
                onClick={() => setRange(value)}
              >
                {t(`pages.rolesOps.platform.ranges.${value}`)}
              </Button>
            ))}
          </div>
          <Button
            variant="outline"
            onClick={() => {
              setError("")
              setReloadKey((value) => value + 1)
            }}
          >
            <HugeiconsIcon icon={RefreshIcon} data-icon="inline-start" />
            {t("pages.rolesOps.refresh")}
          </Button>
        </div>
      </div>

      {error ? (
        <TableLoadError
          error={error}
          onRetry={() => {
            setError("")
            setReloadKey((value) => value + 1)
          }}
        />
      ) : null}

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {summaryLoading && platformCards.length === 0
          ? Array.from({ length: 4 }, (_, index) => (
              <Card key={index}>
                <CardContent className="h-28 animate-pulse rounded-md bg-muted/40" />
              </Card>
            ))
          : platformCards.map(([label, bucket]) => (
              <Card key={label}>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center justify-between text-base">
                    {label}
                    <Badge variant="outline">
                      {t("pages.rolesOps.platform.successRate", {
                        rate: formatRatio(bucket.successRate),
                      })}
                    </Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 gap-2 text-sm">
                    {[
                      [
                        t("pages.rolesOps.platform.metrics.requests"),
                        String(bucket.requests),
                      ],
                      [
                        t("pages.rolesOps.platform.metrics.tokens"),
                        formatTokens(bucket.tokens),
                      ],
                      [
                        t("pages.rolesOps.platform.activeUsers"),
                        String(bucket.activeUsers),
                      ],
                      [
                        t("pages.rolesOps.platform.credits"),
                        bucket.credits,
                      ],
                    ].map(([name, value]) => (
                      <div key={name}>
                        <div className="text-xs text-muted-foreground">
                          {name}
                        </div>
                        <div className="font-mono text-base">{value}</div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            ))}
      </div>

      <div className="grid gap-3 xl:grid-cols-[1.15fr_1fr]">
        <Card>
          <CardHeader className="gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>{t("pages.rolesOps.platform.trendTitle")}</CardTitle>
                <CardDescription>
                  {t("pages.rolesOps.platform.trendDescription")}
                </CardDescription>
              </div>
              <div className="flex gap-2">
                <Select
                  value={metric}
                  onValueChange={(value) => setMetric(value as PlatformMetric)}
                >
                  <SelectTrigger className="w-28">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {METRICS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(`pages.rolesOps.platform.metrics.${value}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={interval}
                  onValueChange={(value) =>
                    setInterval(value as PlatformInterval)
                  }
                >
                  <SelectTrigger className="w-24">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INTERVALS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(`pages.rolesOps.platform.intervals.${value}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {series ? (
              <div className="max-h-72 overflow-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("pages.rolesOps.platform.bucket")}</TableHead>
                      <TableHead>{t("pages.rolesOps.platform.desktop")}</TableHead>
                      <TableHead>{t("pages.rolesOps.platform.web")}</TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.untagged")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {seriesRows.map((row) => (
                      <TableRow key={row.bucket}>
                        <TableCell className="font-mono text-xs">
                          {row.label}
                        </TableCell>
                        <TableCell>{formatMetric(row.desktop)}</TableCell>
                        <TableCell>{formatMetric(row.web)}</TableCell>
                        <TableCell>{formatMetric(row.untagged)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <div className="py-8 text-center text-sm text-muted-foreground">
                {summaryLoading
                  ? t("pages.rolesOps.loading")
                  : t("pages.rolesOps.platform.noData")}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("pages.rolesOps.platform.presenceTitle")}</CardTitle>
            <CardDescription>
              {t("pages.rolesOps.platform.presenceDescription", {
                minutes: presence?.windowMinutes ?? 15,
              })}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-md border p-3">
                <div className="text-xs text-muted-foreground">
                  {t("pages.rolesOps.platform.desktop")}
                </div>
                <div className="mt-1 text-2xl font-semibold">
                  {presence?.desktop ?? "—"}
                </div>
              </div>
              <div className="rounded-md border p-3">
                <div className="text-xs text-muted-foreground">
                  {t("pages.rolesOps.platform.web")}
                </div>
                <div className="mt-1 text-2xl font-semibold">
                  {presence?.web ?? "—"}
                </div>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("pages.rolesOps.platform.presenceApprox")}
            </p>
            <div className="grid gap-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("pages.rolesOps.platform.coverageSince")}
                </span>
                <span className="font-mono">
                  {coverage?.since
                    ? dateTimeFormatter.format(new Date(coverage.since))
                    : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("pages.rolesOps.platform.untaggedRatio")}
                </span>
                <span className="font-mono">
                  {coverage ? formatRatio(coverage.untaggedRatio) : "—"}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("pages.rolesOps.platform.heatmapTitle")}</CardTitle>
          <CardDescription>
            {t("pages.rolesOps.platform.heatmapDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5 xl:grid-cols-2">
          {heatmap ? (
            <>
              <HeatmapGrid
                cells={heatmap.desktop}
                label={t("pages.rolesOps.platform.desktop")}
              />
              <HeatmapGrid
                cells={heatmap.web}
                label={t("pages.rolesOps.platform.web")}
              />
            </>
          ) : (
            <div className="py-6 text-sm text-muted-foreground">
              {t("pages.rolesOps.loading")}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="min-h-0 flex-1">
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{t("pages.rolesOps.platform.detailsTitle")}</CardTitle>
              <CardDescription>
                {t("pages.rolesOps.platform.detailsDescription")}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Select
                value={platformFilter}
                onValueChange={(value) => {
                  setPage(1)
                  setPlatformFilter(value as PlatformKey | "all")
                }}
              >
                <SelectTrigger className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PLATFORM_FILTERS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {value === "all"
                        ? t("pages.rolesOps.platform.allPlatforms")
                        : t(`pages.rolesOps.platform.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                className="w-56"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setPage(1)
                }}
                placeholder={
                  detailTab === "sessions"
                    ? t("pages.rolesOps.platform.searchSessionUser")
                    : t("pages.rolesOps.platform.searchUser")
                }
                disabled={detailTab === "models"}
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <Tabs
            value={detailTab}
            onValueChange={(value) => {
              setPage(1)
              setDetailTab(value as DetailTab)
            }}
          >
            <TabsList>
              <TabsTrigger value="sessions">
                {t("pages.rolesOps.platform.sessionsTab")}
              </TabsTrigger>
              <TabsTrigger value="models">
                {t("pages.rolesOps.platform.modelsTab")}
              </TabsTrigger>
              <TabsTrigger value="users">
                {t("pages.rolesOps.platform.usersTab")}
              </TabsTrigger>
              <TabsTrigger value="clients">
                {t("pages.sessionReporting.clients.title")}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="sessions">
              <div className="max-h-[28rem] overflow-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        {t("pages.rolesOps.platform.sessionUser")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.platform")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.lastSeen")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.sessionId")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sessionsPage?.items.length ? (
                      sessionsPage.items.map((row) => (
                        <TableRow key={row.sessionId}>
                          <TableCell>
                            <div>{row.userName || row.uid}</div>
                            <div className="text-xs text-muted-foreground">
                              {row.userEmail}
                            </div>
                          </TableCell>
                          <TableCell>{row.platform}</TableCell>
                          <TableCell>
                            {dateTimeFormatter.format(
                              new Date(row.lastSeenAt)
                            )}
                          </TableCell>
                          <TableCell className="max-w-56 truncate font-mono text-xs">
                            {row.sessionId}
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableRow>
                        <TableCell colSpan={4} className="h-24 text-center">
                          {detailLoading
                            ? t("pages.rolesOps.loading")
                            : t("pages.rolesOps.platform.noData")}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </TabsContent>
            <TabsContent value="models">
              <div className="max-h-[28rem] overflow-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        {t("pages.rolesOps.platform.model")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.metrics.requests")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.metrics.tokens")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.successRateLabel")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {modelsPage?.items.length ? (
                      modelsPage.items.map((row) => (
                        <TableRow key={row.modelId}>
                          <TableCell>
                            <div>{row.name}</div>
                            <div className="font-mono text-xs text-muted-foreground">
                              {row.modelId}
                            </div>
                          </TableCell>
                          <TableCell>{row.requests}</TableCell>
                          <TableCell>{formatTokens(row.tokens)}</TableCell>
                          <TableCell>{formatRatio(row.successRate)}</TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableRow>
                        <TableCell colSpan={4} className="h-24 text-center">
                          {detailLoading
                            ? t("pages.rolesOps.loading")
                            : t("pages.rolesOps.platform.noData")}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </TabsContent>
            <TabsContent value="users">
              <div className="max-h-[28rem] overflow-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        {t("pages.rolesOps.platform.user")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.metrics.requests")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.metrics.tokens")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.lastActive")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {usersPage?.items.length ? (
                      usersPage.items.map((row) => (
                        <TableRow key={row.userId}>
                          <TableCell>
                            <div>{row.name}</div>
                            <div className="text-xs text-muted-foreground">
                              {row.email}
                            </div>
                          </TableCell>
                          <TableCell>{row.requests}</TableCell>
                          <TableCell>{formatTokens(row.tokens)}</TableCell>
                          <TableCell>
                            {dateTimeFormatter.format(
                              new Date(row.lastActiveAt)
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableRow>
                        <TableCell colSpan={4} className="h-24 text-center">
                          {detailLoading
                            ? t("pages.rolesOps.loading")
                            : t("pages.rolesOps.platform.noData")}
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </TabsContent>
            {/* Reactor：原独立「客户端」分析页并入平台运营，作为第四个明细 Tab；
                该 Tab 自带头部筛选与列配置，不使用上方共享分页。 */}
            <TabsContent value="clients" className="mt-2">
              <ClientAnalysisPage />
            </TabsContent>
          </Tabs>
          {detailTab !== "clients" && (
            <TablePagination
              page={page}
              pageSize={PAGE_SIZE}
              itemCount={activeDetail?.items.length ?? 0}
              total={total}
              loading={detailLoading}
              onPrevious={() => setPage((value) => Math.max(1, value - 1))}
              onNext={() => setPage((value) => value + 1)}
            />
          )}
        </CardContent>
      </Card>
    </section>
  )
}

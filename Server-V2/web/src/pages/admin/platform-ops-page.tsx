import { useEffect, useMemo, useState } from "react"
import { RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { Area, AreaChart, XAxis, YAxis } from "recharts"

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
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart"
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
  type PlatformRange,
  type PlatformSeries,
  type PlatformSessionsPage,
  type PlatformUsersPage,
} from "@/lib/reactor-roles-ops-api"
import { formatTokens } from "@/lib/token-format"
import { CONSOLE_ROUTES } from "@/lib/routes"
import { cn } from "@/lib/utils"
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

// 平台色：桌面端用主色，Web 用青色，未打标用中性灰 —— 与趋势图、卡片、热力图共用同一套。
const PLATFORM_COLORS: Record<PlatformKey, string> = {
  desktop: "var(--color-emerald-500)",
  web: "var(--color-sky-500)",
  untagged: "var(--color-zinc-400)",
}

// Reactor：客户端明细已并入平台运营（原独立「客户端」分析页成为第四个明细 Tab）。
type DetailTab = "sessions" | "models" | "users" | "clients"

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatRatio(value: number): string {
  return `${Math.round(value * 1000) / 10}%`
}

/** 成功率着色：>=99 绿、>=95 黄、其余红；只在卡片角标用，不铺满。 */
function rateTone(value: number): string {
  if (value >= 0.99)
    return "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
  if (value >= 0.95)
    return "border-amber-500/40 text-amber-600 dark:text-amber-400"
  return "border-rose-500/40 text-rose-600 dark:text-rose-400"
}

function HeatmapGrid({
  cells,
  label,
}: {
  cells: PlatformHeatmap["desktop"]
  label: string
}) {
  const indexed = useMemo(
    () =>
      new Map(
        cells.map((cell) => [`${cell.weekday}:${cell.hour}`, cell.value])
      ),
    [cells]
  )
  const max = useMemo(
    () => Math.max(0, ...cells.map((cell) => cell.value)),
    [cells]
  )
  // 该平台在整个统计窗口内没有任何请求时，整块网格全是空格子，占半屏却零信息。
  if (max === 0)
    return (
      <div className="min-w-0">
        <div className="mb-2 font-mono text-xs uppercase tracking-wide text-muted-foreground">
          {label}
        </div>
        <div className="flex h-24 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
          —
        </div>
      </div>
    )
  return (
    <div className="min-w-0">
      <div className="mb-2 font-mono text-xs uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="overflow-x-auto">
        <div className="inline-grid min-w-[640px] grid-cols-[2.5rem_repeat(24,minmax(1rem,1fr))] gap-0.5 text-[10px]">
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
                    style={{
                      opacity,
                      backgroundColor:
                        value === 0 ? undefined : "var(--primary)",
                    }}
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

/** 单个平台指标卡：主指标放大，其余三项紧凑排列，成功率做成角标。 */
function PlatformMetricCard({
  label,
  bucket,
  primaryMetric,
}: {
  label: string
  bucket: PlatformOverview["desktop"]
  primaryMetric: PlatformMetric
}) {
  const { t } = useTranslation()
  const primary =
    primaryMetric === "tokens"
      ? formatTokens(bucket.tokens)
      : primaryMetric === "active"
        ? String(bucket.activeUsers)
        : String(bucket.requests)
  const secondary = [
    [t("pages.rolesOps.platform.metrics.requests"), String(bucket.requests)],
    [t("pages.rolesOps.platform.metrics.tokens"), formatTokens(bucket.tokens)],
    [t("pages.rolesOps.platform.activeUsers"), String(bucket.activeUsers)],
    [t("pages.rolesOps.platform.credits"), bucket.credits],
  ].filter(
    ([name]) => name !== t(`pages.rolesOps.platform.metrics.${primaryMetric}`)
  )

  return (
    <Card className="min-w-0 gap-2 bg-muted/40 p-2 shadow-none ring-1 ring-border/70">
      <CardHeader className="flex min-h-7 flex-row items-center gap-3 px-3 py-0">
        <CardTitle className="min-w-0 flex-1 font-mono text-sm font-medium uppercase tracking-wide text-muted-foreground">
          {label}
        </CardTitle>
        <Badge
          variant="outline"
          className={cn("font-mono text-[10px]", rateTone(bucket.successRate))}
        >
          {formatRatio(bucket.successRate)}
        </Badge>
      </CardHeader>
      <CardContent className="gap-3 rounded-xl border border-border/60 bg-card p-4">
        <div className="flex items-baseline justify-between gap-3">
          <span className="font-mono text-xs uppercase tracking-wide text-muted-foreground">
            {t(`pages.rolesOps.platform.metrics.${primaryMetric}`)}
          </span>
          <span className="truncate text-2xl font-medium tabular-nums tracking-tight">
            {primary}
          </span>
        </div>
        <dl className="grid grid-cols-3 gap-2 border-t pt-2">
          {secondary.slice(0, 3).map(([name, value]) => (
            <div key={name} className="min-w-0">
              <dt className="truncate text-[11px] text-muted-foreground">
                {name}
              </dt>
              <dd className="truncate font-mono text-sm tabular-nums">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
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
  const [sessionsPage, setSessionsPage] = useState<PlatformSessionsPage | null>(
    null
  )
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
    ])
      .then(([nextOverview, nextSeries, nextHeatmap]) => {
        if (cancelled) return
        setOverview(nextOverview)
        setSeries(nextSeries)
        setHeatmap(nextHeatmap)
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
    ? ([
        [t("pages.rolesOps.platform.desktop"), overview.desktop, "desktop"],
        [t("pages.rolesOps.platform.web"), overview.web, "web"],
        [t("pages.rolesOps.platform.untagged"), overview.untagged, "untagged"],
        [t("pages.rolesOps.platform.total"), overview.totals, "total"],
      ] as const)
    : []

  // 趋势图数据：把三条平台序列按 bucket 合并成一行，recharts 直接吃。
  const chartData = useMemo(() => {
    if (!series) return []
    const rows = new Map<
      string,
      {
        bucket: string
        label: string
        desktop: number
        web: number
        untagged: number
      }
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
    <section className="flex min-h-0 flex-1 flex-col gap-4 p-4 pt-0">
      {/* 页头：标题 + 一行统一筛选。时间范围是全页唯一的时间维度控制。 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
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
                onClick={() => {
                  setRange(value)
                  setPage(1)
                }}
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

      {/* 平台指标：四张同构卡片，主指标跟随当前 metric 选择，避免与下方明细表重复展示。 */}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {summaryLoading && platformCards.length === 0
          ? Array.from({ length: 4 }, (_, index) => (
              <Card
                key={index}
                className="bg-muted/40 p-2 shadow-none ring-1 ring-border/70"
              >
                <CardContent className="h-24 animate-pulse rounded-xl bg-muted/60" />
              </Card>
            ))
          : platformCards.map(([label, bucket]) => (
              <PlatformMetricCard
                key={label}
                label={label}
                bucket={bucket}
                primaryMetric={metric}
              />
            ))}
      </div>

      {/* 趋势：三个平台各画一张小倍数图，量级差百倍时也能各自看清走势。 */}
      <div className="grid gap-3">
        <Card className="min-w-0">
          <CardHeader className="gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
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
            {chartData.length ? (
              // 小倍数图：三个平台各用独立 Y 轴刻度。量级差百倍时叠加成一张图会
              // 把小值压成一条直线（未打标 217 vs Web 0），分开画才能各自看出走势。
              <div className="grid gap-4 md:grid-cols-3">
                {(["desktop", "web", "untagged"] as const).map((key) => (
                  <div key={key} className="min-w-0">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span
                          className="size-1.5 rounded-full"
                          style={{ backgroundColor: PLATFORM_COLORS[key] }}
                        />
                        {t(`pages.rolesOps.platform.${key}`)}
                      </span>
                      <span className="font-mono text-xs tabular-nums text-muted-foreground">
                        {formatMetric(
                          chartData.reduce((sum, row) => sum + row[key], 0)
                        )}
                      </span>
                    </div>
                    <ChartContainer
                      className="h-32 w-full"
                      config={{
                        [key]: {
                          label: t(`pages.rolesOps.platform.${key}`),
                          color: PLATFORM_COLORS[key],
                        },
                      }}
                    >
                      <AreaChart
                        accessibilityLayer
                        data={chartData}
                        margin={{ left: 0, right: 4, top: 4, bottom: 0 }}
                      >
                        <defs>
                          <linearGradient
                            id={`fill-${key}`}
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="1"
                          >
                            <stop
                              offset="0%"
                              stopColor={`var(--color-${key})`}
                              stopOpacity={0.3}
                            />
                            <stop
                              offset="100%"
                              stopColor={`var(--color-${key})`}
                              stopOpacity={0.02}
                            />
                          </linearGradient>
                        </defs>
                        {/* 小图只有 1/3 宽，日期标签放不下会互相挤压；时间范围在卡片底部统一标注。 */}
                        <XAxis dataKey="label" hide />
                        <YAxis
                          hide
                          domain={([, max]: readonly [number, number]) => [
                            0,
                            max === 0 ? 1 : max,
                          ]}
                        />
                        <ChartTooltip
                          content={
                            <ChartTooltipContent
                              indicator="line"
                              valueFormatter={(value) =>
                                typeof value === "number"
                                  ? formatMetric(value)
                                  : String(value)
                              }
                            />
                          }
                        />
                        <Area
                          type="monotone"
                          dataKey={key}
                          stroke={`var(--color-${key})`}
                          fill={`url(#fill-${key})`}
                          strokeWidth={2}
                          isAnimationActive={false}
                        />
                      </AreaChart>
                    </ChartContainer>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex h-32 items-center justify-center text-sm text-muted-foreground">
                {summaryLoading
                  ? t("pages.rolesOps.loading")
                  : t("pages.rolesOps.platform.noData")}
              </div>
            )}
            {/* 统计口径：原先单独一张「活跃快照」卡，信息量撑不起一张卡，收成脚注。 */}
            <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-1 border-t pt-3 text-xs">
              <div className="flex items-center gap-2">
                <dt className="text-muted-foreground">
                  {t("pages.rolesOps.platform.coverageSince")}
                </dt>
                <dd className="font-mono">
                  {coverage?.since
                    ? dateTimeFormatter.format(new Date(coverage.since))
                    : "—"}
                </dd>
              </div>
              {overview && (
                <div className="flex items-center gap-2">
                  <dt className="text-muted-foreground">
                    {t("pages.rolesOps.platform.rangeLabel")}
                  </dt>
                  <dd className="font-mono">
                    {dateTimeFormatter.format(new Date(overview.from))} –{" "}
                    {dateTimeFormatter.format(new Date(overview.to))}
                  </dd>
                </div>
              )}
              <div className="flex items-center gap-2">
                <dt className="text-muted-foreground">
                  {t("pages.rolesOps.platform.untaggedRatio")}
                </dt>
                <dd className="font-mono">
                  {coverage ? formatRatio(coverage.untaggedRatio) : "—"}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </div>

      {/* 热力图：信息密度低但占位大，收成一行紧凑布局，两个平台并排。 */}
      <Card>
        <CardHeader className="gap-1">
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
            <div className="min-w-0">
              <CardTitle>{t("pages.rolesOps.platform.detailsTitle")}</CardTitle>
              <CardDescription>
                {t("pages.rolesOps.platform.detailsDescription")}
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="gap-3">
          <Tabs
            value={detailTab}
            onValueChange={(value) => {
              setPage(1)
              setDetailTab(value as DetailTab)
            }}
          >
            {/* Tab 与筛选器同一行：先切维度、再筛，视线不用上下跳。 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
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
              {detailTab !== "clients" && (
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
              )}
            </div>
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
                        {t("pages.rolesOps.platform.clientVersion")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.firstSeen")}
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
                          <TableCell>
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                className="size-1.5 rounded-full"
                                style={{
                                  backgroundColor:
                                    PLATFORM_COLORS[row.platform] ??
                                    "var(--color-zinc-400)",
                                }}
                              />
                              {row.platform}
                            </span>
                          </TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            {row.clientVersion ?? "—"}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {dateTimeFormatter.format(
                              new Date(row.firstSeenAt)
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {dateTimeFormatter.format(new Date(row.lastSeenAt))}
                          </TableCell>
                          <TableCell className="max-w-48 truncate font-mono text-xs">
                            {/* 会话 ID 可下钻到会话详情，比死文本有用。 */}
                            <Link
                              to={`${CONSOLE_ROUTES.sessionDetail.replace(":sessionId", row.sessionId)}`}
                              className="underline-offset-2 hover:underline"
                              title={row.sessionId}
                            >
                              {row.sessionId}
                            </Link>
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableRow>
                        <TableCell colSpan={6} className="h-24 text-center">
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
                        {t("pages.rolesOps.platform.credits")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.successRateLabel")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.lastActive")}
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
                          <TableCell className="tabular-nums">
                            {row.requests}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {formatTokens(row.tokens)}
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums">
                            {row.credits}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {formatRatio(row.successRate)}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {dateTimeFormatter.format(new Date(row.lastCallAt))}
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableRow>
                        <TableCell colSpan={6} className="h-24 text-center">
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
                      <TableHead>{t("pages.rolesOps.platform.user")}</TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.metrics.requests")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.metrics.tokens")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.credits")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.sessionsCount")}
                      </TableHead>
                      <TableHead>
                        {t("pages.rolesOps.platform.successRateLabel")}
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
                          <TableCell className="tabular-nums">
                            {row.requests}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {formatTokens(row.tokens)}
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums">
                            {row.credits}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {row.sessions}
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {formatRatio(row.successRate)}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {dateTimeFormatter.format(
                              new Date(row.lastActiveAt)
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableRow>
                        <TableCell colSpan={7} className="h-24 text-center">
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

import { useEffect, useMemo, useState } from "react"
import { RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"

import { TableLoadError } from "@/components/table-load-error"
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  getPlatformHeatmap,
  getPlatformOverview,
  getPlatformSeries,
  type PlatformHeatmap,
  type PlatformInterval,
  type PlatformKey,
  type PlatformMetric,
  type PlatformOverview,
  type PlatformRange,
  type PlatformSeries,
} from "@/lib/reactor-roles-ops-api"
import { formatTokens } from "@/lib/token-format"
import { cn } from "@/lib/utils"

const RANGES: PlatformRange[] = ["24h", "7d", "30d"]
const METRICS: PlatformMetric[] = ["requests", "tokens", "active"]
const INTERVALS: PlatformInterval[] = ["hour", "day"]
const PLATFORM_KEYS: PlatformKey[] = ["desktop", "web", "untagged"]
// 平台色：桌面端用主色，Web 用青色，未打标用中性灰 —— 与趋势图、卡片、热力图共用同一套。
const PLATFORM_COLORS: Record<PlatformKey, string> = {
  desktop: "var(--color-emerald-500)",
  web: "var(--color-sky-500)",
  untagged: "var(--color-zinc-400)",
}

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
  weekdays,
}: {
  cells: PlatformHeatmap["desktop"]
  label: string
  weekdays: string[]
}) {
  const { t } = useTranslation()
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
        <div className="flex h-24 flex-col items-center justify-center gap-1 rounded-md border border-dashed px-3 text-center">
          <span className="text-xs font-medium text-foreground">
            {t("pages.rolesOps.platform.heatmapEmptyTitle", {
              platform: label,
            })}
          </span>
          <span className="text-[11px] text-muted-foreground">
            {t("pages.rolesOps.platform.heatmapEmptyDescription")}
          </span>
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
          {weekdays.map((weekday, dayIndex) => (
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
                    aria-label={`${weekday} ${hour}:00 · ${value}`}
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
  emphasis = false,
  platformKey,
}: {
  label: string
  bucket: PlatformOverview["desktop"]
  primaryMetric: PlatformMetric
  emphasis?: boolean
  platformKey?: PlatformKey | "total"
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
    <Card
      role="group"
      aria-label={label}
      className={cn(
        "min-w-0 gap-2 p-2 shadow-none",
        emphasis
          ? "bg-card ring-2 ring-foreground/10"
          : "bg-muted/40 ring-1 ring-border/70"
      )}
    >
      <CardHeader className="flex min-h-7 flex-row items-center gap-3 px-3 py-0">
        {platformKey && platformKey !== "total" ? (
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: PLATFORM_COLORS[platformKey] }}
          />
        ) : null}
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
          <span
            className={cn(
              "truncate font-medium tabular-nums tracking-tight",
              emphasis ? "text-3xl" : "text-2xl"
            )}
          >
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
  const weekdayLabels = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(locale, { weekday: "short" })
    return Array.from({ length: 7 }, (_, index) =>
      formatter.format(new Date(2026, 0, 5 + index))
    )
  }, [locale])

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
    for (const platform of PLATFORM_KEYS) {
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

  const heatPeak = useMemo(() => {
    if (!heatmap) return null
    let peak: {
      platform: PlatformKey
      weekday: number
      hour: number
      value: number
    } | null = null
    for (const platform of ["desktop", "web"] as const) {
      for (const cell of heatmap[platform]) {
        if (cell.value > 0 && (peak === null || cell.value > peak.value)) {
          peak = {
            platform,
            weekday: cell.weekday,
            hour: cell.hour,
            value: cell.value,
          }
        }
      }
    }
    return peak
  }, [heatmap])

  const coverage = overview?.coverage ?? null
  const untaggedRatio = coverage?.untaggedRatio ?? 0
  const formatMetric = (value: number) =>
    metric === "tokens" ? formatTokens(value) : String(value)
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
                onClick={() => setRange(value)}
              >
                {t(`pages.rolesOps.platform.ranges.${value}`)}
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {t("pages.rolesOps.platform.metricLabel")}
            </span>
            <Select
              items={METRICS.map((value) => ({
                value,
                label: t(`pages.rolesOps.platform.metrics.${value}`),
              }))}
              value={metric}
              onValueChange={(value) => setMetric(value as PlatformMetric)}
            >
              <SelectTrigger
                className="w-28"
                aria-label={t("pages.rolesOps.platform.metricLabel")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {METRICS.map((value) => (
                  <SelectItem
                    key={value}
                    value={value}
                    label={t(`pages.rolesOps.platform.metrics.${value}`)}
                  >
                    {t(`pages.rolesOps.platform.metrics.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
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

      {untaggedRatio >= 0.2 ? (
        <div
          role="status"
          className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300"
        >
          {t("pages.rolesOps.platform.untaggedWarning", {
            ratio: formatRatio(untaggedRatio),
          })}
        </div>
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
          : platformCards.map(([label, bucket, platformKey]) => (
              <PlatformMetricCard
                key={label}
                label={label}
                bucket={bucket}
                primaryMetric={metric}
                platformKey={platformKey}
                emphasis={platformKey === "total"}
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
                  items={INTERVALS.map((value) => ({
                    value,
                    label: t(`pages.rolesOps.platform.intervals.${value}`),
                  }))}
                  value={interval}
                  onValueChange={(value) =>
                    setInterval(value as PlatformInterval)
                  }
                >
                  <SelectTrigger
                    className="w-24"
                    aria-label={t("pages.rolesOps.platform.intervalLabel")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INTERVALS.map((value) => (
                      <SelectItem
                        key={value}
                        value={value}
                        label={t(`pages.rolesOps.platform.intervals.${value}`)}
                      >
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
              <>
                {/* 三条线共用一张图和同一 Y 轴，悬停时直接比较同一时段的平台差异。 */}
                <div className="mb-2 flex flex-wrap items-center gap-x-5 gap-y-2">
                  {PLATFORM_KEYS.map((key) => (
                    <span
                      key={key}
                      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
                    >
                      <span
                        className="size-2 rounded-full"
                        style={{ backgroundColor: PLATFORM_COLORS[key] }}
                      />
                      {t(`pages.rolesOps.platform.${key}`)}
                      <span className="font-mono tabular-nums text-foreground">
                        {formatMetric(
                          chartData.reduce((sum, row) => sum + row[key], 0)
                        )}
                      </span>
                    </span>
                  ))}
                </div>
                <ChartContainer
                  className="h-72 w-full"
                  config={Object.fromEntries(
                    PLATFORM_KEYS.map((key) => [
                      key,
                      {
                        label: t(`pages.rolesOps.platform.${key}`),
                        color: PLATFORM_COLORS[key],
                      },
                    ])
                  )}
                >
                  <LineChart
                    accessibilityLayer
                    data={chartData}
                    margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
                  >
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={false}
                      minTickGap={32}
                      tickMargin={8}
                    />
                    <YAxis
                      tickLine={false}
                      axisLine={false}
                      width={48}
                      allowDecimals={false}
                      tickFormatter={(value) => formatMetric(Number(value))}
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
                    {PLATFORM_KEYS.map((key) => (
                      <Line
                        key={key}
                        type="monotone"
                        dataKey={key}
                        name={t(`pages.rolesOps.platform.${key}`)}
                        stroke={PLATFORM_COLORS[key]}
                        strokeWidth={2}
                        dot={false}
                        activeDot={{ r: 4 }}
                        isAnimationActive={false}
                      />
                    ))}
                  </LineChart>
                </ChartContainer>
              </>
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
        <CardHeader className="gap-2">
          <div className="space-y-1">
            <CardTitle>{t("pages.rolesOps.platform.heatmapTitle")}</CardTitle>
            <CardDescription>
              {t("pages.rolesOps.platform.heatmapDescription")}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              {t("pages.rolesOps.platform.heatmapLow")}
              <span className="flex gap-0.5" aria-hidden="true">
                {Array.from({ length: 5 }, (_, index) => (
                  <span
                    key={index}
                    className="size-2.5 rounded-[2px] bg-primary"
                    style={{ opacity: 0.15 + index * 0.2 }}
                  />
                ))}
              </span>
              {t("pages.rolesOps.platform.heatmapHigh")}
            </span>
            {heatPeak ? (
              <span>
                {t("pages.rolesOps.platform.heatmapPeak", {
                  platform: t(`pages.rolesOps.platform.${heatPeak.platform}`),
                  weekday: weekdayLabels[heatPeak.weekday],
                  hour: heatPeak.hour,
                })}
              </span>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="grid gap-5 xl:grid-cols-2">
          {heatmap ? (
            <>
              <HeatmapGrid
                cells={heatmap.desktop}
                label={t("pages.rolesOps.platform.desktop")}
                weekdays={weekdayLabels}
              />
              <HeatmapGrid
                cells={heatmap.web}
                label={t("pages.rolesOps.platform.web")}
                weekdays={weekdayLabels}
              />
            </>
          ) : (
            <div className="py-6 text-sm text-muted-foreground">
              {t("pages.rolesOps.loading")}
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  )
}

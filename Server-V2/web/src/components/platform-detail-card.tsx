import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"

import { TableLoadError } from "@/components/table-load-error"
import { TableLoading } from "@/components/table-loading"
import { TablePagination } from "@/components/table-pagination"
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
import {
  listPlatformModels,
  listPlatformSessions,
  listPlatformUsers,
  type PlatformKey,
  type PlatformModelsPage,
  type PlatformRange,
  type PlatformSessionsPage,
  type PlatformUsersPage,
} from "@/lib/reactor-roles-ops-api"
import { CONSOLE_ROUTES } from "@/lib/routes"
import { formatTokens } from "@/lib/token-format"

const PAGE_SIZE = 20
const RANGES: PlatformRange[] = ["24h", "7d", "30d"]
const PLATFORM_FILTERS: Array<PlatformKey | "all"> = [
  "all",
  "desktop",
  "web",
  "untagged",
]

type DetailKind = "sessions" | "models" | "users"
type DetailPage = PlatformSessionsPage | PlatformModelsPage | PlatformUsersPage

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatRatio(value: number): string {
  return `${Math.round(value * 1000) / 10}%`
}

export function PlatformDetailCard({ kind }: { kind: DetailKind }) {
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

  const [range, setRange] = useState<PlatformRange>("7d")
  const [platformFilter, setPlatformFilter] = useState<PlatformKey | "all">(
    "all"
  )
  const [page, setPage] = useState(1)
  const [searchInput, setSearchInput] = useState("")
  const [search, setSearch] = useState("")
  const [reloadKey, setReloadKey] = useState(0)
  const [data, setData] = useState<DetailPage | null>(null)
  const [loadedKey, setLoadedKey] = useState("")
  const [error, setError] = useState("")
  const requestKey = `${kind}:${range}:${page}:${platformFilter}:${search}:${reloadKey}`
  const loading = loadedKey !== requestKey

  const titleKey =
    kind === "sessions"
      ? "pages.rolesOps.platform.sessionDetailsTitle"
      : kind === "models"
        ? "pages.rolesOps.platform.modelDetailsTitle"
        : "pages.rolesOps.platform.userDetailsTitle"
  const descriptionKey =
    kind === "sessions"
      ? "pages.rolesOps.platform.sessionDetailsDescription"
      : kind === "models"
        ? "pages.rolesOps.platform.modelDetailsDescription"
        : "pages.rolesOps.platform.userDetailsDescription"

  useEffect(() => {
    const timer = window.setTimeout(
      () => setSearch(searchInput.trim()),
      searchInput ? 250 : 0
    )
    return () => window.clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    let cancelled = false
    const common = {
      range,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
      ...(platformFilter === "all" ? {} : { platform: platformFilter }),
    } as const
    const request =
      kind === "sessions"
        ? listPlatformSessions({
            ...common,
            ...(search ? { uid: search } : {}),
          })
        : kind === "models"
          ? listPlatformModels(common)
          : listPlatformUsers({
              ...common,
              ...(search ? { search } : {}),
            })

    request
      .then((result) => {
        if (cancelled) return
        setData(result)
        setError("")
        setLoadedKey(requestKey)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setError(messageOf(reason))
        setLoadedKey(requestKey)
      })
    return () => {
      cancelled = true
    }
  }, [kind, page, platformFilter, range, reloadKey, requestKey, search])

  const platformItems = PLATFORM_FILTERS.map((value) => ({
    value,
    label:
      value === "all"
        ? t("pages.rolesOps.platform.allPlatforms")
        : t(`pages.rolesOps.platform.${value}`),
  }))
  const sessions =
    kind === "sessions" ? (data as PlatformSessionsPage | null) : null
  const models = kind === "models" ? (data as PlatformModelsPage | null) : null
  const users = kind === "users" ? (data as PlatformUsersPage | null) : null
  const total = data?.total ?? 0
  const itemCount = data?.items.length ?? 0

  const emptyRow = (colSpan: number) => (
    <TableRow>
      <TableCell colSpan={colSpan} className="h-24 text-center">
        {loading && !data ? (
          <TableLoading />
        ) : (
          t("pages.rolesOps.platform.noData")
        )}
      </TableCell>
    </TableRow>
  )

  const renderSessions = () => (
    <>
      <TableHeader className="sticky top-0 z-10 bg-card">
        <TableRow>
          <TableHead>{t("pages.rolesOps.platform.sessionUser")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.platform")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.clientVersion")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.firstSeen")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.lastSeen")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.sessionId")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sessions?.items.length
          ? sessions.items.map((row) => (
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
                        backgroundColor: {
                          desktop: "var(--color-emerald-500)",
                          web: "var(--color-sky-500)",
                          untagged: "var(--color-zinc-400)",
                        }[row.platform],
                      }}
                    />
                    {t(`pages.rolesOps.platform.${row.platform}`, {
                      defaultValue: row.platform,
                    })}
                  </span>
                </TableCell>
                <TableCell className="font-mono text-xs text-muted-foreground">
                  {row.clientVersion ?? "—"}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {dateTimeFormatter.format(new Date(row.firstSeenAt))}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {dateTimeFormatter.format(new Date(row.lastSeenAt))}
                </TableCell>
                <TableCell className="max-w-48 truncate font-mono text-xs">
                  <Link
                    to={CONSOLE_ROUTES.sessionDetail.replace(
                      ":sessionId",
                      row.sessionId
                    )}
                    className="underline-offset-2 hover:underline"
                    title={row.sessionId}
                  >
                    {row.sessionId}
                  </Link>
                </TableCell>
              </TableRow>
            ))
          : emptyRow(6)}
      </TableBody>
    </>
  )

  const renderModels = () => (
    <>
      <TableHeader className="sticky top-0 z-10 bg-card">
        <TableRow>
          <TableHead>{t("pages.rolesOps.platform.model")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.metrics.requests")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.metrics.tokens")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.credits")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.successRateLabel")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.lastActive")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {models?.items.length
          ? models.items.map((row) => (
              <TableRow key={row.modelId}>
                <TableCell>
                  <div>{row.name}</div>
                  <div className="font-mono text-xs text-muted-foreground">
                    {row.modelId}
                  </div>
                </TableCell>
                <TableCell className="tabular-nums">{row.requests}</TableCell>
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
          : emptyRow(6)}
      </TableBody>
    </>
  )

  const renderUsers = () => (
    <>
      <TableHeader className="sticky top-0 z-10 bg-card">
        <TableRow>
          <TableHead>{t("pages.rolesOps.platform.user")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.metrics.requests")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.metrics.tokens")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.credits")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.sessionsCount")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.successRateLabel")}</TableHead>
          <TableHead>{t("pages.rolesOps.platform.lastActive")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {users?.items.length
          ? users.items.map((row) => (
              <TableRow key={row.userId}>
                <TableCell>
                  <div>{row.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {row.email}
                  </div>
                </TableCell>
                <TableCell className="tabular-nums">{row.requests}</TableCell>
                <TableCell className="tabular-nums">
                  {formatTokens(row.tokens)}
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums">
                  {row.credits}
                </TableCell>
                <TableCell className="tabular-nums">{row.sessions}</TableCell>
                <TableCell className="tabular-nums">
                  {formatRatio(row.successRate)}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {dateTimeFormatter.format(new Date(row.lastActiveAt))}
                </TableCell>
              </TableRow>
            ))
          : emptyRow(7)}
      </TableBody>
    </>
  )

  return (
    <Card className="min-w-0 gap-2 bg-muted/40 p-2 shadow-none ring-1 ring-border/70">
      <CardHeader className="gap-3 px-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle>{t(titleKey)}</CardTitle>
            <CardDescription>{t(descriptionKey)}</CardDescription>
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
            <Select
              items={platformItems}
              value={platformFilter}
              onValueChange={(value) => {
                setPlatformFilter(value as PlatformKey | "all")
                setPage(1)
              }}
            >
              <SelectTrigger
                className="w-32"
                aria-label={t("pages.rolesOps.platform.platform")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PLATFORM_FILTERS.map((value) => (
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
            {kind !== "models" ? (
              <Input
                className="w-56"
                value={searchInput}
                onChange={(event) => {
                  setSearchInput(event.target.value)
                  setPage(1)
                }}
                placeholder={
                  kind === "sessions"
                    ? t("pages.rolesOps.platform.searchSessionUser")
                    : t("pages.rolesOps.platform.searchUser")
                }
              />
            ) : null}
          </div>
        </div>
      </CardHeader>
      <CardContent className="min-w-0 gap-3 rounded-xl border border-border/60 bg-card p-4">
        {error ? (
          <TableLoadError
            error={error}
            onRetry={() => {
              setError("")
              setReloadKey((value) => value + 1)
            }}
          />
        ) : null}
        <div className="max-h-[28rem] overflow-auto">
          <Table aria-busy={loading}>
            {kind === "sessions"
              ? renderSessions()
              : kind === "models"
                ? renderModels()
                : renderUsers()}
          </Table>
        </div>
        <TablePagination
          page={page}
          pageSize={PAGE_SIZE}
          itemCount={itemCount}
          total={total}
          loading={loading}
          onPrevious={() => setPage((value) => Math.max(1, value - 1))}
          onNext={() => setPage((value) => value + 1)}
        />
      </CardContent>
    </Card>
  )
}

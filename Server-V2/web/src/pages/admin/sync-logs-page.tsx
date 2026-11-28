import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoadError } from "@/components/table-load-error"
import { TableLoading } from "@/components/table-loading"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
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
import { syncLogsApi, type SyncLog } from "@/lib/reactor-governance-api"

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function logVariant(
  status: string
): "successOutline" | "destructiveOutline" | "warningOutline" | "outline" {
  if (status === "success") return "successOutline"
  if (status === "failed") return "destructiveOutline"
  if (status === "running") return "warningOutline"
  return "outline"
}

export function SyncLogsPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const [status, setStatus] = useState("all")
  const [revision, setRevision] = useState(0)
  const [response, setResponse] = useState<{
    key: string
    data?: SyncLog[]
    error?: string
  }>()
  const requestKey = String(revision)
  const loading = response?.key !== requestKey
  const error = response?.key === requestKey ? (response.error ?? "") : ""

  useEffect(() => {
    let cancelled = false
    syncLogsApi
      .list(100)
      .then((result) => {
        if (!cancelled) setResponse({ key: requestKey, data: result })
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
  }, [requestKey, revision, showToast])

  const visibleLogs = useMemo(() => {
    const logs =
      response?.key === requestKey ? (response.data ?? []) : []
    return status === "all"
      ? logs
      : logs.filter((log) => log.status === status)
  }, [requestKey, response, status])
  const locale = i18n.resolvedLanguage ?? i18n.language
  const formatter = useMemo(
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

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <div className="flex flex-wrap items-center gap-2 px-[var(--card-spacing)]">
            <Select
              items={[
                {
                  value: "all",
                  label: t("pages.governance.common.allStatus"),
                },
                {
                  value: "running",
                  label: t("pages.governance.syncLogs.statuses.running"),
                },
                {
                  value: "success",
                  label: t("pages.governance.syncLogs.statuses.success"),
                },
                {
                  value: "failed",
                  label: t("pages.governance.syncLogs.statuses.failed"),
                },
              ]}
              value={status}
              onValueChange={(value) => setStatus(value ?? "all")}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="all">
                    {t("pages.governance.common.allStatus")}
                  </SelectItem>
                  <SelectItem value="running">
                    {t("pages.governance.syncLogs.statuses.running")}
                  </SelectItem>
                  <SelectItem value="success">
                    {t("pages.governance.syncLogs.statuses.success")}
                  </SelectItem>
                  <SelectItem value="failed">
                    {t("pages.governance.syncLogs.statuses.failed")}
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
            <Badge variant="secondary">
              {t("pages.governance.common.total", {
                count: visibleLogs.length,
              })}
            </Badge>
            <Button
              type="button"
              variant="outline"
              className="ms-auto"
              disabled={loading}
              onClick={() => setRevision((value) => value + 1)}
            >
              {t("pages.governance.common.refresh")}
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-auto [&_[data-slot=table-container]]:h-full">
            <Table
              className={!visibleLogs.length ? "h-full" : undefined}
              aria-label={t("pages.governance.syncLogs.title")}
              aria-busy={loading}
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead className="ps-[var(--card-spacing)]">
                    {t("pages.governance.syncLogs.columns.id")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.syncLogs.columns.status")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.syncLogs.columns.startedAt")}
                  </TableHead>
                  <TableHead>
                    {t("pages.governance.syncLogs.columns.finishedAt")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.governance.syncLogs.columns.total")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.governance.syncLogs.columns.created")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.governance.syncLogs.columns.updated")}
                  </TableHead>
                  <TableHead className="text-end">
                    {t("pages.governance.syncLogs.columns.disabled")}
                  </TableHead>
                  <TableHead className="pe-[var(--card-spacing)]">
                    {t("pages.governance.syncLogs.columns.message")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody
                className={!visibleLogs.length ? "h-full" : undefined}
              >
                {visibleLogs.length ? (
                  visibleLogs.map((log) => (
                    <TableRow key={log.id}>
                      <TableCell className="ps-[var(--card-spacing)] font-mono">
                        {log.id}
                      </TableCell>
                      <TableCell>
                        <Badge variant={logVariant(log.status)}>
                          {t(
                            `pages.governance.syncLogs.statuses.${log.status}`,
                            { defaultValue: log.status }
                          )}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {log.startedAt
                          ? formatter.format(new Date(log.startedAt))
                          : "—"}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {log.finishedAt
                          ? formatter.format(new Date(log.finishedAt))
                          : "—"}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {log.total}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {log.created}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {log.updated}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">
                        {log.disabled}
                      </TableCell>
                      <TableCell
                        className="max-w-80 truncate pe-[var(--card-spacing)] text-muted-foreground"
                        title={log.message}
                      >
                        {log.message || "—"}
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow className="h-full">
                    <TableCell
                      colSpan={9}
                      className="h-full py-12 text-center text-muted-foreground"
                    >
                      {loading ? (
                        <TableLoading />
                      ) : error ? (
                        <TableLoadError
                          error={error}
                          onRetry={() =>
                            setRevision((value) => value + 1)
                          }
                        />
                      ) : (
                        t("pages.governance.common.empty")
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </section>
  )
}

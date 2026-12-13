import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Loading03Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { api } from "@/lib/api"
import { base, localized } from "@/lib/resources"

const key = "resources.connectorUsage"

type ConnectorUsageItem = {
  id: string
  name: string
  name_i18n?: Record<string, string>
  enabled: boolean
  transport: string
  description: string
  description_i18n?: Record<string, string>
  calls: number
  failed_calls: number
  used_users: number
  visible_users: number
  last_used_at: string | null
  /** false = 本机连接器，不经网关，调用数据不可信。 */
  counts_calls: boolean
}

/**
 * 连接器使用分析。
 *
 * 关键口径（见 docs/specs/resource-analysis-tab.md §3）：只有远端 MCP
 * （`transport != "local"`）由服务端代理调用、`mcp_tool_calls` 才有记录。
 * 本机工程软件在客户端本地执行，服务端永远没有调用数据——所以那类行显示
 * 「本机诊断」而不是一个会误导人的 0。
 */
export function ConnectorUsagePanel() {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? i18n.language
  const [items, setItems] = useState<ConnectorUsageItem[]>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [revision, setRevision] = useState(0)

  const reload = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError(undefined)
    api<{ items: ConnectorUsageItem[] }>(`${base}/market/connector-usage`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((data) => {
        if (!disposed) setItems(data.items ?? [])
      })
      .catch((reason: unknown) => {
        if (disposed) return
        setItems(undefined)
        setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (!disposed) setLoading(false)
      })
    return () => {
      disposed = true
      controller.abort()
    }
  }, [revision])

  if (loading) {
    return (
      <p className="flex items-center gap-2 py-12 text-sm text-muted-foreground">
        <HugeiconsIcon icon={Loading03Icon} className="animate-spin" />
        {t(`${key}.loading`)}
      </p>
    )
  }

  if (error) {
    return (
      <div className="flex flex-col items-start gap-3 py-8">
        <p className="text-sm text-destructive">{error}</p>
        <Button type="button" variant="outline" onClick={reload}>
          {t("statistics.retry")}
        </Button>
      </div>
    )
  }

  const rows = items ?? []
  if (rows.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        {t(`${key}.empty`)}
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{t(`${key}.note`)}</p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t(`${key}.columns.name`)}</TableHead>
            <TableHead>{t(`${key}.columns.transport`)}</TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.visibleUsers`)}
            </TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.calls`)}
            </TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.failedCalls`)}
            </TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.usedUsers`)}
            </TableHead>
            <TableHead>{t(`${key}.columns.lastUsedAt`)}</TableHead>
            <TableHead>{t(`${key}.columns.status`)}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell className="font-medium">
                {
                  localized(
                    {
                      name: row.name,
                      name_i18n: row.name_i18n,
                      description: row.description,
                      description_i18n: row.description_i18n,
                    },
                    language
                  ).name
                }
              </TableCell>
              <TableCell className="text-muted-foreground">
                {row.transport === "local"
                  ? t(`${key}.transport.local`)
                  : t(`${key}.transport.remote`)}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {row.visible_users}
              </TableCell>
              {row.counts_calls ? (
                <>
                  <TableCell className="text-end tabular-nums">
                    {row.calls}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">
                    {row.failed_calls}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">
                    {row.used_users}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {row.last_used_at
                      ? new Date(row.last_used_at).toLocaleString()
                      : "—"}
                  </TableCell>
                </>
              ) : (
                <TableCell
                  colSpan={4}
                  className="text-sm text-muted-foreground"
                >
                  {t(`${key}.localNotCounted`)}
                </TableCell>
              )}
              <TableCell>
                {row.enabled ? (
                  <span className="text-sm">{t(`${key}.status.enabled`)}</span>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    {t(`${key}.status.disabled`)}
                  </span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

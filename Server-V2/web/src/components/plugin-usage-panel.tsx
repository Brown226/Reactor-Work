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
import { base } from "@/lib/resources"

const key = "resources.pluginUsage"

type PluginUsageItem = {
  id: string
  name: string
  display_name: string
  version: string
  category: string
  published: boolean
  download_count: number
  visible_users: number
  updated_at: string
}

/**
 * 插件使用分析。
 *
 * 口径：下载次数来自 plugin_marketplace.download_count（服务端下载接口自增），
 * 可见人数由 reactor_plugin_policy 展开到用户；安装/启用是客户端本地状态
 * （installed_plugins.json / enabledPlugins），服务端没有事实表，因此不展示，
 * 避免再出现一列恒为 0 的假指标。
 */
export function PluginUsagePanel() {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const [items, setItems] = useState<PluginUsageItem[]>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [revision, setRevision] = useState(0)

  const reload = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError(undefined)
    api<{ items: PluginUsageItem[] }>(`${base}/market/plugin-usage`, {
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
            <TableHead>{t(`${key}.columns.version`)}</TableHead>
            <TableHead>{t(`${key}.columns.category`)}</TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.downloads`)}
            </TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.visibleUsers`)}
            </TableHead>
            <TableHead>{t(`${key}.columns.updatedAt`)}</TableHead>
            <TableHead>{t(`${key}.columns.status`)}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id}>
              <TableCell className="font-medium">
                {row.display_name || row.name}
              </TableCell>
              <TableCell className="tabular-nums text-muted-foreground">
                {row.version || "—"}
              </TableCell>
              <TableCell className="text-muted-foreground">
                {row.category || "—"}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {row.download_count}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {row.visible_users}
              </TableCell>
              <TableCell className="text-muted-foreground">
                {row.updated_at
                  ? new Date(row.updated_at).toLocaleString(locale)
                  : "—"}
              </TableCell>
              <TableCell>
                {row.published ? (
                  <span className="text-sm">
                    {t(`${key}.status.published`)}
                  </span>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    {t(`${key}.status.unpublished`)}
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

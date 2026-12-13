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

const key = "resources.usage"

export type MarketUsageKind = "skill" | "expert"

type MarketUsageItem = {
  kind: string
  id: string
  name: string
  name_i18n?: Record<string, string>
  enabled: boolean
  installed_users: number
  enabled_users: number
  favorited_users: number
  visible_users: number
  last_installed_at: string | null
  used_users: number
  calls: number
  last_used_at: string | null
}

/**
 * 资源安装 + 使用分析。
 *
 * 数据来自 `GET /api/admin/v1/market/usage`：
 *   - 安装侧聚合 user_skill_state / user_expert_state（市场页安装/收藏/启停真实写入）；
 *   - 使用侧聚合 resource_usage（审计通道的 skill_use / expert_use 事件回流）。
 *
 * 为什么使用侧不走 user_skill_state.used_at：客户端从不调用
 * `POST /skills/{id}/use`，那一列恒为 NULL。契约见
 * docs/specs/resource-analysis-tab.md。
 */
export function MarketUsagePanel({ kind }: { kind: MarketUsageKind }) {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? i18n.language
  const [items, setItems] = useState<MarketUsageItem[]>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [revision, setRevision] = useState(0)

  const reload = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    let disposed = false
    setLoading(true)
    setError(undefined)
    api<{ items: MarketUsageItem[] }>(`${base}/market/usage?kind=${kind}`, {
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
  }, [kind, revision])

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
            <TableHead className="text-end">
              {t(`${key}.columns.installedUsers`)}
            </TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.enabledUsers`)}
            </TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.favoritedUsers`)}
            </TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.visibleUsers`)}
            </TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.usedUsers`)}
            </TableHead>
            <TableHead className="text-end">
              {t(`${key}.columns.calls`)}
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
                      description: "",
                    },
                    language
                  ).name
                }
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {row.installed_users}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {row.enabled_users}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {row.favorited_users}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {row.visible_users}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {row.used_users}
              </TableCell>
              <TableCell className="text-end tabular-nums">
                {row.calls}
              </TableCell>
              <TableCell className="text-muted-foreground">
                {row.last_used_at
                  ? new Date(row.last_used_at).toLocaleString()
                  : "—"}
              </TableCell>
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

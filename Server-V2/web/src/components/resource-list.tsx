import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowLeft01Icon, ArrowRight01Icon } from "@hugeicons/core-free-icons"
import {
  type useResourceList,
  type ResourceType,
} from "@/hooks/use-resource-list"
import { ResourceNotice } from "@/components/resource-notice"
import { PageSizeSelect } from "@/components/page-size-select"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"

type Props = {
  page: Omit<ReturnType<typeof useResourceList<unknown>>, "run">
  typeLabel: string
  systemLabel: string
  /** 不传则不渲染「用户」页签：Reactor 部署里终端用户不会创建资源，
   *  用户页签永远为空且只读（模型页例外，它用该页签挂供应商设置）。 */
  userLabel?: string
  /**
   * 「分析」页签标题。传入即启用该页签，内容由 analysisContent 提供。
   * 与「用户」页签的区别：分析页签**不切换 ownership_type**，
   * 因此不会触发资源列表请求，只渲染 analysisContent。
   */
  analysisLabel?: string
  analysisContent?: ReactNode
  searchPlaceholder?: string
  searchClassName?: string
  error?: string
  pending?: boolean
  actions?: ReactNode
  /** 分类筛选栏：渲染在页签行下方，切换时由调用方重置分页。 */
  filters?: ReactNode
  /** 覆盖「用户」页签内容（模型页用它挂供应商设置）。不传则回落到 children。 */
  userContent?: ReactNode
  children: ReactNode
}

export function ResourceList({
  page,
  typeLabel,
  systemLabel,
  userLabel,
  analysisLabel,
  analysisContent,
  searchPlaceholder,
  searchClassName,
  error = "",
  pending = false,
  actions,
  filters,
  userContent,
  children,
}: Props) {
  const { t } = useTranslation()
  const busy = page.pending || pending
  const placeholder = searchPlaceholder ?? t("resources.ruleSearchPlaceholder")
  // 分析页签是纯只读视图，不参与 ownership_type 切换，所以用独立状态。
  const [analysisOpen, setAnalysisOpen] = useState(false)
  return (
    <>
      <Tabs
        className="-m-1 min-h-0 flex-1 gap-4 overflow-hidden p-1"
        value={analysisOpen ? "analysis" : page.type}
        onValueChange={(value) => {
          if (value === "analysis") {
            setAnalysisOpen(true)
            return
          }
          setAnalysisOpen(false)
          page.setType(value as ResourceType)
        }}
      >
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <TabsList className="shrink-0" aria-label={typeLabel}>
            <TabsTrigger value="system" disabled={busy}>
              {systemLabel}
            </TabsTrigger>
            {userLabel ? (
              <TabsTrigger value="user" disabled={busy}>
                {userLabel}
              </TabsTrigger>
            ) : null}
            {analysisLabel ? (
              <TabsTrigger value="analysis" disabled={busy}>
                {analysisLabel}
              </TabsTrigger>
            ) : null}
          </TabsList>
          <form
            className={cn(
              "order-2 flex basis-full items-center gap-2 sm:order-none sm:min-w-40 sm:max-w-72 sm:flex-1 sm:basis-0",
              searchClassName
            )}
            onSubmit={page.handleSearch}
          >
            <Input
              type="search"
              value={page.searchDraft}
              onChange={(event) => page.setSearchDraft(event.target.value)}
              placeholder={placeholder}
              aria-label={placeholder}
              disabled={busy || analysisOpen}
            />
          </form>
          {page.type === "system" && !analysisOpen && actions}
        </div>
        {filters && page.type === "system" && !analysisOpen && (
          <div className="shrink-0">{filters}</div>
        )}
        <TabsContent
          key={analysisOpen ? "analysis" : page.type}
          value={analysisOpen ? "analysis" : page.type}
          className="min-h-0 overflow-hidden"
        >
          {analysisOpen ? (
            <div className="flex h-full min-h-0 flex-col overflow-auto p-px">
              {analysisContent}
            </div>
          ) : page.type === "user" && userContent ? (
            <div className="flex h-full min-h-0 flex-col overflow-auto p-px">
              {userContent}
            </div>
          ) : (
          <ScrollArea
            key={`${page.search}:${page.page}:${page.pageSize}`}
            className="h-full"
          >
            <div className="flex flex-col gap-4 p-px">
              <ResourceNotice
                error={page.error || error}
                loading={page.loading}
                pending={busy}
              />
              {page.error && (
                <Button
                  className="self-start"
                  type="button"
                  variant="outline"
                  onClick={page.reload}
                >
                  {t("statistics.retry")}
                </Button>
              )}
              {!page.loading && !page.error && page.items.length === 0 && (
                <p className="py-12 text-center text-sm text-muted-foreground">
                  {t("statistics.empty")}
                </p>
              )}
              {children}
            </div>
          </ScrollArea>
          )}
        </TabsContent>
      </Tabs>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <PageSizeSelect
          value={page.pageSize}
          onValueChange={page.setPageSize}
          disabled={busy || analysisOpen}
        />
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {t("pages.sessionReporting.clients.cursorPage", {
              page: page.page,
            })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            disabled={page.loading || busy || analysisOpen || page.page === 1}
            onClick={() => page.previousPage()}
            aria-label={t("pages.operationLogs.pagination.previous")}
          >
            <HugeiconsIcon
              icon={ArrowLeft01Icon}
              className="[[dir=rtl]_&]:rotate-180"
            />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            disabled={
              page.loading || busy || analysisOpen || !page.nextCursor
            }
            onClick={page.nextPage}
            aria-label={t("pages.operationLogs.pagination.next")}
          >
            <HugeiconsIcon
              icon={ArrowRight01Icon}
              className="[[dir=rtl]_&]:rotate-180"
            />
          </Button>
        </div>
      </div>
    </>
  )
}

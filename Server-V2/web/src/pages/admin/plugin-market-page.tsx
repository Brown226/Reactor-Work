import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import {
  Delete02Icon,
  Edit02Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { PluginUsagePanel } from "@/components/plugin-usage-panel"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { SkillTagSelect } from "@/components/skill-tag-select"
import { TagFilterBar } from "@/components/tag-filter-bar"
import { useTagsOfKind } from "@/hooks/use-skill-tags"
import { TableLoadError } from "@/components/table-load-error"
import { getCreatorInitial } from "@/lib/utils"
import { TableLoading } from "@/components/table-loading"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { PluginPolicyDialog } from "@/components/plugin-policy-panel"
import { Card, CardContent } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import {
  clearPluginIcon,
  deletePlugin,
  getPluginMarketplaceURL,
  listPluginPolicies,
  listPlugins,
  setPluginPublished,
  updatePlugin,
  uploadPlugin,
  uploadPluginIcon,
  type AdminPlugin,
  type PluginMarketplaceURL,
  type PluginPolicy,
} from "@/lib/plugin-market-api"
import {
  inspectPluginPackage,
  PluginPackageError,
  type PluginPackageAnalysis,
} from "@/lib/plugin-package"

const PAGE_SIZE = 20

type PluginForm = {
  displayName: string
  description: string
  author: string
  tagIds: string[]
}

type DialogState = { mode: "create" } | { mode: "edit"; plugin: AdminPlugin }

const EMPTY_FORM: PluginForm = {
  displayName: "",
  description: "",
  author: "",
  tagIds: [],
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 插件图标：有图就显示图，没有（或加载失败）回退到首字母。
 *
 * 与客户端 PluginIcon 的行为对齐——客户端在 icon 为空或图片加载失败时
 * 也会退回占位图标。管理台提前展示同样的回退效果，管理员才能判断
 * 「不传图标」在客户端长什么样。
 */
function PluginIconPreview({
  src,
  name,
  size = "size-12",
}: {
  src: string
  name: string
  size?: string
}) {
  const [failed, setFailed] = useState(false)
  // src 变化（换图/清除）后要重置失败态，否则新图也会被当成坏的。
  const [lastSrc, setLastSrc] = useState(src)
  if (src !== lastSrc) {
    setLastSrc(src)
    setFailed(false)
  }
  const initial = getCreatorInitial(name || "?")
  const showImage = Boolean(src) && !failed
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted ${size}`}
    >
      {showImage ? (
        <img
          src={src}
          alt=""
          draggable={false}
          className="size-full object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="text-sm font-semibold text-muted-foreground">
          {initial}
        </span>
      )}
    </span>
  )
}

function formatBytes(value: number, formatter: Intl.NumberFormat): string {
  if (!value) return "—"
  const units = ["B", "KB", "MB", "GB"]
  let amount = value
  let unit = 0
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024
    unit += 1
  }
  return `${formatter.format(amount)} ${units[unit]}`
}

export function PluginMarketPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const availableTags = useTagsOfKind("plugin")
  const [tagsOpen, setTagsOpen] = useState(false)
  const locale = i18n.resolvedLanguage ?? i18n.language
  const numberFormatter = useMemo(
    () => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
    [locale]
  )
  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }),
    [locale]
  )

  const [revision, setRevision] = useState(0)
  // 列表 / 分析两个视图；分析是纯只读，切换不触发列表请求。
  const [view, setView] = useState<"plugins" | "analysis">("plugins")
  const [response, setResponse] = useState<{
    key: string
    items?: AdminPlugin[]
    total?: number
    error?: string
  }>()
  const [searchDraft, setSearchDraft] = useState("")
  const [search, setSearch] = useState("")
  const [tag, setTag] = useState("")
  const [page, setPage] = useState(1)
  const [marketplace, setMarketplace] = useState<PluginMarketplaceURL | null>(null)

  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [form, setForm] = useState<PluginForm>(EMPTY_FORM)
  const [file, setFile] = useState<File | null>(null)
  const [analysis, setAnalysis] = useState<PluginPackageAnalysis | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  // 图标：新选的文件、本地预览地址、以及「清除现有图标」标记。
  const [iconFile, setIconFile] = useState<File | null>(null)
  const [iconPreview, setIconPreview] = useState<string | null>(null)
  const [clearIcon, setClearIcon] = useState(false)
  const [busy, setBusy] = useState(false)
  const [publishingId, setPublishingId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<AdminPlugin | null>(null)
  // 插件可用性：按行打开弹窗，一次只配一个插件。
  const [policyTarget, setPolicyTarget] = useState<AdminPlugin | null>(null)
  const [policies, setPolicies] = useState<PluginPolicy[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const iconInputRef = useRef<HTMLInputElement>(null)

  const requestKey = `${revision}:${page}:${search}:${tag}`
  const loading = response?.key !== requestKey
  const error = response?.key === requestKey ? (response.error ?? "") : ""
  const items = response?.key === requestKey ? (response.items ?? []) : []
  const total = response?.key === requestKey ? (response.total ?? 0) : 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  useEffect(() => {
    let cancelled = false
    listPlugins({ page, pageSize: PAGE_SIZE, q: search || undefined, tag: tag || undefined })
      .then((result) => {
        if (cancelled) return
        setResponse({
          key: requestKey,
          items: result.items,
          total: result.total,
        })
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
  }, [requestKey, page, search, tag, showToast])

  useEffect(() => {
    let cancelled = false
    getPluginMarketplaceURL()
      .then((result) => {
        if (!cancelled) setMarketplace(result)
      })
      .catch(() => {
        // 地址只用于提示，取不到不阻断页面主流程。
        if (!cancelled) setMarketplace(null)
      })
    return () => {
      cancelled = true
    }
  }, [revision])

  const reload = () => setRevision((value) => value + 1)

  // 插件可用性策略：只用于行内徽标展示，取不到不影响列表主流程。
  useEffect(() => {
    let cancelled = false
    listPluginPolicies()
      .then((next) => {
        if (!cancelled) setPolicies(next)
      })
      .catch(() => {
        if (!cancelled) setPolicies([])
      })
    return () => {
      cancelled = true
    }
  }, [revision])

  /** 插件 id 的稳定形态是 name@marketplace；市场 id 由服务端下发。 */
  const policyIdOf = (plugin: AdminPlugin) =>
    marketplace?.marketplaceId
      ? `${plugin.name}@${marketplace.marketplaceId}`
      : plugin.name

  const openCreate = () => {
    setDialog({ mode: "create" })
    setForm(EMPTY_FORM)
    setFile(null)
    setAnalysis(null)
    setIconFile(null)
    setIconPreview(null)
    setClearIcon(false)
    setTagsOpen(false)
  }

  const openEdit = (plugin: AdminPlugin) => {
    setDialog({ mode: "edit", plugin })
    setForm({
      displayName: plugin.displayName,
      description: plugin.description,
      author: plugin.author,
      tagIds: plugin.tags.map((tag) => tag.id),
    })
    setFile(null)
    setAnalysis(null)
    setIconFile(null)
    setIconPreview(null)
    setClearIcon(false)
    setTagsOpen(false)
  }

  const closeDialog = () => {
    if (busy) return
    setDialog(null)
    setFile(null)
    setAnalysis(null)
    setIconFile(null)
    setIconPreview(null)
    setClearIcon(false)
    setTagsOpen(false)
  }

  /** 选包后立即预检：把包结构问题挡在上传之前。 */  const handleFile = async (picked: File | null) => {
    setFile(picked)
    setAnalysis(null)
    if (!picked) return
    setAnalyzing(true)
    try {
      const result = await inspectPluginPackage(picked)
      setAnalysis(result)
      // 首次上传时用包内清单预填表单，减少管理员重复输入。
      if (dialog?.mode === "create") {
        setForm((current) => ({
          ...current,
          displayName: current.displayName || result.name,
          description: current.description || result.description,
          author: current.author || result.author,
        }))
      }
    } catch (reason) {
      const code =
        reason instanceof PluginPackageError ? reason.code : "invalidZip"
      const key = `pages.batch3.pluginMarket.errors.${code}`
      showToast({ status: "error", title: t(key, { defaultValue: messageOf(reason) }) })
      setFile(null)
      if (fileInputRef.current) fileInputRef.current.value = ""
    } finally {
      setAnalyzing(false)
    }
  }

  /** 选择图标文件：本地生成预览地址，提交时才真正上传。 */
  const handleIconFile = (picked: File | null) => {
    if (iconPreview) URL.revokeObjectURL(iconPreview)
    if (!picked) {
      setIconFile(null)
      setIconPreview(null)
      return
    }
    // 与后端同口径的类型/大小预检，避免上传后才报错。
    if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(picked.type)) {
      showToast({
        status: "error",
        title: t("pages.batch3.pluginMarket.iconTypeInvalid"),
      })
      if (iconInputRef.current) iconInputRef.current.value = ""
      return
    }
    if (picked.size > 1024 * 1024) {
      showToast({
        status: "error",
        title: t("pages.batch3.pluginMarket.iconTooLarge"),
      })
      if (iconInputRef.current) iconInputRef.current.value = ""
      return
    }
    setIconFile(picked)
    setIconPreview(URL.createObjectURL(picked))
    setClearIcon(false)
  }

  const removeIcon = () => {
    if (iconPreview) URL.revokeObjectURL(iconPreview)
    setIconFile(null)
    setIconPreview(null)
    if (iconInputRef.current) iconInputRef.current.value = ""
    // 新建时没有既有图标，删掉选择即可；编辑时标记为清除。
    setClearIcon(dialog?.mode === "edit")
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!dialog) return
    if (dialog.mode === "create" && !file) {
      showToast({
        status: "error",
        title: t("pages.batch3.pluginMarket.fileLabel"),
      })
      return
    }
    setBusy(true)
    try {
      const metadata = {
        displayName: form.displayName.trim(),
        description: form.description.trim(),
        author: form.author.trim(),
        tagIds: form.tagIds,
      }
      if (dialog.mode === "create" && file) {
        await uploadPlugin(file, metadata, iconFile)
        showToast({
          status: "success",
          title: t("pages.batch3.pluginMarket.uploadSuccess"),
        })
      } else if (dialog.mode === "edit") {
        // 换图标是独立端点：只改图时不推进包版本，也不要求重传 ZIP。
        let current = dialog.plugin
        if (clearIcon) {
          current = await clearPluginIcon(current)
        } else if (iconFile) {
          current = await uploadPluginIcon(current, iconFile)
        }
        const currentTagIds = current.tags.map((tag) => tag.id).sort()
        const nextTagIds = [...form.tagIds].sort()
        const hasMetadata =
          metadata.displayName !== current.displayName ||
          metadata.description !== current.description ||
          metadata.author !== current.author ||
          currentTagIds.length !== nextTagIds.length ||
          currentTagIds.some((id, index) => id !== nextTagIds[index])
        if (file || hasMetadata) {
          await updatePlugin(current, metadata, file ?? undefined)
        }
        showToast({
          status: "success",
          title: t("pages.batch3.pluginMarket.updateSuccess"),
        })
      }
      setDialog(null)
      setFile(null)
      setAnalysis(null)
      setIconFile(null)
      setIconPreview(null)
      setClearIcon(false)
      setTagsOpen(false)
      reload()
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const togglePublished = async (plugin: AdminPlugin) => {
    setPublishingId(plugin.id)
    try {
      await setPluginPublished(plugin, !plugin.published)
      showToast({
        status: "success",
        title: plugin.published
          ? t("pages.batch3.pluginMarket.unpublishSuccess")
          : t("pages.batch3.pluginMarket.publishSuccess"),
      })
      reload()
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setPublishingId(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setBusy(true)
    try {
      await deletePlugin(deleteTarget)
      showToast({
        status: "success",
        title: t("pages.batch3.pluginMarket.deleteSuccess"),
      })
      setDeleteTarget(null)
      reload()
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const editing = dialog?.mode === "edit"
  const editingPlugin = dialog?.mode === "edit" ? dialog.plugin : null

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <div className="flex flex-wrap items-center gap-3 px-[var(--card-spacing)]">
            <Tabs
              value={view}
              onValueChange={(value) =>
                setView(value as "plugins" | "analysis")
              }
            >
              <TabsList className="shrink-0">
                <TabsTrigger value="plugins">
                  {t("pages.batch3.pluginMarket.title")}
                </TabsTrigger>
                <TabsTrigger value="analysis">
                  {t("resources.pluginUsage.tab")}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            {view === "plugins" && (
              <>
                <form
                  className="flex items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    setPage(1)
                    setSearch(searchDraft.trim())
                  }}
                >
                  <Input
                    value={searchDraft}
                    placeholder={t(
                      "pages.batch3.pluginMarket.searchPlaceholder"
                    )}
                    onChange={(event) => setSearchDraft(event.target.value)}
                    className="h-8 w-56"
                  />
                  <Button type="submit" size="xs" variant="outline">
                    {t("pages.batch3.pluginMarket.search")}
                  </Button>
                </form>
                <Badge variant="secondary">
                  {t("pages.batch3.pluginMarket.total", { count: total })}
                </Badge>
              </>
            )}
            <div className="ms-auto flex flex-wrap items-center gap-2">
              {view === "plugins" && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={loading}
                    onClick={reload}
                  >
                    {t("pages.batch3.pluginMarket.refresh")}
                  </Button>
                  <Button type="button" onClick={openCreate}>
                    <HugeiconsIcon
                      icon={PlusSignIcon}
                      data-icon="inline-start"
                    />
                    {t("pages.batch3.pluginMarket.upload")}
                  </Button>
                </>
              )}
            </div>
          </div>
          {view === "plugins" && (
            <div className="shrink-0">
              <TagFilterBar
                disabled={loading}
                tags={availableTags}
                value={tag}
                onChange={(next) => {
                  setPage(1)
                  setTag(next)
                }}
              />
            </div>
          )}

          {view === "analysis" ? (
            <div className="min-h-0 flex-1 overflow-auto px-[var(--card-spacing)] pb-2">
              <PluginUsagePanel />
            </div>
          ) : (
            <>
          <ScrollArea
            horizontal
            className="min-h-0 min-w-0 flex-1 [&_[data-slot=table-container]]:h-full [&_[data-slot=table-container]]:overflow-visible"
          >
            <Table
              className={!items.length ? "h-full" : undefined}
              aria-label={t("pages.batch3.pluginMarket.title")}
              aria-busy={loading}
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead className="ps-[var(--card-spacing)]">
                    {t("pages.batch3.pluginMarket.columns.name")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.pluginMarket.columns.version")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.pluginMarket.columns.tags")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.pluginMarket.columns.size")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.pluginMarket.columns.downloads")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.pluginMarket.columns.status")}
                  </TableHead>
                  <TableHead className="pe-[var(--card-spacing)] text-end">
                    {t("pages.batch3.pluginMarket.columns.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={!items.length ? "h-full" : undefined}>
                {items.length ? (
                  items.map((plugin) => {
                    const publishing = publishingId === plugin.id
                    return (
                      <TableRow key={plugin.id}>
                        <TableCell className="ps-[var(--card-spacing)] align-top">
                          <div className="flex items-start gap-3">
                            <PluginIconPreview
                              src={plugin.icon}
                              name={plugin.displayName || plugin.name}
                              size="size-9"
                            />
                            <div className="min-w-0">
                              <p
                                className="max-w-64 truncate font-medium"
                                title={plugin.displayName || plugin.name}
                              >
                                {plugin.displayName || plugin.name}
                              </p>
                              <p className="font-mono text-xs text-muted-foreground">
                                {plugin.name}
                              </p>
                              {plugin.description && (
                                <p
                                  className="mt-1 max-w-72 truncate text-xs text-muted-foreground"
                                  title={plugin.description}
                                >
                                  {plugin.description}
                                </p>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="align-top font-mono text-xs">
                          {plugin.version}
                        </TableCell>
                        <TableCell className="align-top text-sm">
                          {plugin.tags.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {plugin.tags.map((tag) => (
                                <Badge key={tag.id} variant="secondary">
                                  {tag.name}
                                </Badge>
                              ))}
                            </div>
                          ) : (
                            "—"
                          )}
                        </TableCell>
                        <TableCell className="align-top text-xs tabular-nums">
                          {formatBytes(plugin.packageSize, numberFormatter)}
                        </TableCell>
                        <TableCell className="align-top text-xs tabular-nums">
                          {numberFormatter.format(plugin.downloadCount)}
                        </TableCell>
                        <TableCell className="align-top">
                          <div className="flex flex-wrap gap-1">
                            <Badge
                              variant={
                                plugin.published ? "successOutline" : "secondary"
                              }
                            >
                              {plugin.published
                                ? t("pages.batch3.pluginMarket.published")
                                : t("pages.batch3.pluginMarket.unpublished")}
                            </Badge>
                            {(() => {
                              // 有策略行才显示可用范围徽标；没有 = 对所有人可用，不占位。
                              const policy = policies.find(
                                (item) => item.pluginId === policyIdOf(plugin)
                              )
                              if (!policy) return null
                              const scopes = t(
                                `pages.governance.interfaceMode.scopes.${policy.scopeKind}`
                              )
                              const detail =
                                policy.scopeKind === "role"
                                  ? `：${policy.roles
                                      .map((role) =>
                                        t(
                                          `pages.governance.interfaceMode.roleOptions.${role}`,
                                          { defaultValue: role }
                                        )
                                      )
                                      .join(", ")}`
                                  : policy.scopeKind === "group"
                                    ? `：${policy.groupIds.length}`
                                    : policy.scopeKind === "user"
                                      ? `：${policy.uids.length}`
                                      : ""
                              return (
                                <Badge
                                  variant={
                                    policy.scopeKind === "off"
                                      ? "destructiveOutline"
                                      : "outline"
                                  }
                                >
                                  {scopes}
                                  {detail}
                                </Badge>
                              )
                            })()}
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {plugin.updatedAt
                              ? dateFormatter.format(new Date(plugin.updatedAt))
                              : "—"}
                          </p>
                        </TableCell>
                        <TableCell className="pe-[var(--card-spacing)] align-top">
                          <div className="flex flex-wrap justify-end gap-1">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              loading={publishing}
                              disabled={Boolean(publishingId)}
                              onClick={() => void togglePublished(plugin)}
                            >
                              {plugin.published
                                ? t("pages.batch3.pluginMarket.unpublish")
                                : t("pages.batch3.pluginMarket.publish")}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => openEdit(plugin)}
                            >
                              <HugeiconsIcon
                                icon={Edit02Icon}
                                data-icon="inline-start"
                              />
                              {t("pages.batch3.pluginMarket.edit")}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => setPolicyTarget(plugin)}
                            >
                              {t("pages.batch3.pluginPolicy.action")}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              className="text-destructive"
                              onClick={() => setDeleteTarget(plugin)}
                            >
                              <HugeiconsIcon
                                icon={Delete02Icon}
                                data-icon="inline-start"
                              />
                              {t("pages.batch3.pluginMarket.delete")}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })
                ) : (
                  <TableRow className="h-full">
                    <TableCell
                      colSpan={7}
                      className="h-full py-12 text-center text-muted-foreground"
                    >
                      {loading ? (
                        <TableLoading />
                      ) : error ? (
                        <TableLoadError error={error} onRetry={reload} />
                      ) : (
                        t("pages.batch3.pluginMarket.empty")
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </ScrollArea>

          {pageCount > 1 && (
            <div className="flex items-center justify-end gap-2 px-[var(--card-spacing)] pb-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={page <= 1 || loading}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
              >
                ‹
              </Button>
              <span className="text-xs tabular-nums text-muted-foreground">
                {page} / {pageCount}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={page >= pageCount || loading}
                onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
              >
                ›
              </Button>
            </div>
          )}
            </>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) closeDialog()
        }}
      >
        <DialogContent
          className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
          closeLabel={t("common.close")}
        >
          <DialogHeader>
            <DialogTitle>
              {editing
                ? t("pages.batch3.pluginMarket.editTitle")
                : t("pages.batch3.pluginMarket.uploadTitle")}
            </DialogTitle>
          </DialogHeader>
          {dialog && (
            <form className="flex flex-col gap-5" onSubmit={submit}>
              <FieldGroup className="gap-4">
                <Field>
                  <FieldLabel htmlFor="plugin-package">
                    {t("pages.batch3.pluginMarket.fileLabel")}
                  </FieldLabel>
                  <Input
                    id="plugin-package"
                    ref={fileInputRef}
                    type="file"
                    accept=".zip,application/zip"
                    disabled={busy || analyzing}
                    onChange={(event) => {
                      const picked = event.target.files?.[0] ?? null
                      void handleFile(picked)
                    }}
                  />
                  <FieldDescription>
                    {editing
                      ? t("pages.batch3.pluginMarket.fileReplaceHint")
                      : t("pages.batch3.pluginMarket.fileHint")}
                  </FieldDescription>
                  {analyzing && (
                    <p role="status" className="text-xs text-muted-foreground">
                      {t("pages.batch3.pluginMarket.uploading")}
                    </p>
                  )}
                  {analysis && (
                    <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs">
                      <p className="font-medium">
                        {t("pages.batch3.pluginMarket.manifestDetected", {
                          name: analysis.name,
                          version: analysis.version,
                        })}
                      </p>
                      <p className="mt-0.5 text-muted-foreground">
                        {t("pages.batch3.pluginMarket.manifestFiles", {
                          count: analysis.fileCount,
                          size: formatBytes(analysis.unpackedSize, numberFormatter),
                        })}
                      </p>
                    </div>
                  )}
                </Field>
                {editingPlugin && (
                  <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs">
                    <span className="font-mono">
                      {editingPlugin.name}@{editingPlugin.version}
                    </span>
                  </div>
                )}
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor="plugin-display-name">
                      {t("pages.batch3.pluginMarket.displayName")}
                    </FieldLabel>
                    <Input
                      id="plugin-display-name"
                      value={form.displayName}
                      onChange={(event) =>
                        setForm({ ...form, displayName: event.target.value })
                      }
                    />
                    <FieldDescription>
                      {t("pages.batch3.pluginMarket.displayNameHint")}
                    </FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="plugin-tags">
                      {t("pages.batch3.pluginMarket.tags")}
                    </FieldLabel>
                    <SkillTagSelect
                      id="plugin-tags"
                      open={tagsOpen}
                      options={availableTags}
                      placeholder={t("pages.skills.tagsPlaceholder")}
                      value={form.tagIds}
                      onOpenChange={setTagsOpen}
                      onValueChange={(tagIds) => setForm({ ...form, tagIds })}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="plugin-author">
                      {t("pages.batch3.pluginMarket.author")}
                    </FieldLabel>
                    <Input
                      id="plugin-author"
                      value={form.author}
                      onChange={(event) =>
                        setForm({ ...form, author: event.target.value })
                      }
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor="plugin-description">
                    {t("pages.batch3.pluginMarket.fieldDescription")}
                  </FieldLabel>
                  <Textarea
                    id="plugin-description"
                    className="min-h-20"
                    value={form.description}
                    onChange={(event) =>
                      setForm({ ...form, description: event.target.value })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="plugin-icon">
                    {t("pages.batch3.pluginMarket.icon")}
                  </FieldLabel>
                  <div className="flex items-center gap-3">
                    <PluginIconPreview
                      src={iconPreview ?? (clearIcon ? "" : (editingPlugin?.icon ?? ""))}
                      name={form.displayName || editingPlugin?.name || ""}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex">
                        <input
                          ref={iconInputRef}
                          id="plugin-icon"
                          className="sr-only"
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/svg+xml"
                          disabled={busy}
                          onChange={(event) => {
                            const picked = event.target.files?.[0] ?? null
                            handleIconFile(picked)
                          }}
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          render={<span />}
                        >
                          {iconPreview || (editingPlugin?.icon && !clearIcon)
                            ? t("pages.batch3.pluginMarket.iconReplace")
                            : t("pages.batch3.pluginMarket.iconUpload")}
                        </Button>
                      </label>
                      {(iconPreview || (editingPlugin?.icon && !clearIcon)) && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onClick={removeIcon}
                        >
                          {t("pages.batch3.pluginMarket.iconRemove")}
                        </Button>
                      )}
                    </div>
                  </div>
                  <FieldDescription>
                    {t("pages.batch3.pluginMarket.iconHint")}
                  </FieldDescription>
                </Field>
              </FieldGroup>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={closeDialog}
                >
                  {t("pages.governance.common.cancel")}
                </Button>
                <Button type="submit" loading={busy} disabled={analyzing}>
                  {busy
                    ? t("pages.batch3.pluginMarket.saving")
                    : t("pages.batch3.pluginMarket.save")}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* 插件可用性：按行打开，一次配一个插件。保存后刷新策略列表，行内徽标随之更新。 */}
      {policyTarget && (
        <PluginPolicyDialog
          open
          pluginId={policyIdOf(policyTarget)}
          pluginLabel={policyTarget.displayName || policyTarget.name}
          onOpenChange={(open) => {
            if (!open) setPolicyTarget(null)
          }}
          onSaved={() => setRevision((value) => value + 1)}
        />
      )}

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("pages.batch3.pluginMarket.deleteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("pages.batch3.pluginMarket.deleteDescription", {
                name: deleteTarget?.name ?? "",
                version: deleteTarget?.version ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              {t("pages.governance.common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              loading={busy}
              onClick={() => void confirmDelete()}
            >
              {t("pages.batch3.pluginMarket.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

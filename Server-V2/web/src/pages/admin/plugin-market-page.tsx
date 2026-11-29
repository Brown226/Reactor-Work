import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import {
  Delete02Icon,
  Edit02Icon,
  Link01Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoadError } from "@/components/table-load-error"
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
  deletePlugin,
  getPluginMarketplaceURL,
  listPlugins,
  setPluginPublished,
  updatePlugin,
  uploadPlugin,
  type AdminPlugin,
  type PluginMarketplaceURL,
} from "@/lib/plugin-market-api"
import {
  inspectPluginPackage,
  PluginPackageError,
  type PluginPackageAnalysis,
} from "@/lib/plugin-package"

const PAGE_SIZE = 20

type PluginForm = {
  displayName: string
  category: string
  description: string
  author: string
  icon: string
}

type DialogState = { mode: "create" } | { mode: "edit"; plugin: AdminPlugin }

const EMPTY_FORM: PluginForm = {
  displayName: "",
  category: "",
  description: "",
  author: "",
  icon: "",
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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
  const [response, setResponse] = useState<{
    key: string
    items?: AdminPlugin[]
    total?: number
    error?: string
  }>()
  const [searchDraft, setSearchDraft] = useState("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(1)
  const [marketplace, setMarketplace] = useState<PluginMarketplaceURL | null>(null)
  const [copied, setCopied] = useState(false)

  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [form, setForm] = useState<PluginForm>(EMPTY_FORM)
  const [file, setFile] = useState<File | null>(null)
  const [analysis, setAnalysis] = useState<PluginPackageAnalysis | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [publishingId, setPublishingId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<AdminPlugin | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const requestKey = `${revision}:${page}:${search}`
  const loading = response?.key !== requestKey
  const error = response?.key === requestKey ? (response.error ?? "") : ""
  const items = response?.key === requestKey ? (response.items ?? []) : []
  const total = response?.key === requestKey ? (response.total ?? 0) : 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  useEffect(() => {
    let cancelled = false
    listPlugins({ page, pageSize: PAGE_SIZE, q: search || undefined })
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
  }, [requestKey, page, search, showToast])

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

  const openCreate = () => {
    setDialog({ mode: "create" })
    setForm(EMPTY_FORM)
    setFile(null)
    setAnalysis(null)
  }

  const openEdit = (plugin: AdminPlugin) => {
    setDialog({ mode: "edit", plugin })
    setForm({
      displayName: plugin.displayName,
      category: plugin.category,
      description: plugin.description,
      author: plugin.author,
      icon: plugin.icon,
    })
    setFile(null)
    setAnalysis(null)
  }

  const closeDialog = () => {
    if (busy) return
    setDialog(null)
    setFile(null)
    setAnalysis(null)
  }

  /** 选包后立即预检：把包结构问题挡在上传之前。 */
  const handleFile = async (picked: File | null) => {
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
    if (form.icon.trim() && !form.icon.trim().startsWith("https://")) {
      showToast({
        status: "error",
        title: t("pages.batch3.pluginMarket.iconHint"),
      })
      return
    }
    setBusy(true)
    try {
      const metadata = {
        displayName: form.displayName.trim(),
        category: form.category.trim(),
        description: form.description.trim(),
        author: form.author.trim(),
        icon: form.icon.trim(),
      }
      if (dialog.mode === "create" && file) {
        await uploadPlugin(file, metadata)
        showToast({
          status: "success",
          title: t("pages.batch3.pluginMarket.uploadSuccess"),
        })
      } else if (dialog.mode === "edit") {
        await updatePlugin(dialog.plugin, metadata, file ?? undefined)
        showToast({
          status: "success",
          title: t("pages.batch3.pluginMarket.updateSuccess"),
        })
      }
      setDialog(null)
      setFile(null)
      setAnalysis(null)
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

  const copyMarketplaceURL = async () => {
    if (!marketplace?.url) return
    try {
      await navigator.clipboard.writeText(marketplace.url)
      setCopied(true)
      showToast({
        status: "success",
        title: t("pages.batch3.pluginMarket.copied"),
      })
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // 剪贴板被拒时把地址留在页面上，管理员仍可手动选中复制。
      showToast({
        status: "error",
        title: t("pages.batch3.pluginMarket.marketplaceURLHint"),
      })
    }
  }

  const editing = dialog?.mode === "edit"
  const editingPlugin = dialog?.mode === "edit" ? dialog.plugin : null

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <div className="mb-4 rounded-lg border bg-muted/40 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <HugeiconsIcon icon={Link01Icon} className="size-4 text-muted-foreground" />
          <p className="text-sm font-medium">
            {t("pages.batch3.pluginMarket.marketplaceURLTitle")}
          </p>
          <code className="min-w-0 flex-1 truncate rounded bg-background px-2 py-1 font-mono text-xs">
            {marketplace?.url || t("pages.batch3.pluginMarket.noURL")}
          </code>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!marketplace?.url}
            onClick={() => void copyMarketplaceURL()}
          >
            {copied
              ? t("pages.batch3.pluginMarket.copied")
              : t("pages.batch3.pluginMarket.copy")}
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("pages.batch3.pluginMarket.marketplaceURLHint")}
        </p>
        {marketplace?.warning && (
          <p className="mt-1 text-xs text-destructive">{marketplace.warning}</p>
        )}
      </div>

      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <div className="flex flex-wrap items-center gap-2 px-[var(--card-spacing)]">
            <Badge variant="secondary">
              {t("pages.batch3.pluginMarket.total", { count: total })}
            </Badge>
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
                placeholder={t("pages.batch3.pluginMarket.searchPlaceholder")}
                onChange={(event) => setSearchDraft(event.target.value)}
                className="h-8 w-56"
              />
              <Button type="submit" size="xs" variant="outline">
                {t("pages.batch3.pluginMarket.search")}
              </Button>
            </form>
            <div className="ms-auto flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={reload}
              >
                {t("pages.batch3.pluginMarket.refresh")}
              </Button>
              <Button type="button" onClick={openCreate}>
                <HugeiconsIcon icon={PlusSignIcon} data-icon="inline-start" />
                {t("pages.batch3.pluginMarket.upload")}
              </Button>
            </div>
          </div>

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
                    {t("pages.batch3.pluginMarket.columns.category")}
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
                        </TableCell>
                        <TableCell className="align-top font-mono text-xs">
                          {plugin.version}
                        </TableCell>
                        <TableCell className="align-top text-sm">
                          {plugin.category || "—"}
                        </TableCell>
                        <TableCell className="align-top text-xs tabular-nums">
                          {formatBytes(plugin.packageSize, numberFormatter)}
                        </TableCell>
                        <TableCell className="align-top text-xs tabular-nums">
                          {numberFormatter.format(plugin.downloadCount)}
                        </TableCell>
                        <TableCell className="align-top">
                          <Badge
                            variant={
                              plugin.published ? "successOutline" : "secondary"
                            }
                          >
                            {plugin.published
                              ? t("pages.batch3.pluginMarket.published")
                              : t("pages.batch3.pluginMarket.unpublished")}
                          </Badge>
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
                <div className="grid gap-4 sm:grid-cols-2">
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
                    <FieldLabel htmlFor="plugin-category">
                      {t("pages.batch3.pluginMarket.category")}
                    </FieldLabel>
                    <Input
                      id="plugin-category"
                      value={form.category}
                      onChange={(event) =>
                        setForm({ ...form, category: event.target.value })
                      }
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor="plugin-description">
                    {t("pages.batch3.pluginMarket.description")}
                  </FieldLabel>
                  <Textarea
                    id="plugin-description"
                    className="min-h-24"
                    value={form.description}
                    onChange={(event) =>
                      setForm({ ...form, description: event.target.value })
                    }
                  />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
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
                  <Field>
                    <FieldLabel htmlFor="plugin-icon">
                      {t("pages.batch3.pluginMarket.icon")}
                    </FieldLabel>
                    <Input
                      id="plugin-icon"
                      value={form.icon}
                      placeholder="https://"
                      onChange={(event) =>
                        setForm({ ...form, icon: event.target.value })
                      }
                    />
                    <FieldDescription>
                      {t("pages.batch3.pluginMarket.iconHint")}
                    </FieldDescription>
                  </Field>
                </div>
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

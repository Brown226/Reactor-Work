import { useEffect, useMemo, useState, type FormEvent } from "react"
import { Delete02Icon, Upload04Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoadError } from "@/components/table-load-error"
import { TableLoading } from "@/components/table-loading"
import { TablePagination } from "@/components/table-pagination"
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
import { FileInput } from "@/components/ui/file-input"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { ScrollArea } from "@/components/ui/scroll-area"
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
import { TABLE_DATE_TIME_OPTIONS } from "@/lib/date-time"
import {
  createResourcePack,
  deleteResourcePack,
  listResourcePacks,
  updateResourcePack,
  uploadResourcePackFile,
  type ResourcePack,
  type ResourcePackPage,
} from "@/lib/resource-packs-api"

const DEFAULT_PAGE_SIZE = 20
const PLATFORMS = ["windows-x64", "darwin-x64", "darwin-arm64", "linux-x64"]
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatBytes(
  value: number | null,
  formatter: Intl.NumberFormat
): string {
  if (!value) return "—"
  const units = ["B", "KB", "MB", "GB", "TB"]
  let amount = value
  let unit = 0
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024
    unit += 1
  }
  return `${formatter.format(amount)} ${units[unit]}`
}

export function ResourcePacksPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, TABLE_DATE_TIME_OPTIONS),
    [locale]
  )
  const numberFormatter = useMemo(
    () => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
    [locale]
  )

  const [revision, setRevision] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [response, setResponse] = useState<{
    key: string
    data?: ResourcePackPage
    error?: string
  }>()

  const [uploadOpen, setUploadOpen] = useState(false)
  const [version, setVersion] = useState("")
  const [platform, setPlatform] = useState(PLATFORMS[0])
  const [file, setFile] = useState<File | null>(null)
  const [percent, setPercent] = useState(0)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState("")
  const [pendingId, setPendingId] = useState<number | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ResourcePack | null>(null)

  const requestKey = `${revision}:${page}:${pageSize}`
  const loading = response?.key !== requestKey
  const error = response?.key === requestKey ? (response.error ?? "") : ""
  const packs = response?.key === requestKey ? (response.data?.items ?? []) : []
  const total = response?.key === requestKey ? (response.data?.total ?? 0) : 0
  const reload = () => setRevision((value) => value + 1)

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    listResourcePacks(page, pageSize, controller.signal)
      .then((data) => {
        if (!cancelled) setResponse({ key: requestKey, data })
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setResponse({ key: requestKey, error: messageOf(reason) })
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [requestKey, page, pageSize])

  const openUpload = () => {
    setVersion("")
    setPlatform(PLATFORMS[0])
    setFile(null)
    setPercent(0)
    setFormError("")
    setUploadOpen(true)
  }

  const closeUpload = () => {
    if (busy) return
    setUploadOpen(false)
    setFile(null)
    setFormError("")
  }

  const pickFile = (picked: File | null) => {
    if (busy) return
    setFormError("")
    setFile(null)
    if (!picked) return
    if (!/\.zip$/i.test(picked.name)) {
      setFormError(t("pages.resourcePacks.invalidFile"))
      return
    }
    if (!picked.size) {
      setFormError(t("pages.resourcePacks.emptyFile"))
      return
    }
    setFile(picked)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const trimmed = version.trim()
    if (!VERSION_PATTERN.test(trimmed)) {
      setFormError(t("pages.resourcePacks.invalidVersion"))
      return
    }
    if (!file) {
      setFormError(t("pages.resourcePacks.fileRequired"))
      return
    }
    setBusy(true)
    setFormError("")
    setPercent(0)
    try {
      // 后端分两步：先登记元数据，再上传 ZIP 原始字节。
      const created = await createResourcePack(trimmed, platform)
      await uploadResourcePackFile(created.id, file, setPercent)
      showToast({
        status: "success",
        title: t("pages.resourcePacks.uploadSuccess"),
      })
      setUploadOpen(false)
      setFile(null)
      setPage(1)
      reload()
    } catch (reason) {
      setFormError(messageOf(reason))
    } finally {
      setBusy(false)
    }
  }

  const togglePublished = async (pack: ResourcePack) => {
    setPendingId(pack.id)
    try {
      await updateResourcePack(pack.id, !pack.published)
      showToast({
        status: "success",
        title: pack.published
          ? t("pages.resourcePacks.unpublishSuccess")
          : t("pages.resourcePacks.publishSuccess"),
      })
      reload()
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setPendingId(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setBusy(true)
    try {
      await deleteResourcePack(deleteTarget.id)
      showToast({
        status: "success",
        title: t("pages.resourcePacks.deleteSuccess"),
      })
      setDeleteTarget(null)
      reload()
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <div className="flex flex-wrap items-center gap-2 px-[var(--card-spacing)]">
            <Badge variant="secondary">
              {t("pages.resourcePacks.total", { count: total })}
            </Badge>
            <div className="ms-auto flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={reload}
              >
                {t("pages.resourcePacks.refresh")}
              </Button>
              <Button type="button" onClick={openUpload}>
                <HugeiconsIcon icon={Upload04Icon} data-icon="inline-start" />
                {t("pages.resourcePacks.upload")}
              </Button>
            </div>
          </div>
          <p className="px-[var(--card-spacing)] text-xs text-muted-foreground">
            {t("pages.resourcePacks.hint")}
          </p>

          <ScrollArea
            horizontal
            className="min-h-0 min-w-0 flex-1 [&_[data-slot=table-container]]:h-full [&_[data-slot=table-container]]:overflow-visible"
          >
            <Table
              className={!packs.length ? "h-full" : undefined}
              aria-label={t("pages.resourcePacks.title")}
              aria-busy={loading}
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead>
                    {t("pages.resourcePacks.columns.component")}
                  </TableHead>
                  <TableHead className="ps-[var(--card-spacing)]">
                    {t("pages.resourcePacks.columns.version")}
                  </TableHead>
                  <TableHead>
                    {t("pages.resourcePacks.columns.platform")}
                  </TableHead>
                  <TableHead>{t("pages.resourcePacks.columns.size")}</TableHead>
                  <TableHead>
                    {t("pages.resourcePacks.columns.status")}
                  </TableHead>
                  <TableHead>
                    {t("pages.resourcePacks.columns.uploadedAt")}
                  </TableHead>
                  <TableHead className="pe-[var(--card-spacing)] text-end">
                    {t("pages.resourcePacks.columns.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={!packs.length ? "h-full" : undefined}>
                {packs.length ? (
                  packs.map((pack) => (
                    <TableRow key={pack.id}>
                      <TableCell className="ps-[var(--card-spacing)] align-top">
                        {pack.component ? (
                          <>
                            <p className="font-mono text-xs font-medium">
                              {pack.component}
                            </p>
                            {pack.displayName && (
                              <p className="max-w-40 truncate text-xs text-muted-foreground">
                                {pack.displayName}
                              </p>
                            )}
                          </>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {t("pages.resourcePacks.legacyComponent")}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="align-top font-mono font-medium">
                        {pack.version || "—"}
                      </TableCell>
                      <TableCell className="whitespace-nowrap align-top font-mono text-xs text-muted-foreground">
                        {pack.platform || "—"}
                      </TableCell>
                      <TableCell className="align-top">
                        <p className="whitespace-nowrap tabular-nums">
                          {formatBytes(pack.sizeBytes, numberFormatter)}
                        </p>
                        {pack.fileName && (
                          <p
                            className="max-w-48 truncate text-xs text-muted-foreground"
                            title={pack.fileName}
                          >
                            {pack.fileName}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="align-top">
                        <Badge
                          variant={
                            pack.published ? "successOutline" : "secondary"
                          }
                        >
                          {pack.published
                            ? t("pages.resourcePacks.published")
                            : t("pages.resourcePacks.unpublished")}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap align-top text-xs text-muted-foreground">
                        {pack.createdAt
                          ? dateFormatter.format(new Date(pack.createdAt))
                          : "—"}
                      </TableCell>
                      <TableCell className="pe-[var(--card-spacing)] align-top">
                        <div className="flex flex-wrap justify-end gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            loading={pendingId === pack.id}
                            disabled={Boolean(pendingId)}
                            title={
                              !pack.published && !pack.hasArtifact
                                ? t("pages.resourcePacks.noArtifactPublishHint")
                                : undefined
                            }
                            onClick={() => void togglePublished(pack)}
                          >
                            {pack.published
                              ? t("pages.resourcePacks.unpublish")
                              : t("pages.resourcePacks.publish")}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            className="text-destructive"
                            onClick={() => setDeleteTarget(pack)}
                          >
                            <HugeiconsIcon
                              icon={Delete02Icon}
                              data-icon="inline-start"
                            />
                            {t("pages.resourcePacks.delete")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow className="h-full">
                    <TableCell
                      colSpan={6}
                      className="h-full py-12 text-center text-muted-foreground"
                    >
                      {loading ? (
                        <TableLoading />
                      ) : error ? (
                        <TableLoadError error={error} onRetry={reload} />
                      ) : (
                        t("pages.resourcePacks.empty")
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </ScrollArea>

          <TablePagination
            page={page}
            pageSize={pageSize}
            itemCount={packs.length}
            total={total}
            loading={loading}
            error={Boolean(error)}
            onPageSizeChange={(size) => {
              setPageSize(size)
              setPage(1)
            }}
            onPrevious={() => setPage((value) => Math.max(1, value - 1))}
            onNext={() => setPage((value) => value + 1)}
          />
        </CardContent>
      </Card>

      <Dialog
        open={uploadOpen}
        onOpenChange={(open) => {
          if (!open) closeUpload()
        }}
      >
        <DialogContent
          className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
          closeLabel={t("common.close")}
        >
          <DialogHeader>
            <DialogTitle>{t("pages.resourcePacks.uploadTitle")}</DialogTitle>
          </DialogHeader>
          <form className="flex flex-col gap-5" onSubmit={submit}>
            <FieldGroup className="gap-4">
              <Field>
                <FieldLabel htmlFor="resource-pack-version">
                  {t("pages.resourcePacks.version")}
                </FieldLabel>
                <Input
                  id="resource-pack-version"
                  value={version}
                  placeholder="1.0.0"
                  disabled={busy}
                  onChange={(event) => setVersion(event.target.value)}
                  required
                />
                <FieldDescription>
                  {t("pages.resourcePacks.versionHint")}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="resource-pack-platform">
                  {t("pages.resourcePacks.platform")}
                </FieldLabel>
                <Select
                  items={PLATFORMS.map((value) => ({ value, label: value }))}
                  value={platform}
                  disabled={busy}
                  onValueChange={(value) => setPlatform(value ?? PLATFORMS[0])}
                >
                  <SelectTrigger id="resource-pack-platform">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PLATFORMS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {value}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel>{t("pages.resourcePacks.file")}</FieldLabel>
                <FileInput
                  accept=".zip,application/zip"
                  chooseLabel={t("pages.resourcePacks.chooseFile")}
                  file={file}
                  onChange={pickFile}
                />
                <FieldDescription>
                  {t("pages.resourcePacks.fileHint")}
                  {file ? ` · ${formatBytes(file.size, numberFormatter)}` : ""}
                </FieldDescription>
              </Field>
            </FieldGroup>

            {busy && (
              <div className="flex flex-col gap-2">
                <p role="status" className="text-xs text-muted-foreground">
                  {t("pages.resourcePacks.uploading", { percent })}
                </p>
                <Progress value={percent} />
              </div>
            )}
            {formError && (
              <p role="alert" className="text-sm text-destructive">
                {formError}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={closeUpload}
              >
                {t("pages.governance.common.cancel")}
              </Button>
              <Button type="submit" loading={busy}>
                {busy
                  ? t("pages.resourcePacks.uploading", { percent })
                  : t("pages.resourcePacks.submit")}
              </Button>
            </DialogFooter>
          </form>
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
              {t("pages.resourcePacks.deleteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("pages.resourcePacks.deleteDescription", {
                version: deleteTarget?.version ?? "",
                platform: deleteTarget?.platform ?? "",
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
              {t("pages.resourcePacks.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

import { useEffect, useMemo, useState, type FormEvent } from "react"
import {
  Delete02Icon,
  Edit02Icon,
  PlusSignIcon,
  Upload04Icon,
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
  createRelease,
  deleteRelease,
  listReleases,
  updateRelease,
  uploadReleaseFile,
  type AppRelease,
} from "@/lib/reactor-batch2-api"

type ReleaseForm = {
  platform: string
  channel: string
  version: string
  releaseName: string
  releaseNotesZh: string
  releaseNotesEn: string
  rolloutPercent: string
}

type ReleaseDialog = { mode: "create" } | { mode: "edit"; release: AppRelease }

const EMPTY_FORM: ReleaseForm = {
  platform: "windows-x64",
  channel: "stable",
  version: "",
  releaseName: "",
  releaseNotesZh: "",
  releaseNotesEn: "",
  rolloutPercent: "100",
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function toForm(release: AppRelease): ReleaseForm {
  return {
    platform: release.platform,
    channel: release.channel,
    version: release.version,
    releaseName: release.releaseName,
    releaseNotesZh: release.releaseNotesZh,
    releaseNotesEn: release.releaseNotesEn,
    rolloutPercent: String(release.rolloutPercent),
  }
}

function formatBytes(
  value: number | null,
  formatter: Intl.NumberFormat
): string {
  if (value === null) return "—"
  const units = ["B", "KB", "MB", "GB", "TB"]
  let amount = Math.max(0, value)
  let unit = 0
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024
    unit += 1
  }
  return `${formatter.format(amount)} ${units[unit]}`
}

export function SoftwareUpdatesPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }),
    [locale]
  )
  const numberFormatter = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        maximumFractionDigits: 1,
      }),
    [locale]
  )
  const [revision, setRevision] = useState(0)
  const [response, setResponse] = useState<{
    key: string
    data?: Awaited<ReturnType<typeof listReleases>>
    error?: string
  }>()
  const [dialog, setDialog] = useState<ReleaseDialog | null>(null)
  const [form, setForm] = useState<ReleaseForm | null>(null)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState<{
    id: string
    name: string
  } | null>(null)
  const [publishingId, setPublishingId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<AppRelease | null>(null)
  const requestKey = String(revision)
  const loading = response?.key !== requestKey
  const error = response?.key === requestKey ? (response.error ?? "") : ""
  const releases =
    response?.key === requestKey ? (response.data?.items ?? []) : []
  const total = response?.key === requestKey ? (response.data?.total ?? 0) : 0

  useEffect(() => {
    let cancelled = false
    listReleases()
      .then((data) => {
        if (!cancelled) setResponse({ key: requestKey, data })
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

  const openCreate = () => {
    setDialog({ mode: "create" })
    setForm({ ...EMPTY_FORM })
  }

  const openEdit = (release: AppRelease) => {
    setDialog({ mode: "edit", release })
    setForm(toForm(release))
  }

  const closeDialog = () => {
    if (busy) return
    setDialog(null)
    setForm(null)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!dialog || !form) return
    const rolloutPercent = Number(form.rolloutPercent)
    if (!form.platform.trim() || !form.channel.trim() || !form.version.trim()) {
      showToast({
        status: "error",
        title: t("pages.batch2.softwareUpdates.required"),
      })
      return
    }
    if (
      !Number.isInteger(rolloutPercent) ||
      rolloutPercent < 0 ||
      rolloutPercent > 100
    ) {
      showToast({
        status: "error",
        title: t("pages.batch2.softwareUpdates.invalidRollout"),
      })
      return
    }

    setBusy(true)
    try {
      if (dialog.mode === "edit") {
        await updateRelease(dialog.release.id, {
          releaseName: form.releaseName.trim(),
          releaseNotesZh: form.releaseNotesZh,
          releaseNotesEn: form.releaseNotesEn,
          rolloutPercent,
        })
        showToast({
          status: "success",
          title: t("pages.batch2.softwareUpdates.updateSuccess"),
        })
      } else {
        await createRelease({
          platform: form.platform.trim(),
          channel: form.channel.trim(),
          version: form.version.trim(),
          releaseName: form.releaseName.trim(),
          releaseNotesZh: form.releaseNotesZh,
          releaseNotesEn: form.releaseNotesEn,
          rolloutPercent,
          published: false,
        })
        showToast({
          status: "success",
          title: t("pages.batch2.softwareUpdates.createSuccess"),
        })
      }
      setDialog(null)
      setForm(null)
      setRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const togglePublished = async (release: AppRelease) => {
    if (!release.published && !release.hasArtifact) {
      showToast({
        status: "error",
        title: t("pages.batch2.softwareUpdates.noArtifactPublishHint"),
      })
      return
    }
    setPublishingId(release.id)
    try {
      await updateRelease(release.id, { published: !release.published })
      showToast({
        status: "success",
        title: release.published
          ? t("pages.batch2.softwareUpdates.unpublishSuccess")
          : t("pages.batch2.softwareUpdates.publishSuccess"),
      })
      setRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setPublishingId(null)
    }
  }

  const uploadArtifact = async (release: AppRelease, file: File) => {
    setUploading({ id: release.id, name: file.name })
    try {
      await uploadReleaseFile(release.id, file)
      showToast({
        status: "success",
        title: t("pages.batch2.softwareUpdates.uploadSuccess"),
      })
      setRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setUploading(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setBusy(true)
    try {
      await deleteRelease(deleteTarget.id)
      showToast({
        status: "success",
        title: t("pages.batch2.softwareUpdates.deleteSuccess"),
      })
      setDeleteTarget(null)
      setRevision((value) => value + 1)
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const editing = dialog?.mode === "edit"

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <div className="flex flex-wrap items-center gap-2 px-[var(--card-spacing)]">
            <Badge variant="secondary">
              {t("pages.batch2.softwareUpdates.total", { count: total })}
            </Badge>
            {uploading && (
              <p role="status" className="text-sm text-muted-foreground">
                {t("pages.batch2.softwareUpdates.uploading", {
                  name: uploading.name,
                })}
              </p>
            )}
            <div className="ms-auto flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={() => setRevision((value) => value + 1)}
              >
                {t("pages.batch2.softwareUpdates.refresh")}
              </Button>
              <Button type="button" onClick={openCreate}>
                <HugeiconsIcon icon={PlusSignIcon} data-icon="inline-start" />
                {t("pages.batch2.softwareUpdates.createDraft")}
              </Button>
            </div>
          </div>

          <ScrollArea
            horizontal
            className="min-h-0 min-w-0 flex-1 [&_[data-slot=table-container]]:h-full [&_[data-slot=table-container]]:overflow-visible"
          >
            <Table
              className={!releases.length ? "h-full" : undefined}
              aria-label={t("pages.batch2.softwareUpdates.title")}
              aria-busy={loading}
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead className="ps-[var(--card-spacing)]">
                    {t("pages.batch2.softwareUpdates.columns.version")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.softwareUpdates.columns.release")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.softwareUpdates.columns.notes")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.softwareUpdates.columns.rollout")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.softwareUpdates.columns.artifact")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch2.softwareUpdates.columns.status")}
                  </TableHead>
                  <TableHead className="pe-[var(--card-spacing)] text-end">
                    {t("pages.batch2.softwareUpdates.columns.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={!releases.length ? "h-full" : undefined}>
                {releases.length ? (
                  releases.map((release) => {
                    const publishing = publishingId === release.id
                    const uploadingThis = uploading?.id === release.id
                    return (
                      <TableRow key={release.id}>
                        <TableCell className="ps-[var(--card-spacing)] align-top">
                          <p className="font-mono font-medium">
                            {release.version || "—"}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {[release.platform, release.channel]
                              .filter(Boolean)
                              .join(" / ") || "—"}
                          </p>
                        </TableCell>
                        <TableCell className="align-top">
                          <p
                            className="max-w-56 truncate font-medium"
                            title={release.releaseName}
                          >
                            {release.releaseName || release.version || "—"}
                          </p>
                          <p className="whitespace-nowrap text-xs text-muted-foreground">
                            {release.releaseDate
                              ? dateFormatter.format(
                                  new Date(release.releaseDate)
                                )
                              : release.updatedAt
                                ? dateFormatter.format(
                                    new Date(release.updatedAt)
                                  )
                                : "—"}
                          </p>
                        </TableCell>
                        <TableCell className="align-top">
                          <div className="max-w-72 space-y-1 text-xs">
                            <p
                              className="truncate text-muted-foreground"
                              title={release.releaseNotesZh}
                            >
                              <span className="me-1 font-medium text-foreground">
                                {t("pages.batch2.softwareUpdates.notesZhShort")}
                              </span>
                              {release.releaseNotesZh ||
                                t("pages.batch2.softwareUpdates.noNotes")}
                            </p>
                            <p
                              className="truncate text-muted-foreground"
                              title={release.releaseNotesEn}
                            >
                              <span className="me-1 font-medium text-foreground">
                                {t("pages.batch2.softwareUpdates.notesEnShort")}
                              </span>
                              {release.releaseNotesEn ||
                                t("pages.batch2.softwareUpdates.noNotes")}
                            </p>
                          </div>
                        </TableCell>
                        <TableCell className="align-top">
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
                              <div
                                className="h-full rounded-full bg-primary"
                                style={{
                                  width: `${release.rolloutPercent}%`,
                                }}
                              />
                            </div>
                            <span className="text-xs tabular-nums">
                              {release.rolloutPercent}%
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="max-w-64 align-top">
                          <div className="flex items-center gap-2">
                            <Badge
                              variant={
                                release.hasArtifact
                                  ? "successOutline"
                                  : "outline"
                              }
                            >
                              {release.hasArtifact
                                ? t(
                                    "pages.batch2.softwareUpdates.artifactPresent"
                                  )
                                : t(
                                    "pages.batch2.softwareUpdates.artifactMissing"
                                  )}
                            </Badge>
                            {release.fileName && (
                              <span
                                className="truncate text-xs text-muted-foreground"
                                title={release.fileName}
                              >
                                {release.fileName}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {release.fileName
                              ? formatBytes(release.sizeBytes, numberFormatter)
                              : t("pages.batch2.softwareUpdates.noArtifact")}
                          </p>
                        </TableCell>
                        <TableCell className="align-top">
                          <Badge
                            variant={
                              release.published ? "successOutline" : "secondary"
                            }
                          >
                            {release.published
                              ? t("pages.batch2.softwareUpdates.published")
                              : t("pages.batch2.softwareUpdates.draft")}
                          </Badge>
                        </TableCell>
                        <TableCell className="pe-[var(--card-spacing)] align-top">
                          <div className="flex flex-wrap justify-end gap-1">
                            <label className="inline-flex">
                              <input
                                className="sr-only"
                                type="file"
                                aria-label={t(
                                  "pages.batch2.softwareUpdates.upload"
                                )}
                                disabled={Boolean(uploading)}
                                onChange={(event) => {
                                  const file = event.target.files?.[0]
                                  event.target.value = ""
                                  if (file) {
                                    void uploadArtifact(release, file)
                                  }
                                }}
                              />
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                loading={uploadingThis}
                                render={<span />}
                              >
                                <HugeiconsIcon
                                  icon={Upload04Icon}
                                  data-icon="inline-start"
                                />
                                {uploadingThis
                                  ? t(
                                      "pages.batch2.softwareUpdates.uploadingShort"
                                    )
                                  : release.hasArtifact
                                    ? t(
                                        "pages.batch2.softwareUpdates.replaceArtifact"
                                      )
                                    : t("pages.batch2.softwareUpdates.upload")}
                              </Button>
                            </label>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              loading={publishing}
                              disabled={
                                Boolean(publishingId) ||
                                (!release.published && !release.hasArtifact)
                              }
                              title={
                                !release.published && !release.hasArtifact
                                  ? t(
                                      "pages.batch2.softwareUpdates.noArtifactPublishHint"
                                    )
                                  : undefined
                              }
                              onClick={() => void togglePublished(release)}
                            >
                              {release.published
                                ? t("pages.batch2.softwareUpdates.unpublish")
                                : t("pages.batch2.softwareUpdates.publish")}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => openEdit(release)}
                            >
                              <HugeiconsIcon
                                icon={Edit02Icon}
                                data-icon="inline-start"
                              />
                              {t("pages.batch2.softwareUpdates.edit")}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              className="text-destructive"
                              onClick={() => setDeleteTarget(release)}
                            >
                              <HugeiconsIcon
                                icon={Delete02Icon}
                                data-icon="inline-start"
                              />
                              {t("pages.batch2.softwareUpdates.delete")}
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
                        <TableLoadError
                          error={error}
                          onRetry={() => setRevision((value) => value + 1)}
                        />
                      ) : (
                        t("pages.batch2.softwareUpdates.empty")
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </ScrollArea>
        </CardContent>
      </Card>

      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) closeDialog()
        }}
      >
        <DialogContent
          className="max-h-[90vh] overflow-y-auto sm:max-w-3xl"
          closeLabel={t("common.close")}
        >
          <DialogHeader>
            <DialogTitle>
              {editing
                ? t("pages.batch2.softwareUpdates.editTitle")
                : t("pages.batch2.softwareUpdates.createTitle")}
            </DialogTitle>
          </DialogHeader>
          {form && (
            <form className="flex flex-col gap-5" onSubmit={submit}>
              <FieldGroup className="gap-4">
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor="release-platform">
                      {t("pages.batch2.softwareUpdates.platform")}
                    </FieldLabel>
                    <Input
                      id="release-platform"
                      value={form.platform}
                      placeholder={t(
                        "pages.batch2.softwareUpdates.platformPlaceholder"
                      )}
                      disabled={editing}
                      onChange={(event) =>
                        setForm({ ...form, platform: event.target.value })
                      }
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="release-channel">
                      {t("pages.batch2.softwareUpdates.channel")}
                    </FieldLabel>
                    <Input
                      id="release-channel"
                      value={form.channel}
                      placeholder={t(
                        "pages.batch2.softwareUpdates.channelPlaceholder"
                      )}
                      disabled={editing}
                      onChange={(event) =>
                        setForm({ ...form, channel: event.target.value })
                      }
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="release-version">
                      {t("pages.batch2.softwareUpdates.version")}
                    </FieldLabel>
                    <Input
                      id="release-version"
                      value={form.version}
                      placeholder={t(
                        "pages.batch2.softwareUpdates.versionPlaceholder"
                      )}
                      disabled={editing}
                      onChange={(event) =>
                        setForm({ ...form, version: event.target.value })
                      }
                      required
                    />
                  </Field>
                </div>
                <Field>
                  <FieldLabel htmlFor="release-name">
                    {t("pages.batch2.softwareUpdates.releaseName")}
                  </FieldLabel>
                  <Input
                    id="release-name"
                    value={form.releaseName}
                    placeholder={t(
                      "pages.batch2.softwareUpdates.releaseNamePlaceholder"
                    )}
                    onChange={(event) =>
                      setForm({ ...form, releaseName: event.target.value })
                    }
                  />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="release-notes-zh">
                      {t("pages.batch2.softwareUpdates.releaseNotesZh")}
                    </FieldLabel>
                    <Textarea
                      id="release-notes-zh"
                      className="min-h-28"
                      value={form.releaseNotesZh}
                      placeholder={t(
                        "pages.batch2.softwareUpdates.releaseNotesZhPlaceholder"
                      )}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          releaseNotesZh: event.target.value,
                        })
                      }
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="release-notes-en">
                      {t("pages.batch2.softwareUpdates.releaseNotesEn")}
                    </FieldLabel>
                    <Textarea
                      id="release-notes-en"
                      className="min-h-28"
                      value={form.releaseNotesEn}
                      placeholder={t(
                        "pages.batch2.softwareUpdates.releaseNotesEnPlaceholder"
                      )}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          releaseNotesEn: event.target.value,
                        })
                      }
                    />
                  </Field>
                </div>
                <Field className="max-w-xs">
                  <FieldLabel htmlFor="release-rollout">
                    {t("pages.batch2.softwareUpdates.rolloutPercent")}
                  </FieldLabel>
                  <Input
                    id="release-rollout"
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    value={form.rolloutPercent}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        rolloutPercent: event.target.value,
                      })
                    }
                  />
                  <FieldDescription>
                    {t("pages.batch2.softwareUpdates.rolloutPercentHint")}
                  </FieldDescription>
                </Field>
                {editing && (
                  <FieldDescription>
                    {t("pages.batch2.softwareUpdates.fileInputHint")}
                  </FieldDescription>
                )}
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
                <Button type="submit" loading={busy}>
                  {editing
                    ? t("pages.batch2.softwareUpdates.saveChanges")
                    : t("pages.batch2.softwareUpdates.saveDraft")}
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
              {t("pages.batch2.softwareUpdates.deleteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("pages.batch2.softwareUpdates.deleteDescription", {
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
              {t("pages.batch2.softwareUpdates.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

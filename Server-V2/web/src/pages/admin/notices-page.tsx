import { useEffect, useMemo, useState, type FormEvent } from "react"
import {
  Delete02Icon,
  Edit02Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons"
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
import { Checkbox } from "@/components/ui/checkbox"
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
import { Textarea } from "@/components/ui/textarea"
import {
  NOTICE_AUDIENCES,
  NOTICE_DISPLAYS,
  NOTICE_LEVELS,
  createNotice,
  deleteNotice,
  listNotices,
  updateNotice,
  type AdminNotice,
  type NoticeAudience,
  type NoticeDisplay,
  type NoticeInput,
  type NoticeLevel,
  type NoticeListResult,
} from "@/lib/reactor-notice-api"

const DEFAULT_PAGE_SIZE = 20

const STATUS_FILTERS = ["all", "published", "draft"] as const

type StatusFilter = (typeof STATUS_FILTERS)[number]

type NoticeStatus = "draft" | "scheduled" | "active" | "expired"

type NoticeRow = { notice: AdminNotice; status: NoticeStatus }

type NoticeListData = NoticeListResult & { rows: NoticeRow[] }

type NoticeResponse = { key: string; data?: NoticeListData; error?: string }

type NoticeForm = {
  titleZh: string
  titleEn: string
  bodyZh: string
  bodyEn: string
  level: NoticeLevel
  display: NoticeDisplay
  audience: NoticeAudience
  startsAt: string
  endsAt: string
  published: boolean
}

type NoticeDialog = { mode: "create" } | { mode: "edit"; notice: AdminNotice }

const EMPTY_FORM: NoticeForm = {
  titleZh: "",
  titleEn: "",
  bodyZh: "",
  bodyEn: "",
  level: "info",
  display: "banner",
  audience: "all",
  startsAt: "",
  endsAt: "",
  published: true,
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 服务端只接受 RFC3339；datetime-local 的值没有时区，先按浏览器本地时区落到 UTC。 */
function toDateTimeLocal(value: string | null): string {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  const pad = (input: number) => String(input).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`
}

function fromDateTimeLocal(value: string): string | null {
  const text = value.trim()
  if (!text) return null
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return null
  // 去掉毫秒，得到服务端 time.RFC3339 一定接受的写法。
  return date.toISOString().replace(/\.\d{3}Z$/, "Z")
}

function noticeStatus(notice: AdminNotice, now: number): NoticeStatus {
  if (!notice.published) return "draft"
  if (notice.startsAt) {
    const startsAt = new Date(notice.startsAt).getTime()
    if (!Number.isNaN(startsAt) && startsAt > now) return "scheduled"
  }
  if (notice.endsAt) {
    const endsAt = new Date(notice.endsAt).getTime()
    if (!Number.isNaN(endsAt) && endsAt <= now) return "expired"
  }
  return "active"
}

function toForm(notice: AdminNotice): NoticeForm {
  return {
    titleZh: notice.titleZh,
    titleEn: notice.titleEn ?? "",
    bodyZh: notice.bodyZh,
    bodyEn: notice.bodyEn ?? "",
    level: notice.level,
    display: notice.display,
    audience: notice.audience,
    startsAt: toDateTimeLocal(notice.startsAt),
    endsAt: toDateTimeLocal(notice.endsAt),
    published: notice.published,
  }
}

export function NoticesPage() {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()

  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [status, setStatus] = useState<StatusFilter>("all")
  const [revision, setRevision] = useState(0)
  const [response, setResponse] = useState<NoticeResponse>()

  const [dialog, setDialog] = useState<NoticeDialog | null>(null)
  const [form, setForm] = useState<NoticeForm | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<AdminNotice | null>(null)
  const [busy, setBusy] = useState(false)

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: "short",
        timeStyle: "short",
      }),
    [i18n.language]
  )

  const requestKey = `${page}:${pageSize}:${status}:${revision}`
  const loading = response?.key !== requestKey
  const error = loading ? "" : (response?.error ?? "")
  const data = loading ? undefined : response?.data
  const rows = data?.rows ?? []
  const total = data?.total ?? 0

  useEffect(() => {
    let cancelled = false
    const published = status === "all" ? undefined : status === "published"
    listNotices({ page, pageSize, published })
      .then((result) => {
        if (cancelled) return
        // 状态是相对时间算出来的，放在回调里算：渲染阶段调用 Date.now 违反纯度约定。
        const now = Date.now()
        setResponse({
          key: requestKey,
          data: {
            ...result,
            rows: result.notices.map((notice) => ({
              notice,
              status: noticeStatus(notice, now),
            })),
          },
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
  }, [page, pageSize, status, requestKey, showToast])

  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const editing = dialog?.mode === "edit"

  const openCreate = () => {
    setDialog({ mode: "create" })
    setForm({ ...EMPTY_FORM })
  }

  const openEdit = (notice: AdminNotice) => {
    setDialog({ mode: "edit", notice })
    setForm(toForm(notice))
  }

  const closeDialog = () => {
    if (busy) return
    setDialog(null)
    setForm(null)
  }

  const refresh = () => setRevision((value) => value + 1)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!form || !dialog) return
    const titleZh = form.titleZh.trim()
    const bodyZh = form.bodyZh.trim()
    if (!titleZh || !bodyZh) {
      showToast({
        status: "error",
        title: t("pages.batch3.notices.requiredFields"),
      })
      return
    }
    const startsAt = fromDateTimeLocal(form.startsAt)
    const endsAt = fromDateTimeLocal(form.endsAt)
    if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
      showToast({
        status: "error",
        title: t("pages.batch3.notices.invalidWindow"),
      })
      return
    }
    const payload: NoticeInput = {
      titleZh,
      titleEn: form.titleEn.trim() || null,
      bodyZh,
      bodyEn: form.bodyEn.trim() || null,
      level: form.level,
      display: form.display,
      audience: form.audience,
      published: form.published,
      startsAt,
      endsAt,
    }
    setBusy(true)
    try {
      if (dialog.mode === "edit") {
        await updateNotice(dialog.notice.id, payload)
        showToast({
          status: "success",
          title: t("pages.batch3.notices.updated"),
        })
      } else {
        await createNotice(payload)
        showToast({
          status: "success",
          title: t("pages.batch3.notices.created"),
        })
      }
      setDialog(null)
      setForm(null)
      if (dialog.mode === "create" && page !== 1) {
        setPage(1)
      } else {
        refresh()
      }
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const togglePublished = async (notice: AdminNotice) => {
    setBusy(true)
    try {
      await updateNotice(notice.id, { published: !notice.published })
      showToast({
        status: "success",
        title: notice.published
          ? t("pages.batch3.notices.unpublishedToast")
          : t("pages.batch3.notices.publishedToast"),
      })
      refresh()
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setBusy(true)
    try {
      await deleteNotice(deleteTarget.id)
      showToast({
        status: "success",
        title: t("pages.batch3.notices.deleted"),
      })
      setDeleteTarget(null)
      if (rows.length === 1 && page > 1) {
        setPage((value) => value - 1)
      } else {
        refresh()
      }
    } catch (reason) {
      showToast({ status: "error", title: messageOf(reason) })
    } finally {
      setBusy(false)
    }
  }

  const displayTitle = (notice: AdminNotice) =>
    i18n.language.startsWith("en") && notice.titleEn
      ? notice.titleEn
      : notice.titleZh

  const statusVariant = (value: NoticeStatus) => {
    switch (value) {
      case "active":
        return "successOutline" as const
      case "scheduled":
        return "warningOutline" as const
      case "expired":
        return "outline" as const
      default:
        return "secondary" as const
    }
  }

  const levelVariant = (value: NoticeLevel) => {
    switch (value) {
      case "critical":
        return "destructiveOutline" as const
      case "warning":
        return "warningOutline" as const
      default:
        return "outline" as const
    }
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3 p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          items={STATUS_FILTERS.map((value) => ({
            value,
            label: t(`pages.batch3.notices.filters.${value}`),
          }))}
          value={status}
          onValueChange={(value) => {
            if (value === "all" || value === "published" || value === "draft") {
              setStatus(value)
              setPage(1)
            }
          }}
        >
          <SelectTrigger
            className="w-40"
            aria-label={t("pages.batch3.notices.filterLabel")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {STATUS_FILTERS.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(`pages.batch3.notices.filters.${value}`)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={loading}
            onClick={refresh}
          >
            {t("pages.batch3.notices.refresh")}
          </Button>
          <Button type="button" onClick={openCreate}>
            <HugeiconsIcon icon={PlusSignIcon} data-icon="inline-start" />
            {t("pages.batch3.notices.create")}
          </Button>
        </div>
      </div>

      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <ScrollArea
            horizontal
            className="min-h-0 min-w-0 flex-1 [&_[data-slot=table-container]]:h-full [&_[data-slot=table-container]]:overflow-visible"
          >
            <Table
              className={!rows.length ? "h-full" : undefined}
              aria-label={t("pages.batch3.notices.title")}
              aria-busy={loading}
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead className="ps-[var(--card-spacing)]">
                    {t("pages.batch3.notices.columns.title")}
                  </TableHead>
                  <TableHead>{t("pages.batch3.notices.columns.level")}</TableHead>
                  <TableHead>
                    {t("pages.batch3.notices.columns.audience")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.notices.columns.display")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.notices.columns.window")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.notices.columns.status")}
                  </TableHead>
                  <TableHead>
                    {t("pages.batch3.notices.columns.updated")}
                  </TableHead>
                  <TableHead className="pe-[var(--card-spacing)] text-end">
                    {t("pages.batch3.notices.columns.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={!rows.length ? "h-full" : undefined}>
                {rows.length ? (
                  rows.map(({ notice, status: noticeState }) => (
                    <TableRow key={notice.id}>
                      <TableCell className="ps-[var(--card-spacing)] align-top">
                        <p className="max-w-80 truncate font-medium">
                          {displayTitle(notice)}
                        </p>
                        <p
                          className="mt-1 max-w-80 truncate text-xs text-muted-foreground"
                          title={notice.bodyZh}
                        >
                          {notice.bodyZh}
                        </p>
                      </TableCell>
                      <TableCell className="align-top">
                        <Badge variant={levelVariant(notice.level)}>
                          {t(`pages.batch3.notices.levels.${notice.level}`)}
                        </Badge>
                      </TableCell>
                      <TableCell className="align-top">
                        <Badge variant="outline">
                          {t(`pages.batch3.notices.audiences.${notice.audience}`)}
                        </Badge>
                      </TableCell>
                      <TableCell className="align-top text-muted-foreground">
                        {t(`pages.batch3.notices.displays.${notice.display}`)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap align-top text-muted-foreground">
                        <p>
                          {notice.startsAt
                            ? dateFormatter.format(new Date(notice.startsAt))
                            : t("pages.batch3.notices.immediate")}
                        </p>
                        <p className="text-xs">
                          {notice.endsAt
                            ? dateFormatter.format(new Date(notice.endsAt))
                            : t("pages.batch3.notices.noEnd")}
                        </p>
                      </TableCell>
                      <TableCell className="align-top">
                        <Badge variant={statusVariant(noticeState)}>
                          {t(`pages.batch3.notices.statuses.${noticeState}`)}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap align-top text-muted-foreground">
                        {dateFormatter.format(new Date(notice.updatedAt))}
                      </TableCell>
                      <TableCell className="pe-[var(--card-spacing)] align-top">
                        <div className="flex flex-wrap justify-end gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => void togglePublished(notice)}
                          >
                            {notice.published
                              ? t("pages.batch3.notices.unpublish")
                              : t("pages.batch3.notices.publish")}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => openEdit(notice)}
                          >
                            <HugeiconsIcon
                              icon={Edit02Icon}
                              data-icon="inline-start"
                            />
                            {t("pages.batch3.notices.edit")}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            className="text-destructive"
                            disabled={busy}
                            onClick={() => setDeleteTarget(notice)}
                          >
                            <HugeiconsIcon
                              icon={Delete02Icon}
                              data-icon="inline-start"
                            />
                            {t("pages.batch3.notices.delete")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow className="h-full">
                    <TableCell
                      colSpan={8}
                      className="h-full py-12 text-center text-muted-foreground"
                    >
                      {loading ? (
                        <TableLoading />
                      ) : error ? (
                        <TableLoadError error={error} onRetry={() => refresh()} />
                      ) : (
                        t("pages.batch3.notices.empty")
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
            itemCount={rows.length}
            total={total}
            loading={loading}
            error={Boolean(error)}
            onPageSizeChange={(size) => {
              setPageSize(size)
              setPage(1)
            }}
            onPrevious={() => setPage(Math.max(1, page - 1))}
            onNext={() => setPage(Math.min(pageCount, page + 1))}
          />
        </CardContent>
      </Card>

      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) closeDialog()
        }}
      >
        <DialogContent className="sm:max-w-2xl" closeLabel={t("common.close")}>
          <DialogHeader>
            <DialogTitle>
              {editing
                ? t("pages.batch3.notices.editTitle")
                : t("pages.batch3.notices.createTitle")}
            </DialogTitle>
          </DialogHeader>
          {form && (
            <form className="flex flex-col gap-5" onSubmit={submit}>
              <FieldGroup className="gap-4">
                <Field>
                  <FieldLabel htmlFor="notice-title-zh">
                    {t("pages.batch3.notices.form.titleZh")}
                  </FieldLabel>
                  <Input
                    id="notice-title-zh"
                    value={form.titleZh}
                    maxLength={120}
                    onChange={(event) =>
                      setForm({ ...form, titleZh: event.target.value })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="notice-title-en">
                    {t("pages.batch3.notices.form.titleEn")}
                  </FieldLabel>
                  <Input
                    id="notice-title-en"
                    value={form.titleEn}
                    maxLength={120}
                    onChange={(event) =>
                      setForm({ ...form, titleEn: event.target.value })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="notice-body-zh">
                    {t("pages.batch3.notices.form.bodyZh")}
                  </FieldLabel>
                  <Textarea
                    id="notice-body-zh"
                    rows={4}
                    value={form.bodyZh}
                    maxLength={4000}
                    onChange={(event) =>
                      setForm({ ...form, bodyZh: event.target.value })
                    }
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="notice-body-en">
                    {t("pages.batch3.notices.form.bodyEn")}
                  </FieldLabel>
                  <Textarea
                    id="notice-body-en"
                    rows={3}
                    value={form.bodyEn}
                    maxLength={4000}
                    onChange={(event) =>
                      setForm({ ...form, bodyEn: event.target.value })
                    }
                  />
                </Field>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field>
                    <FieldLabel htmlFor="notice-level">
                      {t("pages.batch3.notices.form.level")}
                    </FieldLabel>
                    <Select
                      items={NOTICE_LEVELS.map((value) => ({
                        value,
                        label: t(`pages.batch3.notices.levels.${value}`),
                      }))}
                      value={form.level}
                      onValueChange={(value) => {
                        if (
                          value === "info" ||
                          value === "warning" ||
                          value === "critical"
                        ) {
                          setForm({ ...form, level: value })
                        }
                      }}
                    >
                      <SelectTrigger id="notice-level">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {NOTICE_LEVELS.map((value) => (
                            <SelectItem key={value} value={value}>
                              {t(`pages.batch3.notices.levels.${value}`)}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="notice-display">
                      {t("pages.batch3.notices.form.display")}
                    </FieldLabel>
                    <Select
                      items={NOTICE_DISPLAYS.map((value) => ({
                        value,
                        label: t(`pages.batch3.notices.displays.${value}`),
                      }))}
                      value={form.display}
                      onValueChange={(value) => {
                        if (value === "banner" || value === "dialog") {
                          setForm({ ...form, display: value })
                        }
                      }}
                    >
                      <SelectTrigger id="notice-display">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {NOTICE_DISPLAYS.map((value) => (
                            <SelectItem key={value} value={value}>
                              {t(`pages.batch3.notices.displays.${value}`)}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="notice-audience">
                      {t("pages.batch3.notices.form.audience")}
                    </FieldLabel>
                    <Select
                      items={NOTICE_AUDIENCES.map((value) => ({
                        value,
                        label: t(`pages.batch3.notices.audiences.${value}`),
                      }))}
                      value={form.audience}
                      onValueChange={(value) => {
                        if (
                          value === "all" ||
                          value === "desktop" ||
                          value === "web"
                        ) {
                          setForm({ ...form, audience: value })
                        }
                      }}
                    >
                      <SelectTrigger id="notice-audience">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {NOTICE_AUDIENCES.map((value) => (
                            <SelectItem key={value} value={value}>
                              {t(`pages.batch3.notices.audiences.${value}`)}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="notice-starts-at">
                      {t("pages.batch3.notices.form.startsAt")}
                    </FieldLabel>
                    <Input
                      id="notice-starts-at"
                      type="datetime-local"
                      value={form.startsAt}
                      onChange={(event) =>
                        setForm({ ...form, startsAt: event.target.value })
                      }
                    />
                    <FieldDescription>
                      {t("pages.batch3.notices.form.startsAtHint")}
                    </FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="notice-ends-at">
                      {t("pages.batch3.notices.form.endsAt")}
                    </FieldLabel>
                    <Input
                      id="notice-ends-at"
                      type="datetime-local"
                      value={form.endsAt}
                      onChange={(event) =>
                        setForm({ ...form, endsAt: event.target.value })
                      }
                    />
                    <FieldDescription>
                      {t("pages.batch3.notices.form.endsAtHint")}
                    </FieldDescription>
                  </Field>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={form.published}
                    onCheckedChange={(checked) =>
                      setForm({ ...form, published: checked === true })
                    }
                  />
                  {t("pages.batch3.notices.form.publishNow")}
                </label>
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
                    ? t("pages.governance.common.save")
                    : t("pages.batch3.notices.create")}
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
              {t("pages.batch3.notices.deleteTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("pages.batch3.notices.deleteDescription", {
                title: deleteTarget?.titleZh ?? "",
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
              {t("pages.batch3.notices.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
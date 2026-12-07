import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from "react"
import { Loading03Icon, Search02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"

import { useAppToast } from "@/components/animated-toast-provider"
import { TableLoading } from "@/components/table-loading"
import { TablePagination } from "@/components/table-pagination"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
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
import { useAuth } from "@/hooks/use-auth"
import { useTableQuery } from "@/hooks/use-table-query"
import { TABLE_DATE_TIME_OPTIONS } from "@/lib/date-time"
import {
  FEEDBACK_SEVERITIES,
  FEEDBACK_STATUSES,
  FEEDBACK_TYPES,
  appendFeedbackMessage,
  feedbackAttachmentDownloadPath,
  fetchFeedbackAttachment,
  getFeedbackTicket,
  listFeedbackTickets,
  patchFeedbackTicket,
  type FeedbackAttachment,
  type FeedbackEvent,
  type FeedbackSeverity,
  type FeedbackTicketDetail,
  type FeedbackTicketPatch,
} from "@/lib/feedback-api"

const FEEDBACK_QUERY_KEYS = [
  "status",
  "type",
  "severity",
  "q",
  "unread",
] as const

const STATUS_KEYS: Record<string, string> = {
  已提交: "submitted",
  信息不足: "insufficient",
  已采纳: "accepted",
  答复关闭: "closed",
  已归档: "archived",
  已拒绝: "rejected",
  开发中: "inProgress",
  已解决: "resolved",
  已上线: "released",
}

const TYPE_KEYS: Record<string, string> = {
  bug: "bug",
  usage: "usage",
  feature: "feature",
  performance: "performance",
}

const SEVERITY_KEYS: Record<FeedbackSeverity, string> = {
  "P1-高": "P1",
  "P2-中": "P2",
  "P3-低": "P3",
}

const SEVERITY_VALUES: Record<string, FeedbackSeverity> = {
  P1: "P1-高",
  P2: "P2-中",
  P3: "P3-低",
}

const REDACTED = "[redacted]"
const SENSITIVE_ENV_KEYS = [
  "authorization",
  "cookie",
  "setcookie",
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "privatekey",
  "accesskey",
  "credential",
  "session",
]

function normalizeKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "")
}

function isSensitiveEnvironmentKey(key: string) {
  const normalized = normalizeKey(key)
  return (
    normalized === "headers" ||
    normalized.endsWith("headers") ||
    SENSITIVE_ENV_KEYS.some((part) => normalized.includes(part))
  )
}

function sanitizeEnvironment(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[truncated]"
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeEnvironment(item, depth + 1))
  }
  if (typeof value !== "object" || value === null) {
    return typeof value === "string" && /^Bearer\s+/i.test(value.trim())
      ? REDACTED
      : value
  }

  const result: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    result[key] = isSensitiveEnvironmentKey(key)
      ? REDACTED
      : sanitizeEnvironment(child, depth + 1)
  }
  return result
}

function environmentText(environment: unknown) {
  if (environment === null || environment === undefined) return ""
  try {
    return JSON.stringify(sanitizeEnvironment(environment), null, 2) ?? ""
  } catch {
    return String(environment)
  }
}

function environmentSummary(environment: unknown) {
  if (typeof environment !== "object" || environment === null) return ""
  const source = environment as Record<string, unknown>
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = source[key]
      if (typeof value === "string" && value.trim()) return value.trim()
    }
    return ""
  }
  return [
    pick("app_version", "appVersion"),
    pick("platform", "os_platform", "osPlatform"),
    pick("os_version", "osVersion", "os_release"),
    pick("os_arch", "osArch"),
    pick("agent_model_display", "agentModelDisplay", "agent_model", "agentModel"),
    pick("hostname"),
  ]
    .filter(Boolean)
    .join(" · ")
}

function formatDateTime(
  formatter: Intl.DateTimeFormat,
  value: string | null | undefined
) {
  if (!value) return "—"
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? formatter.format(date) : "—"
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B"
  const units = ["B", "KiB", "MiB", "GiB"]
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size >= 10 || index === 0 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`
}

function statusLabel(
  t: ReturnType<typeof useTranslation>["t"],
  status: string | null | undefined
) {
  if (!status) return "—"
  const key = STATUS_KEYS[status]
  return key ? t(`pages.feedback.states.${key}`) : status
}

function typeLabel(
  t: ReturnType<typeof useTranslation>["t"],
  type: string | null | undefined
) {
  if (!type) return "—"
  const key = TYPE_KEYS[type]
  return key ? t(`pages.feedback.types.${key}`) : type
}

function severityLabel(
  t: ReturnType<typeof useTranslation>["t"],
  severity: FeedbackSeverity | string | null | undefined
) {
  if (!severity) return t("pages.feedback.severities.unset")
  const key = SEVERITY_KEYS[severity as FeedbackSeverity]
  return key ? t(`pages.feedback.severities.${key}`) : severity
}

function statusBadgeVariant(status: string) {
  if (status === "已解决" || status === "已上线") return "successOutline"
  if (status === "已拒绝") return "destructive"
  if (status === "信息不足" || status === "开发中") return "warningOutline"
  return "outline"
}

function typeBadgeVariant(type: string) {
  if (type === "bug") return "destructive"
  if (type === "performance") return "warningOutline"
  if (type === "feature") return "successOutline"
  return "outline"
}

function severityBadgeVariant(severity: FeedbackSeverity) {
  if (severity === "P1-高") return "destructive"
  if (severity === "P2-中") return "warningOutline"
  return "outline"
}

function DetailField({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-words">{children || "—"}</dd>
    </div>
  )
}

function eventPayloadRecord(event: FeedbackEvent) {
  return typeof event.payload === "object" &&
    event.payload !== null &&
    !Array.isArray(event.payload)
    ? (event.payload as Record<string, unknown>)
    : {}
}

function eventText(
  t: ReturnType<typeof useTranslation>["t"],
  event: FeedbackEvent
) {
  const payload = eventPayloadRecord(event)
  if (event.type === "status_changed") {
    const from = typeof payload.from === "string" ? payload.from : ""
    const to = typeof payload.to === "string" ? payload.to : ""
    if (payload.field === "severity") {
      return t("pages.feedback.events.severityChanged", {
        from: severityLabel(t, from),
        to: severityLabel(t, to),
      })
    }
    return t("pages.feedback.events.statusChanged", {
      from: statusLabel(t, from),
      to: statusLabel(t, to),
    })
  }
  if (event.type === "assignee_changed") {
    const from = typeof payload.from === "string" ? payload.from : ""
    const to = typeof payload.to === "string" ? payload.to : ""
    return t("pages.feedback.events.assigneeChanged", {
      from: from || t("pages.feedback.unassigned"),
      to: to || t("pages.feedback.unassigned"),
    })
  }
  if (event.type === "created") return t("pages.feedback.events.created")
  if (event.type === "staff_replied")
    return t("pages.feedback.events.staffReplied")
  if (event.type === "user_replied")
    return t("pages.feedback.events.userReplied")
  return event.summary || event.type || t("pages.feedback.events.unknown")
}

function AttachmentPreview({
  ticketID,
  attachment,
}: {
  ticketID: string
  attachment: FeedbackAttachment
}) {
  const { t } = useTranslation()
  const [retry, setRetry] = useState(0)
  const requestKey = `${ticketID}:${attachment.attachment_id}:${retry}`
  const [preview, setPreview] = useState<{
    key: string
    url?: string
    error?: string
  }>()
  const loading = preview?.key !== requestKey

  useEffect(() => {
    const controller = new AbortController()
    let objectURL = ""
    fetchFeedbackAttachment(
      ticketID,
      attachment.attachment_id,
      controller.signal
    )
      .then((blob) => {
        if (controller.signal.aborted) return
        objectURL = URL.createObjectURL(blob)
        setPreview({ key: requestKey, url: objectURL })
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        setPreview({
          key: requestKey,
          error: reason instanceof Error ? reason.message : String(reason),
        })
      })
    return () => {
      controller.abort()
      if (objectURL) URL.revokeObjectURL(objectURL)
    }
  }, [attachment.attachment_id, requestKey, ticketID])

  if (loading) {
    return (
      <div className="grid h-40 place-items-center rounded-md bg-muted text-sm text-muted-foreground">
        {t("pages.feedback.attachments.previewLoading")}
      </div>
    )
  }
  if (preview?.error || !preview?.url) {
    return (
      <div
        role="alert"
        className="space-y-2 rounded-md border border-destructive/30 p-3 text-sm text-destructive"
      >
        <p>{t("pages.feedback.attachments.previewFailed")}</p>
        {preview?.error && <p className="break-all">{preview.error}</p>}
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => setRetry((value) => value + 1)}
        >
          {t("pages.feedback.retry")}
        </Button>
      </div>
    )
  }
  return (
    <a
      href={preview.url}
      target="_blank"
      rel="noopener noreferrer"
      className="block rounded-md border bg-muted/30 p-2 hover:bg-muted"
      aria-label={t("pages.feedback.attachments.openImage", {
        name: attachment.file_name,
      })}
    >
      <img
        src={preview.url}
        alt={attachment.file_name}
        loading="lazy"
        className="max-h-64 w-full object-contain"
      />
    </a>
  )
}

function AttachmentCard({
  ticketID,
  attachment,
}: {
  ticketID: string
  attachment: FeedbackAttachment
}) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language
  const formatter = useMemo(
    () => new Intl.DateTimeFormat(locale, TABLE_DATE_TIME_OPTIONS),
    [locale]
  )
  const isImage =
    attachment.kind === "image" ||
    Boolean(attachment.content_type?.startsWith("image/"))
  const downloadPath = feedbackAttachmentDownloadPath(
    ticketID,
    attachment.attachment_id
  )
  const kindLabel =
    attachment.kind === "image"
      ? t("pages.feedback.attachments.kindImage")
      : attachment.kind === "log"
        ? t("pages.feedback.attachments.kindLog")
        : t("pages.feedback.attachments.kindOther")

  return (
    <article className="space-y-3 rounded-md border p-3">
      <header className="flex flex-wrap items-center gap-2">
        <Badge variant={isImage ? "successOutline" : "outline"}>
          {kindLabel}
        </Badge>
        <span
          className="min-w-0 flex-1 break-all font-medium"
          title={attachment.file_name}
        >
          {attachment.file_name || t("pages.feedback.attachments.unnamed")}
        </span>
        <span className="text-xs text-muted-foreground">
          {formatBytes(attachment.size)}
        </span>
        <span className="text-xs text-muted-foreground">
          {formatDateTime(formatter, attachment.created_at)}
        </span>
        <Button
          nativeButton={false}
          size="xs"
          variant="outline"
          render={
            <a
              href={downloadPath}
              download={attachment.file_name || undefined}
              aria-label={t("pages.feedback.attachments.downloadNamed", {
                name: attachment.file_name,
              })}
            />
          }
        >
          {t("pages.feedback.attachments.download")}
        </Button>
      </header>
      {isImage && (
        <AttachmentPreview ticketID={ticketID} attachment={attachment} />
      )}
    </article>
  )
}

function FeedbackDetails({
  id,
  onOpened,
  onUpdated,
}: {
  id: string
  onOpened: (id: string) => void
  onUpdated: () => void
}) {
  const { i18n, t } = useTranslation()
  const { showToast } = useAppToast()
  const [response, setResponse] = useState<{
    key: string
    data?: FeedbackTicketDetail
    error?: string
  }>()
  const [revision, setRevision] = useState(0)
  const [status, setStatus] = useState("已提交")
  const [severity, setSeverity] = useState("none")
  const [assigneeID, setAssigneeID] = useState("")
  const [assigneeDisplay, setAssigneeDisplay] = useState("")
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState("")
  const [reply, setReply] = useState("")
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState("")
  const requestKey = `${id}:${revision}`
  const loading = response?.key !== requestKey
  const data = loading ? undefined : response?.data
  const loadError = loading ? "" : (response?.error ?? "")
  const locale = i18n.resolvedLanguage ?? i18n.language
  const formatter = useMemo(
    () => new Intl.DateTimeFormat(locale, TABLE_DATE_TIME_OPTIONS),
    [locale]
  )

  const applyDraft = useCallback((ticket: FeedbackTicketDetail) => {
    setStatus(ticket.status)
    setSeverity(
      ticket.severity && SEVERITY_KEYS[ticket.severity]
        ? ticket.severity.slice(0, 2)
        : "none"
    )
    setAssigneeID(ticket.assignee_id ?? "")
    setAssigneeDisplay(ticket.assignee_display ?? "")
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    getFeedbackTicket(id, controller.signal)
      .then((ticket) => {
        if (controller.signal.aborted) return
        setResponse({ key: requestKey, data: ticket })
        applyDraft(ticket)
        onOpened(id)
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        setResponse({
          key: requestKey,
          error: reason instanceof Error ? reason.message : String(reason),
        })
      })
    return () => controller.abort()
  }, [applyDraft, id, onOpened, requestKey])

  if (loading) return <p role="status">{t("resources.loading")}</p>
  if (loadError) {
    return (
      <div role="alert" className="space-y-3">
        <p>
          {t("pages.feedback.loadError")}: {loadError}
        </p>
        <Button variant="outline" onClick={() => setRevision((n) => n + 1)}>
          {t("pages.feedback.retry")}
        </Button>
      </div>
    )
  }
  if (!data) return null

  const severityValue =
    severity === "none" ? null : (SEVERITY_VALUES[severity] ?? null)
  const cleanAssigneeID = assigneeID.trim()
  const cleanAssigneeDisplay = assigneeDisplay.trim()
  const patch: FeedbackTicketPatch = {}
  if (status !== data.status) patch.status = status
  if (severityValue !== data.severity) patch.severity = severityValue
  if (cleanAssigneeID !== (data.assignee_id ?? ""))
    patch.assignee_id = cleanAssigneeID || null
  if (cleanAssigneeDisplay !== (data.assignee_display ?? ""))
    patch.assignee_display = cleanAssigneeDisplay || null
  const dirty = Object.keys(patch).length > 0
  const environment = environmentText(data.environment)
  const summary = environmentSummary(data.environment)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!data || !dirty || saving) return
    setSaving(true)
    setSaveError("")
    try {
      await patchFeedbackTicket(id, patch)
      setRevision((value) => value + 1)
      onUpdated()
      showToast({ status: "success", title: t("pages.feedback.editor.saved") })
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setSaveError(message)
      showToast({ status: "error", title: message })
    } finally {
      setSaving(false)
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = reply.trim()
    if (!body) {
      setSendError(t("pages.feedback.messages.messageRequired"))
      return
    }
    if (body.length > 4000) {
      setSendError(t("pages.feedback.messages.messageTooLong"))
      return
    }
    if (sending) return
    setSending(true)
    setSendError("")
    try {
      await appendFeedbackMessage(id, body)
      setReply("")
      setRevision((value) => value + 1)
      onUpdated()
      showToast({ status: "success", title: t("pages.feedback.messages.sent") })
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setSendError(message)
      showToast({ status: "error", title: message })
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="space-y-6 overflow-y-auto pe-1">
      <div className="space-y-2">
        <h2 className="text-lg font-semibold break-words">
          {data.title || t("pages.feedback.noTitle")}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={statusBadgeVariant(data.status)}>
            {statusLabel(t, data.status)}
          </Badge>
          <Badge variant={typeBadgeVariant(data.type)}>
            {typeLabel(t, data.type)}
          </Badge>
          {data.severity && (
            <Badge variant={severityBadgeVariant(data.severity)}>
              {severityLabel(t, data.severity)}
            </Badge>
          )}
          {data.unread && (
            <Badge variant="destructive">
              {t("pages.feedback.unread")}
            </Badge>
          )}
          <span className="font-mono text-xs text-muted-foreground">
            {data.id}
          </span>
        </div>
      </div>

      <dl className="grid gap-4 text-sm sm:grid-cols-2">
        <DetailField label={t("pages.feedback.fields.type")}>
          {typeLabel(t, data.type)}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.severity")}>
          {severityLabel(t, data.severity)}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.module")}>
          {data.module || "—"}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.contact")}>
          {data.contact || "—"}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.reporter")}>
          {data.reporter_display || t("pages.feedback.reporterAnonymous")}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.reporterAccount")}>
          {data.reporter_uid || "—"}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.reporterDept")}>
          {data.reporter_dept || "—"}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.device")}>
          {data.device_mid || "—"}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.assignee")}>
          {data.assignee_display || t("pages.feedback.unassigned")}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.assigneeAccount")}>
          {data.assignee_id || "—"}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.lastActivity")}>
          {formatDateTime(formatter, data.last_user_activity_at)}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.submittedAt")}>
          {formatDateTime(formatter, data.created_at)}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.updatedAt")}>
          {formatDateTime(formatter, data.updated_at)}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.locale")}>
          {data.locale || "—"}
        </DetailField>
        <DetailField label={t("pages.feedback.fields.source")}>
          {data.source || "—"}
        </DetailField>
      </dl>

      <section className="space-y-2">
        <h3 className="font-medium">{t("pages.feedback.descriptionLabel")}</h3>
        <p className="whitespace-pre-wrap break-words rounded-md bg-muted p-3">
          {data.description || t("pages.feedback.noContent")}
        </p>
      </section>

      <form
        onSubmit={save}
        className="space-y-4 rounded-md border bg-muted/20 p-4"
      >
        <h3 className="font-medium">{t("pages.feedback.editor.title")}</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1.5 text-sm">
            <span className="font-medium">
              {t("pages.feedback.fields.status")}
            </span>
            <Select
              items={FEEDBACK_STATUSES.map((value) => ({
                value,
                label: statusLabel(t, value),
              }))}
              value={status}
              onValueChange={(value) => {
                if (value) setStatus(value)
              }}
            >
              <SelectTrigger className="w-full" aria-label={t("pages.feedback.fields.status")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {FEEDBACK_STATUSES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {statusLabel(t, value)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </label>
          <label className="space-y-1.5 text-sm">
            <span className="font-medium">
              {t("pages.feedback.fields.severity")}
            </span>
            <Select
              items={[
                {
                  value: "none",
                  label: t("pages.feedback.severities.unset"),
                },
                ...FEEDBACK_SEVERITIES.map((value) => ({
                  value: value.slice(0, 2),
                  label: severityLabel(t, value),
                })),
              ]}
              value={severity}
              onValueChange={(value) => {
                if (value) setSeverity(value)
              }}
            >
              <SelectTrigger
                className="w-full"
                aria-label={t("pages.feedback.fields.severity")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="none">
                    {t("pages.feedback.severities.unset")}
                  </SelectItem>
                  {FEEDBACK_SEVERITIES.map((value) => (
                    <SelectItem key={value} value={value.slice(0, 2)}>
                      {severityLabel(t, value)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </label>
          <label className="space-y-1.5 text-sm">
            <span className="font-medium">
              {t("pages.feedback.fields.assignee")}
            </span>
            <Input
              value={assigneeDisplay}
              onChange={(event) => setAssigneeDisplay(event.target.value)}
              maxLength={200}
              placeholder={t("pages.feedback.editor.assigneePlaceholder")}
            />
          </label>
          <label className="space-y-1.5 text-sm">
            <span className="font-medium">
              {t("pages.feedback.fields.assigneeAccount")}
            </span>
            <Input
              value={assigneeID}
              onChange={(event) => setAssigneeID(event.target.value)}
              maxLength={200}
              placeholder={t("pages.feedback.editor.assigneeIDPlaceholder")}
            />
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("pages.feedback.editor.assigneeHint")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!dirty || saving} loading={saving}>
            {t("pages.feedback.editor.save")}
          </Button>
          {!dirty && (
            <span className="text-xs text-muted-foreground">
              {t("pages.feedback.editor.noChanges")}
            </span>
          )}
        </div>
        {saveError && (
          <p role="alert" className="text-sm text-destructive">
            {saveError}
          </p>
        )}
      </form>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">
            {t("pages.feedback.environment.title")}
          </h3>
          {summary && (
            <span className="text-xs text-muted-foreground">{summary}</span>
          )}
        </div>
        {environment ? (
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/30 p-3 font-mono text-xs">
            {environment}
          </pre>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("pages.feedback.environment.empty")}
          </p>
        )}
      </section>

      <section className="space-y-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">{t("pages.feedback.messages.title")}</h3>
          <span className="text-xs text-muted-foreground">
            {t("pages.feedback.messages.count", {
              count: data.messages.length,
            })}
          </span>
        </div>
        {data.messages.length ? (
          <div className="max-h-96 space-y-3 overflow-y-auto pe-1" aria-live="polite">
            {data.messages.map((message, index) => (
              <article
                key={`${message.id}:${message.message_id}:${index}`}
                className="rounded-md border bg-muted/30 p-3"
              >
                <header className="mb-2 flex flex-wrap items-center gap-2">
                  <Badge
                    variant={message.is_staff ? "successOutline" : "outline"}
                  >
                    {message.is_staff
                      ? t("pages.feedback.messages.authorAdmin")
                      : t("pages.feedback.messages.authorUser")}
                  </Badge>
                  <span className="min-w-0 break-all text-xs text-muted-foreground">
                    {message.author_display_name ||
                      message.author_user_id ||
                      "—"}
                  </span>
                  <time
                    className="ms-auto text-xs text-muted-foreground"
                    dateTime={message.created_at || undefined}
                  >
                    {formatDateTime(formatter, message.created_at)}
                  </time>
                </header>
                <p className="whitespace-pre-wrap break-words">{message.body}</p>
              </article>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("pages.feedback.messages.empty")}
          </p>
        )}

        <form onSubmit={send} className="space-y-2">
          <label
            className="text-sm font-medium"
            htmlFor={`feedback-reply-${id}`}
          >
            {t("pages.feedback.messages.replyTitle")}
          </label>
          <Textarea
            id={`feedback-reply-${id}`}
            className="min-h-24"
            maxLength={4000}
            placeholder={t("pages.feedback.messages.replyPlaceholder")}
            value={reply}
            onChange={(event) => {
              setReply(event.target.value)
              if (sendError) setSendError("")
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {t("pages.feedback.messages.replyHint", {
                count: reply.length,
              })}
            </span>
            <Button
              type="submit"
              size="sm"
              loading={sending}
              disabled={!reply.trim() || sending}
            >
              {t("pages.feedback.messages.send")}
            </Button>
          </div>
          {sendError && (
            <p role="alert" className="text-sm text-destructive">
              {sendError}
            </p>
          )}
        </form>
      </section>

      <section className="space-y-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">
            {t("pages.feedback.attachments.title")}
          </h3>
          <span className="text-xs text-muted-foreground">
            {t("pages.feedback.attachments.count", {
              count: data.attachments.length,
            })}
          </span>
        </div>
        {data.attachments.length ? (
          <div className="grid gap-3">
            {data.attachments.map((attachment) => (
              <AttachmentCard
                key={attachment.attachment_id}
                ticketID={id}
                attachment={attachment}
              />
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("pages.feedback.attachments.empty")}
          </p>
        )}
      </section>

      <section className="space-y-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">{t("pages.feedback.events.title")}</h3>
          <span className="text-xs text-muted-foreground">
            {t("pages.feedback.events.count", {
              count: data.events.length,
            })}
          </span>
        </div>
        {data.events.length ? (
          <ol className="space-y-2">
            {data.events.map((feedbackEvent) => (
              <li
                key={feedbackEvent.id}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-s-2 border-border ps-3 text-sm"
              >
                <time className="font-mono text-xs text-muted-foreground">
                  {formatDateTime(formatter, feedbackEvent.created_at)}
                </time>
                <span>{eventText(t, feedbackEvent)}</span>
                {feedbackEvent.actor_display_name && (
                  <span className="text-xs text-muted-foreground">
                    {t("pages.feedback.events.byActor", {
                      actor: feedbackEvent.actor_display_name,
                    })}
                  </span>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("pages.feedback.events.empty")}
          </p>
        )}
      </section>
    </div>
  )
}

type FeedbackDraft = {
  key: string
  status: string
  type: string
  severity: string
  q: string
  unread: boolean
}

function draftFromFilters(filters: Record<string, string>, key: string): FeedbackDraft {
  return {
    key,
    status: filters.status ?? "all",
    type: filters.type ?? "all",
    severity: filters.severity ?? "all",
    q: filters.q ?? "",
    unread: filters.unread === "1",
  }
}

export function FeedbackPage() {
  const canOpenDetails = useAuth().user?.role === "admin"
  const { i18n, t } = useTranslation()
  const { showToast } = useAppToast()
  const tableQuery = useTableQuery(FEEDBACK_QUERY_KEYS)
  const { filters, filterQuery, page, pageSize, setPage, setPageSize } =
    tableQuery
  const [draft, setDraft] = useState(() =>
    draftFromFilters(filters, filterQuery)
  )
  if (draft.key !== filterQuery) {
    setDraft(draftFromFilters(filters, filterQuery))
  }
  const [revision, setRevision] = useState(0)
  const [response, setResponse] = useState<{
    key: string
    data?: Awaited<ReturnType<typeof listFeedbackTickets>>
    error?: string
  }>()
  const [selectedID, setSelectedID] = useState<string | null>(null)
  const locale = i18n.resolvedLanguage ?? i18n.language
  const formatter = useMemo(
    () => new Intl.DateTimeFormat(locale, TABLE_DATE_TIME_OPTIONS),
    [locale]
  )
  const requestKey = JSON.stringify([
    filters.status ?? "",
    filters.type ?? "",
    filters.severity ?? "",
    filters.q ?? "",
    filters.unread ?? "",
    page,
    pageSize,
    revision,
  ])
  const loading = response?.key !== requestKey
  const data = loading ? undefined : response?.data
  const error = loading ? "" : (response?.error ?? "")

  useEffect(() => {
    const controller = new AbortController()
    listFeedbackTickets({
      status: filters.status,
      type: filters.type,
      severity: filters.severity,
      q: filters.q,
      unread: filters.unread === "1",
      limit: pageSize,
      offset: (page - 1) * pageSize + 1,
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted)
          setResponse({ key: requestKey, data: result })
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        const message =
          reason instanceof Error ? reason.message : String(reason)
        setResponse({ key: requestKey, error: message })
        showToast({ status: "error", title: message })
      })
    return () => controller.abort()
  }, [
    filters.q,
    filters.severity,
    filters.status,
    filters.type,
    filters.unread,
    page,
    pageSize,
    requestKey,
    revision,
    setResponse,
    showToast,
  ])

  const commitDraft = (next: FeedbackDraft) => {
    const changed = tableQuery.commit({
      status: next.status === "all" ? "" : next.status,
      type: next.type === "all" ? "" : next.type,
      severity: next.severity === "all" ? "" : next.severity,
      q: next.q.trim(),
      unread: next.unread ? "1" : "",
    })
    if (!changed) setRevision((value) => value + 1)
  }

  const applySearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (loading) return
    commitDraft(draft)
  }

  const handleOpened = useCallback((id: string) => {
    setResponse((current) => {
      if (!current?.data) return current
      return {
        ...current,
        data: {
          ...current.data,
          tickets: current.data.tickets.map((ticket) =>
            ticket.id === id ? { ...ticket, unread: false } : ticket
          ),
        },
      }
    })
  }, [setResponse])

  const refresh = useCallback(() => {
    setRevision((value) => value + 1)
  }, [])

  const rows = data?.tickets ?? []
  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / pageSize))

  return (
    <section className="flex min-h-0 flex-1 flex-col p-4 pt-px md:h-[calc(100vh-5rem)] md:flex-none md:overflow-hidden">
      <Card className="min-h-0 flex-1">
        <CardContent className="min-h-0 flex-1 gap-4 px-0">
          <form
            onSubmit={applySearch}
            className="flex flex-wrap items-center gap-2 px-[var(--card-spacing)]"
          >
            <Input
              className="min-w-48 flex-1 sm:max-w-72"
              aria-label={t("pages.feedback.searchPlaceholder")}
              placeholder={t("pages.feedback.searchPlaceholder")}
              value={draft.q}
              onChange={(event) =>
                setDraft((current) => ({ ...current, q: event.target.value }))
              }
            />
            <Select
              items={[
                { value: "all", label: t("pages.feedback.allStatuses") },
                ...FEEDBACK_STATUSES.map((value) => ({
                  value,
                  label: statusLabel(t, value),
                })),
              ]}
              value={draft.status}
              onValueChange={(value) => {
                if (!value) return
                const next = { ...draft, status: value }
                setDraft(next)
                commitDraft(next)
              }}
            >
              <SelectTrigger aria-label={t("pages.feedback.fields.status")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="all">
                    {t("pages.feedback.allStatuses")}
                  </SelectItem>
                  {FEEDBACK_STATUSES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {statusLabel(t, value)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Select
              items={[
                { value: "all", label: t("pages.feedback.allTypes") },
                ...FEEDBACK_TYPES.map((value) => ({
                  value,
                  label: typeLabel(t, value),
                })),
              ]}
              value={draft.type}
              onValueChange={(value) => {
                if (!value) return
                const next = { ...draft, type: value }
                setDraft(next)
                commitDraft(next)
              }}
            >
              <SelectTrigger aria-label={t("pages.feedback.fields.type")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="all">
                    {t("pages.feedback.allTypes")}
                  </SelectItem>
                  {FEEDBACK_TYPES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {typeLabel(t, value)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Select
              items={[
                { value: "all", label: t("pages.feedback.allSeverities") },
                ...FEEDBACK_SEVERITIES.map((value) => ({
                  value: value.slice(0, 2),
                  label: severityLabel(t, value),
                })),
              ]}
              value={draft.severity}
              onValueChange={(value) => {
                if (!value) return
                const next = { ...draft, severity: value }
                setDraft(next)
                commitDraft(next)
              }}
            >
              <SelectTrigger aria-label={t("pages.feedback.fields.severity")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="all">
                    {t("pages.feedback.allSeverities")}
                  </SelectItem>
                  {FEEDBACK_SEVERITIES.map((value) => (
                    <SelectItem key={value} value={value.slice(0, 2)}>
                      {severityLabel(t, value)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <label className="flex h-9 items-center gap-2 text-sm">
              <Checkbox
                checked={draft.unread}
                onCheckedChange={(checked) => {
                  const next = { ...draft, unread: checked === true }
                  setDraft(next)
                  commitDraft(next)
                }}
                aria-label={t("pages.feedback.unreadOnly")}
              />
              <span>{t("pages.feedback.unreadOnly")}</span>
            </label>
            <Button type="submit" disabled={loading}>
              <HugeiconsIcon
                icon={loading ? Loading03Icon : Search02Icon}
                data-icon="inline-start"
                className={
                  loading
                    ? "animate-spin motion-reduce:animate-none"
                    : undefined
                }
              />
              {t("pages.operationLogs.filters.search")}
            </Button>
          </form>

          <div className="min-h-0 flex-1 overflow-auto [&_[data-slot=table-container]]:h-full">
            <Table
              aria-label={t("pages.feedback.title")}
              aria-busy={loading}
              className={!rows.length ? "h-full" : undefined}
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow>
                  <TableHead className="ps-[var(--card-spacing)]">
                    {t("pages.feedback.columns.time")}
                  </TableHead>
                  <TableHead>{t("pages.feedback.columns.title")}</TableHead>
                  <TableHead>{t("pages.feedback.columns.type")}</TableHead>
                  <TableHead>{t("pages.feedback.columns.severity")}</TableHead>
                  <TableHead>{t("pages.feedback.columns.reporter")}</TableHead>
                  <TableHead>{t("pages.feedback.columns.status")}</TableHead>
                  <TableHead>{t("pages.feedback.columns.unread")}</TableHead>
                  <TableHead className="pe-[var(--card-spacing)]">
                    {t("pages.feedback.columns.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={!rows.length ? "h-full" : undefined}>
                {rows.length ? (
                  rows.map((ticket) => (
                    <TableRow key={ticket.id}>
                      <TableCell className="whitespace-nowrap ps-[var(--card-spacing)] text-muted-foreground">
                        {formatDateTime(
                          formatter,
                          ticket.last_user_activity_at ?? ticket.created_at
                        )}
                      </TableCell>
                      <TableCell className="max-w-80">
                        <div
                          className="truncate font-medium"
                          title={ticket.title}
                        >
                          {ticket.title || t("pages.feedback.noTitle")}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {ticket.module || ticket.id}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={typeBadgeVariant(ticket.type)}>
                          {typeLabel(t, ticket.type)}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {ticket.severity ? (
                          <Badge
                            variant={severityBadgeVariant(ticket.severity)}
                          >
                            {severityLabel(t, ticket.severity)}
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="max-w-60">
                        <div className="truncate">
                          {ticket.reporter_display ||
                            t("pages.feedback.reporterAnonymous")}
                        </div>
                        <div
                          className="truncate text-xs text-muted-foreground"
                          title={ticket.reporter_dept ?? ticket.device_mid ?? ""}
                        >
                          {ticket.reporter_dept || ticket.device_mid || "—"}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusBadgeVariant(ticket.status)}>
                          {statusLabel(t, ticket.status)}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {ticket.unread ? (
                          <Badge variant="destructive">
                            {t("pages.feedback.unread")}
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="pe-[var(--card-spacing)]">
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={!canOpenDetails}
                          onClick={() => setSelectedID(ticket.id)}
                        >
                          {t("pages.feedback.view")}
                        </Button>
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
                        <div role="alert" className="space-y-2">
                          <p>
                            {t("pages.feedback.loadError")}: {error}
                          </p>
                          <Button
                            variant="outline"
                            className="text-foreground"
                            onClick={refresh}
                          >
                            {t("pages.feedback.retry")}
                          </Button>
                        </div>
                      ) : (
                        t("pages.feedback.empty")
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          <TablePagination
            page={page}
            pageSize={pageSize}
            itemCount={rows.length}
            total={total}
            loading={loading}
            error={Boolean(error)}
            onPageSizeChange={setPageSize}
            onPrevious={() => setPage(Math.max(1, page - 1))}
            onNext={() => setPage(Math.min(pages, page + 1))}
          />
        </CardContent>
      </Card>

      <Dialog
        open={canOpenDetails && selectedID !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedID(null)
        }}
      >
        {canOpenDetails && selectedID && (
          <DialogContent
            className="max-h-[90vh] overflow-y-auto sm:max-w-5xl"
            closeLabel={t("common.close")}
          >
            <DialogHeader>
              <DialogTitle>{t("pages.feedback.detail")}</DialogTitle>
            </DialogHeader>
            <FeedbackDetails
              key={selectedID}
              id={selectedID}
              onOpened={handleOpened}
              onUpdated={refresh}
            />
          </DialogContent>
        )}
      </Dialog>
    </section>
  )
}

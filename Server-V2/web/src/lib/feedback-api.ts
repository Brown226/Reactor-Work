import { ApiError, api } from "@/lib/api"

const ADMIN_FEEDBACK_API = "/api/admin/v1/feedback/tickets"

export const FEEDBACK_STATUSES = [
  "已提交",
  "信息不足",
  "已采纳",
  "答复关闭",
  "已归档",
  "已拒绝",
  "开发中",
  "已解决",
  "已上线",
] as const

export const FEEDBACK_TYPES = ["bug", "usage", "feature", "performance"] as const

export const FEEDBACK_SEVERITIES = ["P1-高", "P2-中", "P3-低"] as const

export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number]
export type FeedbackType = (typeof FEEDBACK_TYPES)[number]
export type FeedbackSeverity = (typeof FEEDBACK_SEVERITIES)[number]
export type FeedbackAttachmentKind = "log" | "image" | "other"

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asText(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback
}

function asNullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null
}

function asBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === "true" || value === "1"
}

function asNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function asStatus(value: unknown): FeedbackStatus | string {
  const text = asText(value)
  return text || "已提交"
}

function asType(value: unknown): FeedbackType | string {
  const text = asText(value)
  return text || "usage"
}

function asSeverity(value: unknown): FeedbackSeverity | null {
  return FEEDBACK_SEVERITIES.includes(value as FeedbackSeverity)
    ? (value as FeedbackSeverity)
    : null
}

function asMessageId(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  return ""
}

function asAttachmentKind(value: unknown): FeedbackAttachmentKind {
  return value === "log" || value === "image" || value === "other"
    ? value
    : "other"
}

export type FeedbackTicketSummary = {
  id: string
  title: string
  type: FeedbackType | string
  severity: FeedbackSeverity | null
  module: string | null
  status: FeedbackStatus | string
  unread: boolean
  reporter_display: string | null
  reporter_uid: string | null
  reporter_dept: string | null
  device_mid: string | null
  assignee_id: string | null
  assignee_display: string | null
  last_user_activity_at: string | null
  created_at: string
  updated_at: string
}

export type FeedbackMessage = {
  id: string
  message_id: string
  sender_type: string
  author_user_id: string | null
  author_display_name: string | null
  body: string
  is_staff: boolean
  created_at: string
}

export type FeedbackEvent = {
  id: number
  type: string
  summary: string
  actor_display_name: string | null
  payload: unknown
  created_at: string
}

export type FeedbackAttachment = {
  attachment_id: string
  ticket_id: string
  file_name: string
  kind: FeedbackAttachmentKind
  size: number
  content_type: string | null
  sha256: string | null
  download_url: string | null
  created_at: string
}

export type FeedbackTicketDetail = FeedbackTicketSummary & {
  description: string
  contact: string | null
  environment: unknown
  locale: string | null
  source: string | null
  messages: FeedbackMessage[]
  events: FeedbackEvent[]
  attachments: FeedbackAttachment[]
}

export type FeedbackTicketList = {
  tickets: FeedbackTicketSummary[]
  total: number
  limit: number
  offset: number
  statuses: FeedbackStatus[]
  types: FeedbackType[]
}

export type FeedbackTicketQuery = {
  status?: string
  type?: string
  severity?: string
  q?: string
  unread?: boolean
  limit?: number
  offset?: number
  signal?: AbortSignal
}

function normalizeSummary(raw: unknown): FeedbackTicketSummary {
  const item = isRecord(raw) ? raw : {}
  return {
    id: asText(item.id),
    title: asText(item.title),
    type: asType(item.type),
    severity: asSeverity(item.severity),
    module: asNullableText(item.module),
    status: asStatus(item.status),
    unread: asBoolean(item.unread),
    reporter_display: asNullableText(item.reporter_display),
    reporter_uid: asNullableText(item.reporter_uid),
    reporter_dept: asNullableText(item.reporter_dept),
    device_mid: asNullableText(item.device_mid),
    assignee_id: asNullableText(item.assignee_id),
    assignee_display: asNullableText(item.assignee_display),
    last_user_activity_at: asNullableText(item.last_user_activity_at),
    created_at: asText(item.created_at),
    updated_at: asText(item.updated_at),
  }
}

function normalizeMessage(raw: unknown): FeedbackMessage {
  const item = isRecord(raw) ? raw : {}
  const senderType = asText(item.sender_type)
  return {
    id: asMessageId(item.id) || asText(item.message_id),
    message_id: asText(item.message_id),
    sender_type: senderType,
    author_user_id: asNullableText(item.author_user_id),
    author_display_name: asNullableText(item.author_display_name),
    body: asText(item.body),
    is_staff:
      asBoolean(item.is_staff) ||
      senderType === "staff" ||
      senderType === "admin",
    created_at: asText(item.created_at),
  }
}

function normalizeEvent(raw: unknown): FeedbackEvent {
  const item = isRecord(raw) ? raw : {}
  return {
    id: asNumber(item.id),
    type: asText(item.type),
    summary: asText(item.summary),
    actor_display_name: asNullableText(item.actor_display_name),
    payload: item.payload,
    created_at: asText(item.created_at),
  }
}

function normalizeAttachment(raw: unknown): FeedbackAttachment {
  const item = isRecord(raw) ? raw : {}
  return {
    attachment_id: asText(item.attachment_id),
    ticket_id: asText(item.ticket_id),
    file_name: asText(item.file_name),
    kind: asAttachmentKind(item.kind),
    size: asNumber(item.size),
    content_type: asNullableText(item.content_type),
    sha256: asNullableText(item.sha256),
    download_url: asNullableText(item.download_url),
    created_at: asText(item.created_at),
  }
}

function normalizeDetail(raw: unknown): FeedbackTicketDetail {
  const item = isRecord(raw) ? raw : {}
  return {
    ...normalizeSummary(item),
    description: asText(item.description),
    contact: asNullableText(item.contact),
    environment: item.environment,
    locale: asNullableText(item.locale),
    source: asNullableText(item.source),
    messages: asArray(item.messages).map(normalizeMessage),
    events: asArray(item.events).map(normalizeEvent),
    attachments: asArray(item.attachments).map(normalizeAttachment),
  }
}

function normalizeList(raw: unknown): FeedbackTicketList {
  const root = isRecord(raw) ? raw : {}
  const statuses = asArray(root.statuses).flatMap((value) => {
    const text = asText(value)
    return text ? [text as FeedbackStatus] : []
  })
  const types = asArray(root.types).flatMap((value) => {
    const text = asText(value)
    return text ? [text as FeedbackType] : []
  })
  return {
    tickets: asArray(root.tickets).map(normalizeSummary),
    total: asNumber(root.total),
    limit: asNumber(root.limit, 50),
    offset: asNumber(root.offset),
    statuses: statuses.length ? statuses : [...FEEDBACK_STATUSES],
    types: types.length ? types : [...FEEDBACK_TYPES],
  }
}

export function feedbackAttachmentDownloadPath(
  ticketID: string,
  attachmentID: string
) {
  return `${ADMIN_FEEDBACK_API}/${encodeURIComponent(ticketID)}/attachments/${encodeURIComponent(attachmentID)}/download`
}

export async function listFeedbackTickets(
  query: FeedbackTicketQuery = {}
): Promise<FeedbackTicketList> {
  const params = new URLSearchParams({
    limit: String(query.limit ?? 50),
    offset: String(query.offset ?? 1),
  })
  if (query.status) params.set("status", query.status)
  if (query.type) params.set("type", query.type)
  if (query.severity) params.set("severity", query.severity)
  if (query.q?.trim()) params.set("q", query.q.trim())
  if (query.unread) params.set("unread", "1")
  const raw = await api<unknown>(`${ADMIN_FEEDBACK_API}?${params}`, {
    signal: query.signal,
  })
  return normalizeList(raw)
}

export async function getFeedbackTicket(
  id: string,
  signal?: AbortSignal
): Promise<FeedbackTicketDetail> {
  const raw = await api<unknown>(
    `${ADMIN_FEEDBACK_API}/${encodeURIComponent(id)}`,
    { signal }
  )
  const root = isRecord(raw) ? raw : {}
  return normalizeDetail(root.ticket)
}

export type FeedbackTicketPatch = {
  status?: string
  severity?: FeedbackSeverity | null
  assignee_id?: string | null
  assignee_display?: string | null
}

export async function patchFeedbackTicket(
  id: string,
  patch: FeedbackTicketPatch
): Promise<FeedbackTicketSummary> {
  const raw = await api<unknown>(
    `${ADMIN_FEEDBACK_API}/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    }
  )
  const root = isRecord(raw) ? raw : {}
  return normalizeSummary(root.ticket)
}

export async function appendFeedbackMessage(
  id: string,
  body: string
): Promise<FeedbackMessage> {
  const raw = await api<unknown>(
    `${ADMIN_FEEDBACK_API}/${encodeURIComponent(id)}/messages`,
    {
      method: "POST",
      body: JSON.stringify({ body }),
    }
  )
  const root = isRecord(raw) ? raw : {}
  return normalizeMessage(root.message)
}

export async function fetchFeedbackAttachment(
  ticketID: string,
  attachmentID: string,
  signal?: AbortSignal
): Promise<Blob> {
  const response = await fetch(
    feedbackAttachmentDownloadPath(ticketID, attachmentID),
    {
      credentials: "include",
      signal,
    }
  )
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: { message?: string }
      msg?: string
    } | null
    throw new ApiError(
      response.status,
      payload?.error?.message ?? payload?.msg ?? "附件下载失败",
      payload?.error
    )
  }
  return response.blob()
}

import { api } from "@/lib/api"

const ADMIN_API = "/api/admin/v1"

export type NoticeLevel = "info" | "warning" | "critical"
export type NoticeDisplay = "banner" | "dialog"
export type NoticeAudience = "all" | "desktop" | "web"

export const NOTICE_LEVELS: readonly NoticeLevel[] = [
  "info",
  "warning",
  "critical",
]
export const NOTICE_DISPLAYS: readonly NoticeDisplay[] = ["banner", "dialog"]
export const NOTICE_AUDIENCES: readonly NoticeAudience[] = [
  "all",
  "desktop",
  "web",
]

export interface AdminNotice {
  id: number
  titleZh: string
  titleEn: string | null
  bodyZh: string
  bodyEn: string | null
  level: NoticeLevel
  display: NoticeDisplay
  audience: NoticeAudience
  published: boolean
  startsAt: string | null
  endsAt: string | null
  createdBy: string | null
  updatedBy: string | null
  createdAt: string
  updatedAt: string
}

export interface NoticeListParams {
  page: number
  pageSize: number
  published?: boolean
}

export interface NoticeListResult {
  notices: AdminNotice[]
  total: number
  page: number
  pageSize: number
}

export interface NoticeInput {
  titleZh: string
  titleEn: string | null
  bodyZh: string
  bodyEn: string | null
  level: NoticeLevel
  display: NoticeDisplay
  audience: NoticeAudience
  published: boolean
  startsAt: string | null
  endsAt: string | null
}

export type NoticePatch = Partial<NoticeInput>

export async function listNotices(
  params: NoticeListParams
): Promise<NoticeListResult> {
  const query = new URLSearchParams({
    page: String(params.page),
    pageSize: String(params.pageSize),
  })
  if (params.published !== undefined) {
    query.set("published", String(params.published))
  }
  return api<NoticeListResult>(`${ADMIN_API}/notices?${query.toString()}`)
}

export async function createNotice(input: NoticeInput): Promise<AdminNotice> {
  return api<AdminNotice>(`${ADMIN_API}/notices`, {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export async function updateNotice(
  id: number,
  patch: NoticePatch
): Promise<AdminNotice> {
  return api<AdminNotice>(`${ADMIN_API}/notices/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export async function deleteNotice(id: number): Promise<void> {
  await api<{ deleted: boolean }>(`${ADMIN_API}/notices/${id}`, {
    method: "DELETE",
  })
}
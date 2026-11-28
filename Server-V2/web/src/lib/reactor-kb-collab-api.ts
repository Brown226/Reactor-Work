import { api } from "@/lib/api"

const ADMIN_API = "/api/admin/v1"

export type KbCollabUser = {
  id: string
  name: string
  email: string
}

export type KbPublication = {
  kb_id: string
  kb_name?: string
  owner?: KbCollabUser
  is_public: boolean
  visibility: string
  review_status: string
  pending_action?: string
  submitted_at?: string
  reviewed_by?: KbCollabUser
  reviewed_at?: string
  review_comment?: string
  published_at?: string
}

export type KbJoinApplication = {
  id: string
  kb_id: string
  kb_name: string
  user_id: string
  user_name: string
  user_email: string
  reason: string
  status: string
  review_comment?: string
  reviewed_by_user_id?: string
  reviewed_by_name?: string
  reviewed_at?: string
  created_at: string
}

function queryString(params: Record<string, unknown>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue
    query.set(key, String(value))
  }
  const text = query.toString()
  return text ? `?${text}` : ""
}

export async function listPublicationReviews(): Promise<{
  items: KbPublication[]
  total: number
}> {
  return api<{ items: KbPublication[]; total: number }>(
    `${ADMIN_API}/kb/square/reviews`
  )
}

export async function reviewPublication(
  kbId: string,
  approve: boolean,
  reason: string
): Promise<unknown> {
  return api<unknown>(`${ADMIN_API}/kb/square/review`, {
    method: "POST",
    body: JSON.stringify({ kb_id: kbId, approve, reason }),
  })
}

export async function listKbApplications(query: {
  status?: string
  kbId?: string
  userId?: string
  page?: number
  pageSize?: number
} = {}): Promise<{
  items: KbJoinApplication[]
  total: number
  page: number
  page_size: number
}> {
  return api(
    `${ADMIN_API}/kb/applications${queryString({
      status: query.status,
      kb_id: query.kbId,
      user_id: query.userId,
      page: query.page,
      page_size: query.pageSize,
    })}`
  )
}

export async function reviewKbApplication(
  id: string,
  approve: boolean,
  reason: string
): Promise<unknown> {
  return api<unknown>(
    `${ADMIN_API}/kb/applications/${encodeURIComponent(id)}/${
      approve ? "approve" : "reject"
    }`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    }
  )
}

import { api } from "@/lib/api"

export type CreditRequestStatus = "pending" | "approved" | "rejected"

export type CreditRequest = {
  id: string
  user_id: string
  user_name: string
  user_email: string
  amount: string
  reason: string
  status: CreditRequestStatus
  requested_at: string
  reviewed_by_user_id: string | null
  reviewed_by_name: string | null
  reviewed_at: string | null
  review_note: string | null
}

type CreditRequestPage = {
  items: CreditRequest[]
  total: number
}

function query(params: { status?: string; page: number; pageSize: number }) {
  const search = new URLSearchParams()
  if (params.status) search.set("status", params.status)
  search.set("page", String(params.page))
  search.set("page_size", String(params.pageSize))
  return search.toString()
}

export function listCreditRequests(params: {
  status?: string
  page: number
  pageSize: number
}) {
  return api<CreditRequestPage>(
    `/api/admin/v1/billing/credit-requests?${query(params)}`
  )
}

export function approveCreditRequest(id: string, note: string) {
  return api<CreditRequest>(
    `/api/admin/v1/billing/credit-requests/${encodeURIComponent(id)}/approve`,
    { method: "POST", body: JSON.stringify({ note }) }
  )
}

export function rejectCreditRequest(id: string, note: string) {
  return api<CreditRequest>(
    `/api/admin/v1/billing/credit-requests/${encodeURIComponent(id)}/reject`,
    { method: "POST", body: JSON.stringify({ note }) }
  )
}

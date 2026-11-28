import { api } from "@/lib/api"

const ADMIN_API = "/api/admin/v1"

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function first(source: UnknownRecord, ...keys: string[]): unknown {
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) return source[key]
  }
  return undefined
}

function firstAcross(
  sources: readonly UnknownRecord[],
  ...keys: string[]
): unknown {
  for (const source of sources) {
    const value = first(source, ...keys)
    if (value !== undefined) return value
  }
  return undefined
}

function asText(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback
}

function asNullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null
}

function asId(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  return ""
}

function asNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function asBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value
  if (typeof value === "number") return value !== 0
  if (typeof value === "string") {
    if (value === "true" || value === "1") return true
    if (value === "false" || value === "0") return false
  }
  return fallback
}

function asStringArray(value: unknown): string[] {
  const entries = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : []
  return entries.flatMap((entry) => {
    if (typeof entry === "string") {
      const text = entry.trim()
      return text ? [text] : []
    }
    if (isRecord(entry)) {
      const id = asId(first(entry, "id", "skillId", "skill_id"))
      return id ? [id] : []
    }
    return []
  })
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

function unwrapRecord(raw: unknown, ...keys: string[]): UnknownRecord {
  const root = isRecord(raw) ? raw : {}
  const candidates: UnknownRecord[] = [root]
  if (isRecord(root.data)) candidates.push(root.data)
  for (const candidate of [...candidates]) {
    for (const key of keys) {
      if (isRecord(candidate[key])) return candidate[key]
    }
  }
  return isRecord(root.data) ? root.data : root
}

export type Paginated<T> = {
  items: T[]
  total: number
  page: number
  pageSize: number
}

function normalizePaginated<T>(
  raw: unknown,
  listKeys: readonly string[],
  normalizeItem: (value: unknown) => T
): Paginated<T> {
  const containers: UnknownRecord[] = []
  const addContainer = (value: unknown) => {
    if (isRecord(value) && !containers.includes(value)) containers.push(value)
  }

  addContainer(raw)
  if (isRecord(raw)) {
    addContainer(raw.data)
    for (const key of listKeys) addContainer(raw[key])
    if (isRecord(raw.data)) {
      for (const key of listKeys) addContainer(raw.data[key])
    }
  }

  let source: unknown
  for (const container of containers) {
    for (const key of [...listKeys, "items"]) {
      if (Array.isArray(container[key])) {
        source = container[key]
        break
      }
    }
    if (source) break
  }
  if (!source && Array.isArray(raw)) source = raw

  const items = (Array.isArray(source) ? source : []).map(normalizeItem)
  return {
    items,
    total: asNumber(
      firstAcross(containers, "total", "totalCount", "total_count", "count"),
      items.length
    ),
    page: asNumber(firstAcross(containers, "page"), 1),
    pageSize: asNumber(
      firstAcross(containers, "pageSize", "page_size"),
      items.length || 20
    ),
  }
}

function normalizeList<T>(
  raw: unknown,
  listKeys: readonly string[],
  normalizeItem: (value: unknown) => T
): T[] {
  return normalizePaginated(raw, listKeys, normalizeItem).items
}

export type SkillBundle = {
  id: string
  name: string
  description: string | null
  enabled: boolean
  skillIds: string[]
  skillCount: number
  createdAt: string | null
  updatedAt: string | null
}

export type SkillBundleInput = {
  name: string
  description?: string | null
  enabled?: boolean
}

export type SkillBundleQuery = {
  page?: number
  pageSize?: number
  search?: string
}

function normalizeBundle(raw: unknown): SkillBundle {
  const item = unwrapRecord(raw, "bundle", "data")
  const skillIds = asStringArray(first(item, "skillIds", "skill_ids", "skills"))
  return {
    id: asId(first(item, "id", "bundleId", "bundle_id")),
    name: asText(first(item, "name")),
    description: asNullableText(first(item, "description")),
    enabled: asBoolean(first(item, "enabled"), true),
    skillIds,
    skillCount: asNumber(
      first(item, "skillCount", "skill_count"),
      skillIds.length
    ),
    createdAt: asNullableText(first(item, "createdAt", "created_at")),
    updatedAt: asNullableText(first(item, "updatedAt", "updated_at")),
  }
}

function bundlePayload(input: Partial<SkillBundleInput>): UnknownRecord {
  const payload: UnknownRecord = {}
  if (input.name !== undefined) payload.name = input.name
  if (input.description !== undefined) payload.description = input.description
  if (input.enabled !== undefined) payload.enabled = input.enabled
  return payload
}

export async function listBundles(
  query: SkillBundleQuery = {}
): Promise<Paginated<SkillBundle>> {
  const raw = await api<unknown>(
    `${ADMIN_API}/bundles${queryString({
      page: query.page,
      pageSize: query.pageSize,
      search: query.search,
    })}`
  )
  return normalizePaginated(raw, ["bundles"], normalizeBundle)
}

export async function getBundle(id: string): Promise<SkillBundle | null> {
  const raw = await api<unknown>(
    `${ADMIN_API}/bundles/${encodeURIComponent(id)}`
  )
  if (raw === undefined || raw === null) return null
  return normalizeBundle(raw)
}

export async function createBundle(
  input: SkillBundleInput
): Promise<SkillBundle | null> {
  const raw = await api<unknown>(`${ADMIN_API}/bundles`, {
    method: "POST",
    body: JSON.stringify(bundlePayload(input)),
  })
  if (raw === undefined || raw === null) return null
  return normalizeBundle(raw)
}

export async function updateBundle(
  id: string,
  input: Partial<SkillBundleInput>
): Promise<SkillBundle | null> {
  const raw = await api<unknown>(
    `${ADMIN_API}/bundles/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(bundlePayload(input)),
    }
  )
  if (raw === undefined || raw === null) return null
  return normalizeBundle(raw)
}

export function deleteBundle(id: string): Promise<unknown> {
  return api<unknown>(`${ADMIN_API}/bundles/${encodeURIComponent(id)}`, {
    method: "DELETE",
  })
}

export function putBundleItems(
  id: string,
  skillIds: string[]
): Promise<unknown> {
  return api<unknown>(`${ADMIN_API}/bundles/${encodeURIComponent(id)}/items`, {
    method: "PUT",
    body: JSON.stringify({ skill_ids: skillIds }),
  })
}

export type FeedbackMessageRole = "user" | "admin"

export type FeedbackMessage = {
  id: string
  feedbackId: string
  authorUserId: string
  authorRole: FeedbackMessageRole
  body: string
  createdAt: string | null
}

function normalizeFeedbackMessage(raw: unknown): FeedbackMessage {
  const item = unwrapRecord(raw, "message", "data")
  return {
    id: asId(first(item, "id", "messageId", "message_id")),
    feedbackId: asId(first(item, "feedbackId", "feedback_id")),
    authorUserId: asId(
      first(item, "authorUserId", "author_user_id", "userId", "user_id")
    ),
    authorRole:
      first(item, "authorRole", "author_role") === "admin" ? "admin" : "user",
    body: asText(first(item, "body", "content")),
    createdAt: asNullableText(first(item, "createdAt", "created_at")),
  }
}

export async function listFeedbackMessages(
  feedbackId: string
): Promise<FeedbackMessage[]> {
  const raw = await api<unknown>(
    `${ADMIN_API}/feedback/${encodeURIComponent(feedbackId)}/messages`
  )
  return normalizeList(raw, ["messages"], normalizeFeedbackMessage).sort(
    (left, right) =>
      (left.createdAt ? Date.parse(left.createdAt) : 0) -
      (right.createdAt ? Date.parse(right.createdAt) : 0)
  )
}

export async function postFeedbackMessage(
  feedbackId: string,
  body: string
): Promise<FeedbackMessage | null> {
  const raw = await api<unknown>(
    `${ADMIN_API}/feedback/${encodeURIComponent(feedbackId)}/messages`,
    {
      method: "POST",
      body: JSON.stringify({ body }),
    }
  )
  if (raw === undefined || raw === null) return null
  return normalizeFeedbackMessage(raw)
}

export type QuotaAlertScopeType = "all" | "group" | "user"

export type QuotaAlertRule = {
  id: string
  scopeType: QuotaAlertScopeType
  scopeId: string | null
  thresholdPercent: number
  enabled: boolean
  createdAt: string | null
  updatedAt: string | null
}

export type QuotaAlertRuleInput = {
  scopeType: QuotaAlertScopeType
  scopeId?: string | null
  thresholdPercent: number
  enabled: boolean
}

export type QuotaAlertRuleQuery = {
  page?: number
  pageSize?: number
}

function normalizeQuotaScopeType(value: unknown): QuotaAlertScopeType {
  return value === "group" || value === "user" ? value : "all"
}

function normalizeQuotaAlertRule(raw: unknown): QuotaAlertRule {
  const item = unwrapRecord(raw, "rule", "quotaAlertRule", "data")
  return {
    id: asId(first(item, "id", "ruleId", "rule_id")),
    scopeType: normalizeQuotaScopeType(first(item, "scopeType", "scope_type")),
    scopeId: asNullableText(first(item, "scopeId", "scope_id")),
    thresholdPercent: asNumber(
      first(item, "thresholdPercent", "threshold_percent")
    ),
    enabled: asBoolean(first(item, "enabled"), true),
    createdAt: asNullableText(first(item, "createdAt", "created_at")),
    updatedAt: asNullableText(first(item, "updatedAt", "updated_at")),
  }
}

function quotaAlertRulePayload(
  input: Partial<QuotaAlertRuleInput>
): UnknownRecord {
  const payload: UnknownRecord = {}
  if (input.scopeType !== undefined) payload.scopeType = input.scopeType
  if (input.scopeId !== undefined) payload.scopeId = input.scopeId
  if (input.thresholdPercent !== undefined)
    payload.thresholdPercent = input.thresholdPercent
  if (input.enabled !== undefined) payload.enabled = input.enabled
  return payload
}

export async function listQuotaAlertRules(
  query: QuotaAlertRuleQuery = {}
): Promise<Paginated<QuotaAlertRule>> {
  const raw = await api<unknown>(
    `${ADMIN_API}/quota-alert-rules${queryString({
      page: query.page,
      pageSize: query.pageSize,
    })}`
  )
  return normalizePaginated(
    raw,
    ["rules", "quotaAlertRules"],
    normalizeQuotaAlertRule
  )
}

export async function createQuotaAlertRule(
  input: QuotaAlertRuleInput
): Promise<QuotaAlertRule | null> {
  const raw = await api<unknown>(`${ADMIN_API}/quota-alert-rules`, {
    method: "POST",
    body: JSON.stringify(quotaAlertRulePayload(input)),
  })
  if (raw === undefined || raw === null) return null
  return normalizeQuotaAlertRule(raw)
}

export async function updateQuotaAlertRule(
  id: string,
  input: Partial<QuotaAlertRuleInput>
): Promise<QuotaAlertRule | null> {
  const raw = await api<unknown>(
    `${ADMIN_API}/quota-alert-rules/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(quotaAlertRulePayload(input)),
    }
  )
  if (raw === undefined || raw === null) return null
  return normalizeQuotaAlertRule(raw)
}

export function deleteQuotaAlertRule(id: string): Promise<unknown> {
  return api<unknown>(
    `${ADMIN_API}/quota-alert-rules/${encodeURIComponent(id)}`,
    { method: "DELETE" }
  )
}

export type QuotaAlert = {
  id: string
  ruleId: string
  userId: string
  periodStart: string | null
  thresholdPercent: number
  percent: number
  quota: number
  balance: number
  createdAt: string | null
  acknowledgedAt: string | null
}

export type QuotaAlertQuery = {
  page?: number
  pageSize?: number
}

function normalizeQuotaAlert(raw: unknown): QuotaAlert {
  const item = unwrapRecord(raw, "alert", "quotaAlert", "data")
  return {
    id: asId(first(item, "id", "alertId", "alert_id")),
    ruleId: asId(first(item, "ruleId", "rule_id")),
    userId: asId(first(item, "userId", "user_id")),
    periodStart: asNullableText(first(item, "periodStart", "period_start")),
    thresholdPercent: asNumber(
      first(item, "thresholdPercent", "threshold_percent")
    ),
    percent: asNumber(first(item, "percent")),
    quota: asNumber(first(item, "quota")),
    balance: asNumber(first(item, "balance")),
    createdAt: asNullableText(first(item, "createdAt", "created_at")),
    acknowledgedAt: asNullableText(
      first(item, "acknowledgedAt", "acknowledged_at")
    ),
  }
}

export async function listQuotaAlerts(
  query: QuotaAlertQuery = {}
): Promise<Paginated<QuotaAlert>> {
  const raw = await api<unknown>(
    `${ADMIN_API}/quota-alerts${queryString({
      page: query.page,
      pageSize: query.pageSize,
    })}`
  )
  return normalizePaginated(raw, ["alerts", "quotaAlerts"], normalizeQuotaAlert)
}

export async function ackQuotaAlert(id: string): Promise<QuotaAlert | null> {
  const raw = await api<unknown>(
    `${ADMIN_API}/quota-alerts/${encodeURIComponent(id)}/ack`,
    { method: "POST" }
  )
  if (raw === undefined || raw === null) return null
  return normalizeQuotaAlert(raw)
}

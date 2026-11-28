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

function asNullableNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null
  const parsed = typeof value === "number" ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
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
  if (Array.isArray(value)) {
    return value
      .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
      .filter(Boolean)
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
  }
  return []
}

function asNumberArray(value: unknown): number[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : []
  return values
    .map((entry) => asNullableNumber(entry))
    .filter((entry): entry is number => entry !== null)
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
  if (!isRecord(raw)) return {}
  let current: UnknownRecord = raw
  for (let depth = 0; depth < 2; depth += 1) {
    const nested = keys
      .map((key) => current[key])
      .find((value): value is UnknownRecord => isRecord(value))
    if (!nested) break
    current = nested
  }
  return current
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
  const root = isRecord(raw) ? raw : {}
  const data = isRecord(root.data) ? root.data : null
  const containers = data ? [data, root] : [root]
  let source: unknown
  for (const container of containers) {
    for (const key of listKeys) {
      if (Array.isArray(container[key])) {
        source = container[key]
        break
      }
    }
    if (source) break
  }
  if (!source && Array.isArray(raw)) source = raw
  const rawItems = Array.isArray(source) ? source : []
  const items = rawItems.map(normalizeItem)
  return {
    items,
    total: asNumber(
      firstAcross(containers, "total", "totalCount", "total_count"),
      items.length
    ),
    page: asNumber(firstAcross(containers, "page"), 1),
    pageSize: asNumber(
      firstAcross(containers, "pageSize", "page_size"),
      items.length || 20
    ),
  }
}

export type AppRelease = {
  id: string
  platform: string
  channel: string
  version: string
  releaseName: string
  releaseNotesZh: string
  releaseNotesEn: string
  rolloutPercent: number
  published: boolean
  fileName: string | null
  sizeBytes: number | null
  hasArtifact: boolean
  downloadPath: string | null
  releaseDate: string | null
  createdAt: string | null
  updatedAt: string | null
}

export type CreateReleaseInput = {
  platform: string
  channel: string
  version: string
  releaseName?: string
  releaseNotesZh?: string
  releaseNotesEn?: string
  rolloutPercent?: number
  published?: boolean
}

export type UpdateReleaseInput = Partial<CreateReleaseInput>

export type ReleaseListQuery = {
  page?: number
  pageSize?: number
  platform?: string
  channel?: string
}

function normalizeRelease(raw: unknown): AppRelease {
  const item = unwrapRecord(raw, "release", "data")
  const fileName = asNullableText(first(item, "fileName", "file_name"))
  return {
    id: asId(first(item, "id", "releaseId", "release_id")),
    platform: asText(first(item, "platform")),
    channel: asText(first(item, "channel")),
    version: asText(first(item, "version")),
    releaseName: asText(first(item, "releaseName", "release_name", "name")),
    releaseNotesZh: asText(
      first(item, "releaseNotesZh", "release_notes_zh", "releaseNotes")
    ),
    releaseNotesEn: asText(first(item, "releaseNotesEn", "release_notes_en")),
    rolloutPercent: Math.min(
      100,
      Math.max(
        0,
        asNumber(first(item, "rolloutPercent", "rollout_percent"), 100)
      )
    ),
    published: asBoolean(first(item, "published")),
    fileName,
    sizeBytes: asNullableNumber(first(item, "sizeBytes", "size_bytes", "size")),
    hasArtifact: asBoolean(
      first(item, "hasArtifact", "has_artifact"),
      Boolean(fileName)
    ),
    downloadPath: asNullableText(first(item, "downloadPath", "download_path")),
    releaseDate: asNullableText(
      first(item, "releaseDate", "release_date", "publishedAt", "published_at")
    ),
    createdAt: asNullableText(first(item, "createdAt", "created_at")),
    updatedAt: asNullableText(first(item, "updatedAt", "updated_at")),
  }
}

function releasePayload(input: UpdateReleaseInput): UnknownRecord {
  const payload: UnknownRecord = {}
  if (input.platform !== undefined) payload.platform = input.platform
  if (input.channel !== undefined) payload.channel = input.channel
  if (input.version !== undefined) payload.version = input.version
  if (input.releaseName !== undefined) payload.releaseName = input.releaseName
  if (input.releaseNotesZh !== undefined)
    payload.releaseNotesZh = input.releaseNotesZh
  if (input.releaseNotesEn !== undefined)
    payload.releaseNotesEn = input.releaseNotesEn
  if (input.rolloutPercent !== undefined)
    payload.rolloutPercent = input.rolloutPercent
  if (input.published !== undefined) payload.published = input.published
  return payload
}

export async function listReleases(
  query: ReleaseListQuery = {}
): Promise<Paginated<AppRelease>> {
  const raw = await api<unknown>(
    `${ADMIN_API}/updates/releases${queryString({
      page: query.page,
      pageSize: query.pageSize,
      platform: query.platform,
      channel: query.channel,
    })}`
  )
  return normalizePaginated(
    raw,
    ["items", "releases", "data"],
    normalizeRelease
  )
}

export async function createRelease(
  input: CreateReleaseInput
): Promise<AppRelease> {
  const raw = await api<unknown>(`${ADMIN_API}/updates/releases`, {
    method: "POST",
    body: JSON.stringify(releasePayload(input)),
  })
  return normalizeRelease(raw)
}

export async function updateRelease(
  id: string,
  input: UpdateReleaseInput
): Promise<AppRelease> {
  const raw = await api<unknown>(
    `${ADMIN_API}/updates/releases/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(releasePayload(input)),
    }
  )
  return normalizeRelease(raw)
}

export function deleteRelease(id: string): Promise<unknown> {
  return api<unknown>(
    `${ADMIN_API}/updates/releases/${encodeURIComponent(id)}`,
    { method: "DELETE" }
  )
}

export async function uploadReleaseFile(
  id: string,
  file: File
): Promise<AppRelease | null> {
  const raw = await api<unknown>(
    `${ADMIN_API}/updates/releases/${encodeURIComponent(id)}/file`,
    {
      method: "PUT",
      body: file,
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "X-File-Name": file.name,
      },
    }
  )
  if (raw === undefined || raw === null) return null
  return normalizeRelease(raw)
}

export const DESKTOP_APPROVAL_MODES = ["plan", "build", "edit", "yolo"] as const

export type DesktopApprovalMode = (typeof DESKTOP_APPROVAL_MODES)[number]

const LEGACY_APPROVAL_MODES: Record<string, DesktopApprovalMode> = {
  readonly: "plan",
  strict: "edit",
  balanced: "build",
  trust: "yolo",
}

function normalizeApprovalMode(value: unknown): DesktopApprovalMode {
  if (typeof value !== "string") return "build"
  const normalized = value.trim().toLowerCase()
  if ((DESKTOP_APPROVAL_MODES as readonly string[]).includes(normalized)) {
    return normalized as DesktopApprovalMode
  }
  return LEGACY_APPROVAL_MODES[normalized] ?? "build"
}

export type DesktopPolicyQuota = {
  monthlyTokenLimit: number | null
  alertThresholds: number[]
}

export type DesktopPolicy = {
  defaultApprovalMode: DesktopApprovalMode
  commandBlacklist: string[]
  egressAllowlist: string[]
  quota: DesktopPolicyQuota
  productDocsUrl: string | null
  allowedInterfaceModes: string[]
  updatedAt: string | null
  updatedBy: string | null
  policyVersion: string | null
}

export type DesktopPolicyInput = Pick<
  DesktopPolicy,
  | "defaultApprovalMode"
  | "commandBlacklist"
  | "egressAllowlist"
  | "quota"
  | "productDocsUrl"
>

function normalizeDesktopPolicy(raw: unknown): DesktopPolicy {
  const envelope = unwrapRecord(raw, "data")
  const policy = isRecord(first(envelope, "policy"))
    ? (first(envelope, "policy") as UnknownRecord)
    : envelope
  const quota = isRecord(first(policy, "quota"))
    ? (first(policy, "quota") as UnknownRecord)
    : {}
  const sources = [policy, envelope]
  return {
    defaultApprovalMode: normalizeApprovalMode(
      firstAcross(sources, "defaultApprovalMode", "default_approval_mode")
    ),
    commandBlacklist: asStringArray(
      firstAcross(sources, "commandBlacklist", "command_blacklist")
    ),
    egressAllowlist: asStringArray(
      firstAcross(sources, "egressAllowlist", "egress_allowlist")
    ),
    quota: {
      monthlyTokenLimit: asNullableNumber(
        firstAcross(
          [quota, policy, envelope],
          "monthlyTokenLimit",
          "monthly_token_limit"
        )
      ),
      alertThresholds: asNumberArray(
        firstAcross(
          [quota, policy, envelope],
          "alertThresholds",
          "alert_thresholds"
        )
      ),
    },
    productDocsUrl: asNullableText(
      firstAcross(sources, "productDocsUrl", "product_docs_url")
    ),
    allowedInterfaceModes: asStringArray(
      firstAcross(sources, "allowedInterfaceModes", "allowed_interface_modes")
    ),
    updatedAt: asNullableText(firstAcross(sources, "updatedAt", "updated_at")),
    updatedBy: asNullableText(firstAcross(sources, "updatedBy", "updated_by")),
    policyVersion: asNullableText(
      firstAcross(sources, "policyVersion", "policy_version")
    ),
  }
}

export async function getDesktopPolicy(): Promise<DesktopPolicy> {
  return normalizeDesktopPolicy(
    await api<unknown>(`${ADMIN_API}/desktop-policy`)
  )
}

export async function putDesktopPolicy(
  input: DesktopPolicyInput
): Promise<DesktopPolicy | null> {
  const raw = await api<unknown>(`${ADMIN_API}/desktop-policy`, {
    method: "PUT",
    body: JSON.stringify({
      defaultApprovalMode: input.defaultApprovalMode,
      commandBlacklist: input.commandBlacklist,
      egressAllowlist: input.egressAllowlist,
      quota: {
        monthlyTokenLimit: input.quota.monthlyTokenLimit,
        alertThresholds: input.quota.alertThresholds,
      },
      productDocsUrl: input.productDocsUrl,
    }),
  })
  if (raw === undefined || raw === null) return null
  return normalizeDesktopPolicy(raw)
}

export type DesktopAuditEvent = {
  id: string
  eventId: string
  uid: string
  sessionId: string | null
  action: string
  toolName: string | null
  target: string | null
  result: string
  approval: string | null
  policyMode: string | null
  model: string | null
  inputTokens: number | null
  outputTokens: number | null
  totalTokens: number | null
  cost: number | null
  occurredAt: string | null
  details: unknown
}

export type DesktopAuditQuery = {
  page?: number
  pageSize?: number
  action?: string
  uid?: string
  from?: string
  to?: string
  stats?: boolean
}

export type DesktopAuditCount = { key: string; count: number }

export type DesktopAuditStats = {
  byAction: DesktopAuditCount[]
  byOutcome: DesktopAuditCount[]
  byUid: DesktopAuditCount[]
}

export type DesktopAuditResult = Paginated<DesktopAuditEvent> & {
  stats?: DesktopAuditStats
}

function normalizeDesktopAuditEvent(raw: unknown): DesktopAuditEvent {
  const item = unwrapRecord(raw, "event", "data")
  const eventId = asId(first(item, "eventId", "event_id"))
  const id = asId(first(item, "id")) || eventId
  return {
    id,
    eventId,
    uid: asId(first(item, "uid", "userUid", "user_uid", "userId", "user_id")),
    sessionId: asNullableText(first(item, "sessionId", "session_id")),
    action: asText(first(item, "action")),
    toolName: asNullableText(first(item, "toolName", "tool_name", "tool")),
    target: asNullableText(first(item, "target")),
    result: asText(first(item, "result", "outcome")),
    approval: asNullableText(
      first(
        item,
        "approval",
        "approvalDecision",
        "approval_decision",
        "approvalMode",
        "approval_mode"
      )
    ),
    policyMode: asNullableText(
      first(item, "policyMode", "policy_mode", "mode")
    ),
    model: asNullableText(first(item, "model", "modelName", "model_name")),
    inputTokens: asNullableNumber(first(item, "inputTokens", "input_tokens")),
    outputTokens: asNullableNumber(
      first(item, "outputTokens", "output_tokens")
    ),
    totalTokens: asNullableNumber(
      first(item, "totalTokens", "total_tokens", "tokens")
    ),
    cost: asNullableNumber(
      first(item, "cost", "costUsd", "cost_usd", "credits")
    ),
    occurredAt: asNullableText(
      first(
        item,
        "ts",
        "occurredAt",
        "occurred_at",
        "createdAt",
        "created_at",
        "timestamp"
      )
    ),
    details: first(item, "details"),
  }
}

export async function listDesktopAudit(
  query: DesktopAuditQuery = {}
): Promise<DesktopAuditResult> {
  const raw = await api<unknown>(
    `${ADMIN_API}/desktop-audit${queryString({
      page: query.page,
      pageSize: query.pageSize,
      action: query.action,
      uid: query.uid,
      from: query.from,
      to: query.to,
      stats: query.stats ? "1" : undefined,
    })}`
  )
  const result = normalizePaginated(
    raw,
    ["items", "events", "data"],
    normalizeDesktopAuditEvent
  )
  return { ...result, stats: normalizeDesktopAuditStats(raw) }
}

function normalizeAuditCounts(raw: unknown): DesktopAuditCount[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((value) => {
    if (!value || typeof value !== "object") return []
    const item = value as Record<string, unknown>
    const key = typeof item.key === "string" ? item.key : ""
    const count = Number(item.count ?? item.n ?? 0)
    if (!key || !Number.isFinite(count)) return []
    return [{ key, count }]
  })
}

function normalizeDesktopAuditStats(raw: unknown): DesktopAuditStats | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const stats = (raw as Record<string, unknown>).stats
  if (!stats || typeof stats !== "object") return undefined
  const value = stats as Record<string, unknown>
  return {
    byAction: normalizeAuditCounts(value.byAction),
    byOutcome: normalizeAuditCounts(value.byOutcome),
    byUid: normalizeAuditCounts(value.byUid),
  }
}

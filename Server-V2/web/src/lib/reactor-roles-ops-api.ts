import { api } from "@/lib/api"

const ADMIN_API = "/api/admin/v1"

export type RoleKey = "admin" | "group_admin" | "user"

export type PermissionPoint = {
  code: string
  legacyCode?: string
  label: string
  group: string
  description: string
  method: string
  path: string
}

export type RolePermissionView = {
  key: RoleKey
  legacyKey: string
  label: string
  scope: string
  description: string
  editable: boolean
  revision: number
  updatedAt: string | null
  updatedBy: string | null
  permissions: string[]
}

export type RolePermissionCatalog = {
  generatedAt: string
  catalogVersion: string
  permissions: PermissionPoint[]
  roles: RolePermissionView[]
}

export function listRolePermissions(): Promise<RolePermissionCatalog> {
  return api<RolePermissionCatalog>(`${ADMIN_API}/role-permissions`)
}

export function updateRolePermissions(
  role: RoleKey,
  permissions: string[],
  expectedRevision?: number
): Promise<RolePermissionCatalog> {
  return api<RolePermissionCatalog>(
    `${ADMIN_API}/role-permissions/${encodeURIComponent(role)}`,
    {
      method: "PUT",
      body: JSON.stringify({
        permissions,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
      }),
    }
  )
}

export type EffectivePermissions = {
  generatedAt: string
  catalogVersion: string
  user: {
    id: string
    role: RoleKey
    legacyRole: string
    scope: string
    roleSource: string
    supervisedGroupCount: number
  }
  permissions: string[]
}

export function getMyPermissions(): Promise<EffectivePermissions> {
  return api<EffectivePermissions>("/api/v1/me/permissions")
}

export type PlatformRange = "24h" | "7d" | "30d"
export type PlatformMetric = "requests" | "tokens" | "active"
export type PlatformInterval = "hour" | "day"
export type PlatformKey = "desktop" | "web" | "untagged"

export type PlatformCoverage = {
  since: string | null
  untaggedRatio: number
}

export type PlatformBucket = {
  activeUsers: number
  logins: number
  requests: number
  tokens: number
  credits: string
  sessions: number
  avgSessionMinutes: number
  successfulCalls: number
  completedCalls: number
  successRate: number
  usageUnknownCalls: number
}

type PlatformEnvelope = {
  generatedAt: string
  range: PlatformRange
  from: string
  to: string
  timeZone: string
  coverage: PlatformCoverage
}

export type PlatformOverview = PlatformEnvelope & {
  approximation: {
    active: boolean
    usagePlatform: string
    presence: string
  }
  desktop: PlatformBucket
  web: PlatformBucket
  untagged: PlatformBucket
  totals: PlatformBucket
}

export type PlatformSeriesPoint = {
  bucket: string
  label: string
  value: number
}

export type PlatformSeries = PlatformEnvelope & {
  metric: PlatformMetric
  interval: PlatformInterval
  desktop: PlatformSeriesPoint[]
  web: PlatformSeriesPoint[]
  untagged: PlatformSeriesPoint[]
}

export type PlatformHeatmapCell = {
  weekday: number
  hour: number
  value: number
}

export type PlatformHeatmap = PlatformEnvelope & {
  desktop: PlatformHeatmapCell[]
  web: PlatformHeatmapCell[]
  untagged: PlatformHeatmapCell[]
}

export type PlatformPresence = {
  generatedAt: string
  asOf: string
  approx: boolean
  windowMinutes: number
  desktop: number
  web: number
  basis: {
    desktop: string
    web: string
  }
}

export type PlatformSessionRow = {
  sessionId: string
  uid: string
  userName: string
  userEmail: string
  deptPath: string | null
  platform: PlatformKey
  clientVersion: string | null
  userAgent: string | null
  firstSeenAt: string
  lastSeenAt: string
}

export type PlatformModelRow = {
  modelId: string
  name: string
  requests: number
  tokens: number
  credits: string
  successfulCalls: number
  completedCalls: number
  successRate: number
  lastCallAt: string
}

export type PlatformUserRow = {
  userId: string
  name: string
  email: string
  role: string
  requests: number
  tokens: number
  credits: string
  sessions: number
  successfulCalls: number
  completedCalls: number
  successRate: number
  lastActiveAt: string
}

type PlatformPage<T> = PlatformEnvelope & {
  total: number
  limit: number
  offset: number
  items: T[]
}

export type PlatformSessionsPage = PlatformPage<PlatformSessionRow>
export type PlatformModelsPage = PlatformPage<PlatformModelRow>
export type PlatformUsersPage = PlatformPage<PlatformUserRow>

export type UsageGroupBy = "group" | "model" | "user" | "date"
export type UsageRange = "24h" | "7d" | "30d"

export type UsageRow = {
  key: string
  name: string
  detail: string | null
  requests: number
  tokens: number
  settledCredits: string
  activeUsers: number
  successfulCalls: number
  completedCalls: number
  successRate: number
  lastActivityAt: string | null
}

export type UsageReport = {
  generatedAt: string
  groupBy: UsageGroupBy
  range: UsageRange | "custom"
  from: string
  to: string
  timeZone: string
  total: number
  limit: number
  offset: number
  items: UsageRow[]
}

export type UsageQuery = {
  groupBy: UsageGroupBy
  range?: UsageRange
  from?: string
  to?: string
  search?: string
  platform?: PlatformKey
  limit?: number
  offset?: number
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

export function getPlatformOverview(
  range: PlatformRange
): Promise<PlatformOverview> {
  return api<PlatformOverview>(
    `${ADMIN_API}/metrics/platform/overview${queryString({ range })}`
  )
}

export function getPlatformSeries(
  range: PlatformRange,
  metric: PlatformMetric,
  interval: PlatformInterval
): Promise<PlatformSeries> {
  return api<PlatformSeries>(
    `${ADMIN_API}/metrics/platform/series${queryString({
      range,
      metric,
      interval,
    })}`
  )
}

export function getPlatformHeatmap(
  range: PlatformRange
): Promise<PlatformHeatmap> {
  return api<PlatformHeatmap>(
    `${ADMIN_API}/metrics/platform/heatmap${queryString({ range })}`
  )
}

export function getPlatformPresence(): Promise<PlatformPresence> {
  return api<PlatformPresence>(
    `${ADMIN_API}/metrics/platform/presence${queryString({ windowMinutes: 15 })}`
  )
}

type PlatformListQuery = {
  range: PlatformRange
  platform?: PlatformKey
  uid?: string
  search?: string
  limit?: number
  offset?: number
}

export function listPlatformSessions(
  query: PlatformListQuery
): Promise<PlatformSessionsPage> {
  return api<PlatformSessionsPage>(
    `${ADMIN_API}/metrics/platform/sessions${queryString(query)}`
  )
}

export function listPlatformModels(
  query: PlatformListQuery
): Promise<PlatformModelsPage> {
  return api<PlatformModelsPage>(
    `${ADMIN_API}/metrics/platform/models${queryString(query)}`
  )
}

export function listPlatformUsers(
  query: PlatformListQuery
): Promise<PlatformUsersPage> {
  return api<PlatformUsersPage>(
    `${ADMIN_API}/metrics/platform/users${queryString(query)}`
  )
}

export function getUsageReport(query: UsageQuery): Promise<UsageReport> {
  return api<UsageReport>(
    `${ADMIN_API}/metrics/usage${queryString({
      group_by: query.groupBy,
      range: query.from && query.to ? undefined : query.range,
      from: query.from,
      to: query.to,
      search: query.search,
      platform: query.platform,
      limit: query.limit,
      offset: query.offset,
    })}`
  )
}

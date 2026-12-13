import { ApiError, api } from "@/lib/api"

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

function asText(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback
}

function asNullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null
}

function asNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback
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

function queryString(params: Record<string, unknown>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue
    query.set(key, String(value))
  }
  const text = query.toString()
  return text ? `?${text}` : ""
}

async function errorFromResponse(response: Response): Promise<ApiError> {
  const payload = await response.json().catch(() => null)
  const message =
    payload?.error?.message ??
    payload?.error_description ??
    payload?.message ??
    "请求失败"
  return new ApiError(
    response.status,
    String(message),
    payload?.error?.references ?? payload?.references
  )
}

async function download(path: string, init?: RequestInit): Promise<Blob> {
  const response = await fetch(path, {
    credentials: "include",
    ...init,
  })
  if (!response.ok) throw await errorFromResponse(response)
  return response.blob()
}

export type Paginated<T> = {
  items: T[]
  total: number
  page: number
  pageSize: number
}

function normalizePage<T>(
  raw: unknown,
  normalizeItem: (value: unknown) => T
): Paginated<T> {
  const root = isRecord(raw) ? raw : {}
  const rawItems = Array.isArray(root.items)
    ? root.items
    : Array.isArray(raw)
      ? raw
      : []
  const items = rawItems.map(normalizeItem)
  return {
    items,
    total: asNumber(first(root, "total"), items.length),
    page: asNumber(first(root, "page"), 1),
    pageSize: asNumber(
      first(root, "pageSize", "page_size"),
      items.length || 20
    ),
  }
}

export type GovernanceCategory = {
  value: string
  count: number
}

function normalizeCategories(raw: unknown): GovernanceCategory[] {
  const root = isRecord(raw) ? raw : {}
  const source = Array.isArray(raw)
    ? raw
    : Array.isArray(root.items)
      ? root.items
      : Array.isArray(root.categories)
        ? root.categories
        : []
  return source.flatMap((entry) => {
    if (typeof entry === "string") {
      return entry.trim() ? [{ value: entry, count: 0 }] : []
    }
    if (!isRecord(entry)) return []
    const value = asText(first(entry, "value", "name", "category"))
    return value ? [{ value, count: asNumber(first(entry, "count")) }] : []
  })
}

export type StandardStatus = "current" | "upcoming" | "abolished" | "unknown"

export type Standard = {
  id: number
  standardNo: string
  standardName: string
  status: StandardStatus
  category: string | null
  publishDate: string | null
  implementDate: string | null
  abolishDate: string | null
  replaceInfo: string | null
  ident: string | null
  createdAt: string | null
  updatedAt: string | null
}

export type StandardInput = {
  standardNo: string
  standardName: string
  status?: StandardStatus
  category?: string | null
  publishDate?: string | null
  implementDate?: string | null
  abolishDate?: string | null
  replaceInfo?: string | null
  ident?: string | null
}

export type StandardListQuery = {
  page?: number
  pageSize?: number
  search?: string
  status?: StandardStatus | ""
  category?: string
  sortField?: string
  sortOrder?: "asc" | "desc"
}

function normalizeStandardStatus(value: unknown): StandardStatus {
  return value === "current" ||
    value === "upcoming" ||
    value === "abolished" ||
    value === "unknown"
    ? value
    : "unknown"
}

function normalizeStandard(raw: unknown): Standard {
  const item = isRecord(raw) ? raw : {}
  return {
    id: asNumber(first(item, "id")),
    standardNo: asText(first(item, "standardNo", "standard_no")),
    standardName: asText(first(item, "standardName", "standard_name")),
    status: normalizeStandardStatus(first(item, "status")),
    category: asNullableText(first(item, "category")),
    publishDate: asNullableText(first(item, "publishDate", "publish_date")),
    implementDate: asNullableText(
      first(item, "implementDate", "implement_date")
    ),
    abolishDate: asNullableText(first(item, "abolishDate", "abolish_date")),
    replaceInfo: asNullableText(first(item, "replaceInfo", "replace_info")),
    ident: asNullableText(first(item, "ident")),
    createdAt: asNullableText(first(item, "createdAt", "created_at")),
    updatedAt: asNullableText(first(item, "updatedAt", "updated_at")),
  }
}

function standardPayload(input: Partial<StandardInput>): UnknownRecord {
  const payload: UnknownRecord = {}
  if (input.standardNo !== undefined) payload.standardNo = input.standardNo
  if (input.standardName !== undefined)
    payload.standardName = input.standardName
  if (input.status !== undefined) payload.status = input.status
  if (input.category !== undefined) payload.category = input.category
  if (input.publishDate !== undefined) payload.publishDate = input.publishDate
  if (input.implementDate !== undefined)
    payload.implementDate = input.implementDate
  if (input.abolishDate !== undefined) payload.abolishDate = input.abolishDate
  if (input.replaceInfo !== undefined) payload.replaceInfo = input.replaceInfo
  return payload
}

export const standardsApi = {
  list: async (query: StandardListQuery = {}) =>
    normalizePage(
      await api<unknown>(
        `${ADMIN_API}/standards${queryString({
          page: query.page,
          pageSize: query.pageSize,
          search: query.search,
          status: query.status,
          category: query.category,
          sortField: query.sortField,
          sortOrder: query.sortOrder,
        })}`
      ),
      normalizeStandard
    ),

  categories: async () =>
    normalizeCategories(
      await api<unknown>(`${ADMIN_API}/standards/categories`)
    ),

  create: async (input: StandardInput) =>
    normalizeStandard(
      await api<unknown>(`${ADMIN_API}/standards`, {
        method: "POST",
        body: JSON.stringify(standardPayload(input)),
      })
    ),

  update: async (id: number, input: Partial<StandardInput>) =>
    normalizeStandard(
      await api<unknown>(`${ADMIN_API}/standards/${id}`, {
        method: "PATCH",
        body: JSON.stringify(standardPayload(input)),
      })
    ),

  delete: (id: number) =>
    api<unknown>(`${ADMIN_API}/standards/${id}`, { method: "DELETE" }),

  bulkDelete: (ids: number[]) =>
    api<unknown>(`${ADMIN_API}/standards/bulk-delete`, {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),

  import: (items: StandardInput[]) =>
    api<unknown>(`${ADMIN_API}/standards/import`, {
      method: "POST",
      body: JSON.stringify({ items: items.map(standardPayload) }),
    }),

  export: (query: Omit<StandardListQuery, "page" | "pageSize"> = {}) =>
    download(
      `${ADMIN_API}/standards/export${queryString({
        search: query.search,
        status: query.status,
        category: query.category,
        sortField: query.sortField,
        sortOrder: query.sortOrder,
      })}`
    ),

  template: () => download(`${ADMIN_API}/standards/template`),

  exportXlsx: (query: Omit<StandardListQuery, "page" | "pageSize"> = {}) =>
    download(
      `${ADMIN_API}/standards/export-xlsx${queryString({
        search: query.search,
        status: query.status,
        category: query.category,
        sortField: query.sortField,
        sortOrder: query.sortOrder,
      })}`
    ),

  importExcel: (file: File) => {
    const form = new FormData()
    form.append("file", file)
    return api<{ inserted: number; skipped: number; invalid: number }>(
      `${ADMIN_API}/standards/import-excel`,
      { method: "POST", body: form }
    )
  },
}

export type Terminology = {
  id: number
  term: string
  category: string
  aliases: string | null
  isBuiltin: boolean
  createdBy: string | null
  createdAt: string | null
  updatedAt: string | null
}

export type TerminologyInput = {
  term: string
  category?: string
  aliases?: string | string[] | null
}

export type TerminologyListQuery = {
  page?: number
  pageSize?: number
  search?: string
  category?: string
  sortField?: string
  sortOrder?: "asc" | "desc"
}

function normalizeTerminology(raw: unknown): Terminology {
  const item = isRecord(raw) ? raw : {}
  return {
    id: asNumber(first(item, "id")),
    term: asText(first(item, "term")),
    category: asText(first(item, "category"), "自定义"),
    aliases: asNullableText(first(item, "aliases")),
    isBuiltin: asBoolean(first(item, "isBuiltin", "is_builtin")),
    createdBy: asNullableText(first(item, "createdBy", "created_by")),
    createdAt: asNullableText(first(item, "createdAt", "created_at")),
    updatedAt: asNullableText(first(item, "updatedAt", "updated_at")),
  }
}

function terminologyPayload(input: Partial<TerminologyInput>): UnknownRecord {
  const payload: UnknownRecord = {}
  if (input.term !== undefined) payload.term = input.term
  if (input.category !== undefined) payload.category = input.category
  if (input.aliases !== undefined) payload.aliases = input.aliases
  return payload
}

export const terminologyApi = {
  list: async (query: TerminologyListQuery = {}) =>
    normalizePage(
      await api<unknown>(
        `${ADMIN_API}/terminology${queryString({
          page: query.page,
          pageSize: query.pageSize,
          search: query.search,
          category: query.category,
          sortField: query.sortField,
          sortOrder: query.sortOrder,
        })}`
      ),
      normalizeTerminology
    ),

  categories: async () => {
    const raw = await api<unknown>(`${ADMIN_API}/terminology/categories`)
    const root = isRecord(raw) ? raw : {}
    return {
      items: normalizeCategories(raw),
      defaults: asStringArray(first(root, "defaults")),
    }
  },

  create: async (input: TerminologyInput) =>
    normalizeTerminology(
      await api<unknown>(`${ADMIN_API}/terminology`, {
        method: "POST",
        body: JSON.stringify(terminologyPayload(input)),
      })
    ),

  update: async (id: number, input: Partial<TerminologyInput>) =>
    normalizeTerminology(
      await api<unknown>(`${ADMIN_API}/terminology/${id}`, {
        method: "PATCH",
        body: JSON.stringify(terminologyPayload(input)),
      })
    ),

  delete: (id: number) =>
    api<unknown>(`${ADMIN_API}/terminology/${id}`, { method: "DELETE" }),

  bulkDelete: (ids: number[]) =>
    api<unknown>(`${ADMIN_API}/terminology/bulk-delete`, {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),

  import: (items: TerminologyInput[]) =>
    api<unknown>(`${ADMIN_API}/terminology/import`, {
      method: "POST",
      body: JSON.stringify({ items: items.map(terminologyPayload) }),
    }),

  template: () => download(`${ADMIN_API}/terminology/template`),

  importExcel: (file: File) => {
    const form = new FormData()
    form.append("file", file)
    return api<{ inserted: number; skipped: number; invalid: number }>(
      `${ADMIN_API}/terminology/import-excel`,
      { method: "POST", body: form }
    )
  },
}

export type RuleLibraryStatus = "draft" | "published" | "archived"
export type RuleSeverity = "error" | "warning" | "info"
export type RuleMandatory = "mandatory" | "guidance"

export type RuleLibrary = {
  id: number
  name: string
  description: string | null
  sourceFileName: string | null
  status: RuleLibraryStatus
  standardNo: string | null
  createdBy: string | null
  createdAt: string | null
  updatedAt: string | null
  itemCount: number
  enabledItemCount: number
}

export type RuleLibraryInput = {
  name: string
  description?: string | null
  sourceFileName?: string | null
  status?: RuleLibraryStatus
  standardNo?: string | null
}

export type RuleLibraryListQuery = {
  page?: number
  pageSize?: number
  search?: string
  status?: RuleLibraryStatus | ""
  sortField?: string
  sortOrder?: "asc" | "desc"
}

export type RuleItem = {
  id: number
  libraryId: number
  ruleCode: string | null
  ruleName: string | null
  category: string | null
  clauseText: string | null
  checkPrompt: string | null
  severity: RuleSeverity
  mandatory: RuleMandatory
  sourceLocation: string | null
  clauseHash: string
  enabled: boolean
  createdAt: string | null
  updatedAt: string | null
}

export type RuleItemInput = {
  ruleCode?: string | null
  ruleName?: string | null
  category?: string | null
  clauseText?: string | null
  checkPrompt?: string | null
  severity?: RuleSeverity
  mandatory?: RuleMandatory
  sourceLocation?: string | null
  enabled?: boolean
}

export type RuleItemListQuery = {
  page?: number
  pageSize?: number
  search?: string
  category?: string
  enabled?: boolean
  sortField?: string
  sortOrder?: "asc" | "desc"
}

function normalizeRuleLibraryStatus(value: unknown): RuleLibraryStatus {
  return value === "published" || value === "archived" ? value : "draft"
}

function normalizeRuleSeverity(value: unknown): RuleSeverity {
  return value === "error" || value === "info" ? value : "warning"
}

function normalizeRuleMandatory(value: unknown): RuleMandatory {
  return value === "guidance" ? value : "mandatory"
}

function normalizeRuleLibrary(raw: unknown): RuleLibrary {
  const item = isRecord(raw) ? raw : {}
  return {
    id: asNumber(first(item, "id")),
    name: asText(first(item, "name")),
    description: asNullableText(first(item, "description")),
    sourceFileName: asNullableText(
      first(item, "sourceFileName", "source_file_name")
    ),
    status: normalizeRuleLibraryStatus(first(item, "status")),
    standardNo: asNullableText(first(item, "standardNo", "standard_no")),
    createdBy: asNullableText(first(item, "createdBy", "created_by")),
    createdAt: asNullableText(first(item, "createdAt", "created_at")),
    updatedAt: asNullableText(first(item, "updatedAt", "updated_at")),
    itemCount: asNumber(first(item, "itemCount", "item_count")),
    enabledItemCount: asNumber(
      first(item, "enabledItemCount", "enabled_item_count")
    ),
  }
}

function normalizeRuleItem(raw: unknown, libraryId: number): RuleItem {
  const item = isRecord(raw) ? raw : {}
  return {
    id: asNumber(first(item, "id")),
    libraryId: asNumber(first(item, "libraryId", "library_id"), libraryId),
    ruleCode: asNullableText(first(item, "ruleCode", "rule_code")),
    ruleName: asNullableText(first(item, "ruleName", "rule_name")),
    category: asNullableText(first(item, "category")),
    clauseText: asNullableText(first(item, "clauseText", "clause_text")),
    checkPrompt: asNullableText(first(item, "checkPrompt", "check_prompt")),
    severity: normalizeRuleSeverity(first(item, "severity")),
    mandatory: normalizeRuleMandatory(first(item, "mandatory")),
    sourceLocation: asNullableText(
      first(item, "sourceLocation", "source_location")
    ),
    clauseHash: asText(first(item, "clauseHash", "clause_hash")),
    enabled: asBoolean(first(item, "enabled"), true),
    createdAt: asNullableText(first(item, "createdAt", "created_at")),
    updatedAt: asNullableText(first(item, "updatedAt", "updated_at")),
  }
}

function ruleLibraryPayload(input: Partial<RuleLibraryInput>): UnknownRecord {
  const payload: UnknownRecord = {}
  if (input.name !== undefined) payload.name = input.name
  if (input.description !== undefined) payload.description = input.description
  if (input.sourceFileName !== undefined)
    payload.sourceFileName = input.sourceFileName
  if (input.status !== undefined) payload.status = input.status
  if (input.standardNo !== undefined) payload.standardNo = input.standardNo
  return payload
}

function ruleItemPayload(input: Partial<RuleItemInput>): UnknownRecord {
  const payload: UnknownRecord = {}
  if (input.ruleCode !== undefined) payload.ruleCode = input.ruleCode
  if (input.ruleName !== undefined) payload.ruleName = input.ruleName
  if (input.category !== undefined) payload.category = input.category
  if (input.clauseText !== undefined) payload.clauseText = input.clauseText
  if (input.checkPrompt !== undefined) payload.checkPrompt = input.checkPrompt
  if (input.severity !== undefined) payload.severity = input.severity
  if (input.mandatory !== undefined) payload.mandatory = input.mandatory
  if (input.sourceLocation !== undefined)
    payload.sourceLocation = input.sourceLocation
  if (input.enabled !== undefined) payload.enabled = input.enabled
  return payload
}

export const ruleLibrariesApi = {
  list: async (query: RuleLibraryListQuery = {}) =>
    normalizePage(
      await api<unknown>(
        `${ADMIN_API}/rule-libraries${queryString({
          page: query.page,
          pageSize: query.pageSize,
          search: query.search,
          status: query.status,
          sortField: query.sortField,
          sortOrder: query.sortOrder,
        })}`
      ),
      normalizeRuleLibrary
    ),

  get: async (id: number) =>
    normalizeRuleLibrary(
      await api<unknown>(`${ADMIN_API}/rule-libraries/${id}`)
    ),

  create: async (input: RuleLibraryInput) =>
    normalizeRuleLibrary(
      await api<unknown>(`${ADMIN_API}/rule-libraries`, {
        method: "POST",
        body: JSON.stringify(ruleLibraryPayload(input)),
      })
    ),

  update: async (id: number, input: Partial<RuleLibraryInput>) =>
    normalizeRuleLibrary(
      await api<unknown>(`${ADMIN_API}/rule-libraries/${id}`, {
        method: "PATCH",
        body: JSON.stringify(ruleLibraryPayload(input)),
      })
    ),

  delete: (id: number) =>
    api<unknown>(`${ADMIN_API}/rule-libraries/${id}`, {
      method: "DELETE",
    }),

  items: {
    list: async (libraryId: number, query: RuleItemListQuery = {}) =>
      normalizePage(
        await api<unknown>(
          `${ADMIN_API}/rule-libraries/${libraryId}/items${queryString({
            page: query.page,
            pageSize: query.pageSize,
            search: query.search,
            category: query.category,
            enabled: query.enabled,
            sortField: query.sortField,
            sortOrder: query.sortOrder,
          })}`
        ),
        (raw) => normalizeRuleItem(raw, libraryId)
      ),

    create: async (libraryId: number, input: RuleItemInput) =>
      normalizeRuleItem(
        await api<unknown>(`${ADMIN_API}/rule-libraries/${libraryId}/items`, {
          method: "POST",
          body: JSON.stringify(ruleItemPayload(input)),
        }),
        libraryId
      ),

    update: async (
      libraryId: number,
      itemId: number,
      input: Partial<RuleItemInput>
    ) =>
      normalizeRuleItem(
        await api<unknown>(
          `${ADMIN_API}/rule-libraries/${libraryId}/items/${itemId}`,
          {
            method: "PATCH",
            body: JSON.stringify(ruleItemPayload(input)),
          }
        ),
        libraryId
      ),

    delete: (libraryId: number, itemId: number) =>
      api<unknown>(`${ADMIN_API}/rule-libraries/${libraryId}/items/${itemId}`, {
        method: "DELETE",
      }),

    bulkDelete: (libraryId: number, ids: number[]) =>
      api<unknown>(
        `${ADMIN_API}/rule-libraries/${libraryId}/items/bulk-delete`,
        {
          method: "POST",
          body: JSON.stringify({ ids }),
        }
      ),

    import: (libraryId: number, items: RuleItemInput[]) =>
      api<unknown>(`${ADMIN_API}/rule-libraries/${libraryId}/items/import`, {
        method: "POST",
        body: JSON.stringify({ items: items.map(ruleItemPayload) }),
      }),
  },
}

export type InterfaceModeScopeKind = "off" | "all" | "role" | "group" | "user"

export type InterfaceModeAudience = {
  scopeKind: InterfaceModeScopeKind
  roles: string[]
  groupIds: string[]
  uids: string[]
}

export type InterfaceModePolicy = InterfaceModeAudience & {
  /** 电脑控制受众；与界面模式受众相互独立，缺省 off（默认禁止）。 */
  computerUse: InterfaceModeAudience
  /** 浏览器控制受众；与其它受众独立，缺省 off（默认禁止）。 */
  browserUse: InterfaceModeAudience
  /**
   * Web 登录受众；缺省 off。注意 off 在这里表示**不限制**（所有企业账号可登录），
   * 与 computerUse 的 off=禁止语义相反。
   */
  webAccess: InterfaceModeAudience
  updatedAt: string | null
  updatedBy: string | null
}

function normalizeInterfaceModeScopeKind(
  value: unknown
): InterfaceModeScopeKind {
  return value === "all" ||
    value === "role" ||
    value === "group" ||
    value === "user"
    ? value
    : "off"
}

function normalizeInterfaceModeAudience(raw: unknown): InterfaceModeAudience {
  const item = isRecord(raw) ? raw : {}
  return {
    scopeKind: normalizeInterfaceModeScopeKind(
      first(item, "scopeKind", "scope_kind", "kind")
    ),
    roles: asStringArray(first(item, "roles", "scopeRoles", "scope_roles")),
    groupIds: asStringArray(
      first(item, "groupIds", "scopeGroupIds", "scope_group_ids", "deptIds")
    ),
    uids: asStringArray(first(item, "uids", "scopeUids", "scope_uids")),
  }
}

function normalizeInterfaceModePolicy(raw: unknown): InterfaceModePolicy {
  const wrapped = isRecord(raw) ? raw.policy : undefined
  const item = isRecord(wrapped) ? wrapped : isRecord(raw) ? raw : {}
  return {
    ...normalizeInterfaceModeAudience(item),
    computerUse: normalizeInterfaceModeAudience(item.computerUse),
    browserUse: normalizeInterfaceModeAudience(item.browserUse),
    webAccess: normalizeInterfaceModeAudience(item.webAccess),
    updatedAt: asNullableText(first(item, "updatedAt", "updated_at")),
    updatedBy: asNullableText(first(item, "updatedBy", "updated_by")),
  }
}

export const interfaceModeApi = {
  getPolicy: async () =>
    normalizeInterfaceModePolicy(
      await api<unknown>(`${ADMIN_API}/interface-mode-policy`)
    ),

  putPolicy: async (policy: InterfaceModePolicy) => {
    const raw = await api<unknown>(`${ADMIN_API}/interface-mode-policy`, {
      method: "PUT",
      body: JSON.stringify({
        scope_kind: policy.scopeKind,
        scope_roles: policy.scopeKind === "role" ? policy.roles : [],
        scope_group_ids: policy.scopeKind === "group" ? policy.groupIds : [],
        scope_uids: policy.scopeKind === "user" ? policy.uids : [],
        computerUse: {
          kind: policy.computerUse.scopeKind,
          roles:
            policy.computerUse.scopeKind === "role"
              ? policy.computerUse.roles
              : [],
          groupIds:
            policy.computerUse.scopeKind === "group"
              ? policy.computerUse.groupIds
              : [],
          uids:
            policy.computerUse.scopeKind === "user"
              ? policy.computerUse.uids
              : [],
        },
        browserUse: {
          kind: policy.browserUse.scopeKind,
          roles: policy.browserUse.scopeKind === "role" ? policy.browserUse.roles : [],
          groupIds:
            policy.browserUse.scopeKind === "group"
              ? policy.browserUse.groupIds
              : [],
          uids:
            policy.browserUse.scopeKind === "user" ? policy.browserUse.uids : [],
        },
        webAccess: {
          kind: policy.webAccess.scopeKind,
          roles: policy.webAccess.scopeKind === "role" ? policy.webAccess.roles : [],
          groupIds:
            policy.webAccess.scopeKind === "group"
              ? policy.webAccess.groupIds
              : [],
          uids: policy.webAccess.scopeKind === "user" ? policy.webAccess.uids : [],
        },
      }),
    })
    if (raw === undefined || raw === null) return policy
    return normalizeInterfaceModePolicy(raw)
  },
}

export type SyncLog = {
  id: number
  status: string
  total: number
  created: number
  updated: number
  disabled: number
  startedAt: string
  finishedAt: string | null
  message: string
}

function normalizeSyncLog(raw: unknown): SyncLog {
  const item = isRecord(raw) ? raw : {}
  return {
    id: asNumber(first(item, "id")),
    status: asText(first(item, "status"), "unknown"),
    total: asNumber(first(item, "total")),
    created: asNumber(first(item, "created", "added")),
    updated: asNumber(first(item, "updated", "changed")),
    disabled: asNumber(first(item, "disabled")),
    startedAt: asText(first(item, "startedAt", "started_at", "runAt")),
    finishedAt: asNullableText(first(item, "finishedAt", "finished_at")),
    message: asText(first(item, "message")),
  }
}

export const syncLogsApi = {
  list: async (limit = 100) => {
    const raw = await api<unknown>(
      `${ADMIN_API}/ldap/logs${queryString({ limit })}`
    )
    const root = isRecord(raw) ? raw : {}
    const source = Array.isArray(raw)
      ? raw
      : Array.isArray(root.logs)
        ? root.logs
        : Array.isArray(root.items)
          ? root.items
          : []
    return source.map(normalizeSyncLog)
  },
}

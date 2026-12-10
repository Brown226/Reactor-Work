import { api } from "@/lib/api"

const ADMIN_API = "/api/admin/v1"

/** 管理台插件行，字段与后端 adminPlugin 一一对应。 */
export type AdminPlugin = {
  id: string
  name: string
  version: string
  description: string
  displayName: string
  category: string
  author: string
  /** 服务端算出的图标地址（https，已带 ?v=revision）；空表示未上传图标。 */
  icon: string
  iconContentType: string
  iconSize: number
  keywords: string[]
  packageFileName: string
  packageSize: number
  packageSha256: string
  published: boolean
  sortWeight: number
  downloadCount: number
  createdAt: string
  updatedAt: string
  revision: number
  /** 管理台维护的插件标签，与 category（客户端商店分组）互相独立。 */
  tags: PluginTag[]
}

export type PluginTag = {
  id: string
  name: string
  kind?: string
}

type RawPlugin = {
  id?: string
  name?: string
  version?: string
  description?: string
  display_name?: string
  category?: string
  author?: string
  icon?: string
  icon_content_type?: string
  icon_size_bytes?: number
  keywords?: string[]
  package_file_name?: string
  package_size_bytes?: number
  package_sha256?: string
  published?: boolean
  sort_weight?: number
  download_count?: number
  created_at?: string
  updated_at?: string
  revision?: number
  tags?: { id?: string; name?: string; kind?: string }[]
}

function normalizePlugin(raw: unknown): AdminPlugin {
  const value = (raw ?? {}) as RawPlugin
  return {
    id: value.id ?? "",
    name: value.name ?? "",
    version: value.version ?? "",
    description: value.description ?? "",
    displayName: value.display_name ?? "",
    category: value.category ?? "",
    author: value.author ?? "",
    icon: value.icon ?? "",
    iconContentType: value.icon_content_type ?? "",
    iconSize: value.icon_size_bytes ?? 0,
    keywords: Array.isArray(value.keywords) ? value.keywords : [],
    packageFileName: value.package_file_name ?? "",
    packageSize: value.package_size_bytes ?? 0,
    packageSha256: value.package_sha256 ?? "",
    published: Boolean(value.published),
    sortWeight: value.sort_weight ?? 0,
    downloadCount: value.download_count ?? 0,
    createdAt: value.created_at ?? "",
    updatedAt: value.updated_at ?? "",
    revision: value.revision ?? 0,
    tags: (value.tags ?? []).map((tag) => ({
      id: tag.id ?? "",
      name: tag.name ?? "",
      kind: tag.kind,
    })),
  }
}

export type PluginListQuery = {
  page?: number
  pageSize?: number
  q?: string
  published?: boolean
  /** 只返回挂了这个标签的插件；空串表示不筛选。 */
  tag?: string
}

export type PluginListResult = {
  items: AdminPlugin[]
  total: number
  page: number
  pageSize: number
}

export async function listPlugins(
  query: PluginListQuery = {}
): Promise<PluginListResult> {
  const params = new URLSearchParams()
  if (query.page !== undefined) params.set("page", String(query.page))
  if (query.pageSize !== undefined) params.set("pageSize", String(query.pageSize))
  if (query.q) params.set("q", query.q)
  if (query.published !== undefined) params.set("published", String(query.published))
  if (query.tag) params.set("tag", query.tag)
  const suffix = params.toString()
  const raw = await api<{
    items?: unknown[]
    total?: number
    page?: number
    pageSize?: number
  }>(`${ADMIN_API}/plugins${suffix ? `?${suffix}` : ""}`)
  return {
    items: (raw.items ?? []).map(normalizePlugin),
    total: raw.total ?? 0,
    page: raw.page ?? 1,
    pageSize: raw.pageSize ?? 20,
  }
}

/** 当前生效的市场地址（客户端「添加插件市场」里要填的那个 URL）。 */
export type PluginMarketplaceURL = {
  marketplaceId: string
  url: string
  /** 非空表示当前部署地址无法被客户端接受（例如明文 HTTP）。 */
  warning: string
}

export async function getPluginMarketplaceURL(): Promise<PluginMarketplaceURL> {
  const raw = await api<{
    marketplace_id?: string
    url?: string
    warning?: string
  }>(`${ADMIN_API}/plugins/marketplace-url`)
  return {
    marketplaceId: raw.marketplace_id ?? "",
    url: raw.url ?? "",
    warning: raw.warning ?? "",
  }
}

export type PluginMetadataInput = {
  displayName?: string
  category?: string
  description?: string
  author?: string
  tagIds?: string[]
}

/** 上传新插件。元数据留空时后端回落到包内 plugin.json。 */
export async function uploadPlugin(
  file: File,
  metadata: PluginMetadataInput,
  icon?: File | null
): Promise<AdminPlugin> {
  const form = new FormData()
  form.set("package", file)
  if (metadata.displayName) form.set("display_name", metadata.displayName)
  if (metadata.category) form.set("category", metadata.category)
  if (metadata.description) form.set("description", metadata.description)
  if (metadata.author) form.set("author", metadata.author)
  if (metadata.tagIds) form.set("tag_ids", JSON.stringify(metadata.tagIds))
  if (icon) form.set("icon", icon)
  const raw = await api<unknown>(`${ADMIN_API}/plugins`, {
    method: "POST",
    body: form,
  })
  return normalizePlugin(raw)
}

/** 更新展示元数据；传 package 则同时替换插件包（name/version 必须不变）。 */
export async function updatePlugin(
  plugin: Pick<AdminPlugin, "id" | "revision">,
  metadata: PluginMetadataInput,
  file?: File,
  icon?: File | null
): Promise<AdminPlugin> {
  const headers = { "If-Match": `"${plugin.revision}"` }
  if (file) {
    const form = new FormData()
    form.set("package", file)
    if (metadata.displayName !== undefined)
      form.set("display_name", metadata.displayName)
    if (metadata.category !== undefined) form.set("category", metadata.category)
    if (metadata.description !== undefined)
      form.set("description", metadata.description)
    if (metadata.author !== undefined) form.set("author", metadata.author)
    if (metadata.tagIds !== undefined)
      form.set("tag_ids", JSON.stringify(metadata.tagIds))
    if (icon) form.set("icon", icon)
    const raw = await api<unknown>(`${ADMIN_API}/plugins/${plugin.id}`, {
      method: "PUT",
      headers,
      body: form,
    })
    return normalizePlugin(raw)
  }
  const raw = await api<unknown>(`${ADMIN_API}/plugins/${plugin.id}`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      display_name: metadata.displayName,
      category: metadata.category,
      description: metadata.description,
      author: metadata.author,
      tag_ids: metadata.tagIds,
    }),
  })
  return normalizePlugin(raw)
}

/** 替换插件图标。图标是独立资源，换图不需要重传插件包。 */
export async function uploadPluginIcon(
  plugin: Pick<AdminPlugin, "id" | "revision">,
  icon: File
): Promise<AdminPlugin> {
  const form = new FormData()
  form.set("icon", icon)
  const raw = await api<unknown>(`${ADMIN_API}/plugins/${plugin.id}/icon`, {
    method: "PUT",
    headers: { "If-Match": `"${plugin.revision}"` },
    body: form,
  })
  return normalizePlugin(raw)
}

/** 清除图标，客户端回退首字母头像。 */
export async function clearPluginIcon(
  plugin: Pick<AdminPlugin, "id" | "revision">
): Promise<AdminPlugin> {
  const raw = await api<unknown>(`${ADMIN_API}/plugins/${plugin.id}/icon`, {
    method: "DELETE",
    headers: { "If-Match": `"${plugin.revision}"` },
  })
  return normalizePlugin(raw)
}

export async function setPluginPublished(
  plugin: Pick<AdminPlugin, "id" | "revision">,
  published: boolean
): Promise<AdminPlugin> {
  const raw = await api<unknown>(
    `${ADMIN_API}/plugins/${plugin.id}/published`,
    {
      method: "PATCH",
      headers: { "If-Match": `"${plugin.revision}"` },
      body: JSON.stringify({ published }),
    }
  )
  return normalizePlugin(raw)
}

export async function deletePlugin(
  plugin: Pick<AdminPlugin, "id" | "revision">
): Promise<void> {
  await api<void>(`${ADMIN_API}/plugins/${plugin.id}`, {
    method: "DELETE",
    headers: { "If-Match": `"${plugin.revision}"` },
  })
}

// ── 插件可用性策略（内置插件与市场插件共用） ──────────────────

export type PluginAudienceScopeKind = "off" | "all" | "role" | "group" | "user"

export type PluginAudience = {
  scopeKind: PluginAudienceScopeKind
  roles: string[]
  groupIds: string[]
  uids: string[]
}

export type PluginPolicy = PluginAudience & { pluginId: string }

type RawPluginPolicy = {
  pluginId?: unknown
  kind?: unknown
  roles?: unknown
  groupIds?: unknown
  uids?: unknown
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : []
}

function normalizePluginPolicy(raw: unknown): PluginPolicy {
  const item = (raw ?? {}) as RawPluginPolicy
  const kind: PluginAudienceScopeKind =
    item.kind === "all" ||
    item.kind === "role" ||
    item.kind === "group" ||
    item.kind === "user"
      ? item.kind
      : "off"
  return {
    pluginId: typeof item.pluginId === "string" ? item.pluginId : "",
    scopeKind: kind,
    roles: asStrings(item.roles),
    groupIds: asStrings(item.groupIds),
    uids: asStrings(item.uids),
  }
}

/**
 * 读取插件可用性策略。
 *
 * 没有策略行的插件对所有人可用；有行则按受众判定，scope_kind='off' 即下架。
 */
export async function listPluginPolicies(): Promise<PluginPolicy[]> {
  const raw = await api<{ policies?: unknown }>(
    `${ADMIN_API}/plugin-policies`
  )
  return Array.isArray(raw?.policies) ? raw.policies.map(normalizePluginPolicy) : []
}

/** 全量替换插件可用性策略：提交整份列表，删掉的行即恢复默认可用。 */
export async function savePluginPolicies(
  policies: PluginPolicy[]
): Promise<PluginPolicy[]> {
  const raw = await api<{ policies?: unknown }>(
    `${ADMIN_API}/plugin-policies`,
    {
      method: "PUT",
      body: JSON.stringify({
        policies: policies.map((item) => ({
          pluginId: item.pluginId,
          kind: item.scopeKind,
          roles: item.scopeKind === "role" ? item.roles : [],
          groupIds: item.scopeKind === "group" ? item.groupIds : [],
          uids: item.scopeKind === "user" ? item.uids : [],
        })),
      }),
    }
  )
  return Array.isArray(raw?.policies) ? raw.policies.map(normalizePluginPolicy) : []
}

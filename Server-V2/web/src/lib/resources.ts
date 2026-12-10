import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useAppToast } from "@/components/animated-toast-provider"
import { api } from "@/lib/api"
import { requestErrorToast } from "@/lib/request-error-toast"
import type {
  AuthorizationSelection,
  AuthorizationGroupNode,
  AuthorizationMember,
} from "@/lib/authorization-groups"
export type Grant = {
  id?: string
  all_users?: boolean
  access_level?: "read_only" | "read_write"
  user_id?: string | null
  group_id?: string | null
  /** 按角色授权：与 user_id / group_id / all_users 互斥。 */
  role?: "admin" | "user" | "group_admin" | null
  group?: { id: string; name: string; parent_id?: string | null } | null
  user?: { id: string; name: string; email: string } | null
  usage_requirement: "optional" | "required"
}
export type Credential = {
  id: string
  connector_id: string
  user: ResourceRow["user"] | null
  name: string
  revision: number
  authorization_status: "authorized" | "authorization_required" | "revoked"
  connection_status: "unknown" | "connected" | "error"
  header_names: string[]
  last_error: string | null
}
export type ResourceRow = {
  id: string
  name: string
  revision: number
  /** 服务端策展图标：相对路径、绝对地址或 emoji；无图标时为空。 */
  icon?: string | null
  ownership_type: "system" | "user"
  origin?: "admin" | "package" | "user"
  publisher?: string
  source_slug?: string
  retired?: boolean
  name_i18n?: Record<string, string>
  description_i18n?: Record<string, string>
  user: { id: string; name: string; email: string }
  description: string
  content: string
  enabled: boolean
  grants: Grant[]
  tags: { id: string; name: string }[]
  package_file_name: string
  file_count: number
  prompt: string
  avatar_path?: string | null
  rule_ids: string[]
  skill_ids: string[]
  knowledge_base_ids?: string[]
  connectors: {
    connector_id: string
    required: boolean
    tool_allowlist: string[]
    tool_denylist: string[]
  }[]
  updated_at: string
  credentials: Credential[]
  url: string
  proxy_id?: string
  skip_tls_verify?: boolean
  authorization_mode: "none" | "centralized" | "independent"
  authorization_method: "oauth" | "http_header" | null
  auth_header_name?: string
  timeout_ms?: number
  credential_configured: boolean
  icon_path: string
  tool_count: number
  enabled_tool_count?: number
  connection_status: "connected" | "error" | "unknown"
  oauth_config: Record<string, string>
  callback_url: string
  /**
   * Reactor：连接器传输类型。
   * remote = 远端 MCP 服务（服务端代理）；local = 本机工程软件（只下发目录，不代理）。
   */
  transport?: "remote" | "local"
  /** transport=local 时的发现规格（exeName/progId/bridge/…），服务端原样回传。 */
  local_spec?: Record<string, unknown>
  preset?: {
    model_id: string | null
    session_type: "code" | "work" | "general" | null
    policy_mode: "plan" | "build" | "edit" | "yolo" | null
    thinking_level: string | null
    starters: string[]
    official: boolean
    author: string | null
    category: string | null
    published_at: string | null
    published: boolean
  }
}
export const base = "/api/admin/v1"
export function localized(
  row: Pick<ResourceRow, "name" | "description"> &
    Partial<Pick<ResourceRow, "name_i18n" | "description_i18n">>,
  language: string
) {
  const pick = (
    values: Record<string, string> | undefined,
    fallback: string
  ) => {
    if (!values) return fallback
    const exact = values[language]
    if (exact) return exact
    return values[language.split("-")[0]] ?? fallback
  }
  return {
    name: pick(row.name_i18n, row.name),
    description: pick(row.description_i18n, row.description),
  }
}
export function selection(
  grants: Grant[] = [],
  required?: boolean
): AuthorizationSelection {
  const gs = grants.filter(
    (g) =>
      required === undefined ||
      (g.usage_requirement === "required") === required
  )
  return {
    groupIds: gs.flatMap((g) => (g.group_id ? [g.group_id] : [])),
    memberIds: gs.flatMap((g) => (g.user_id ? [g.user_id] : [])),
  }
}

/** 从 grants 里读出「范围类型」，供互斥编辑器判断当前模式。 */
export function grantScopeKind(grants: Grant[] = []): GrantScopeKind {
  if (grants.some((g) => g.all_users)) return "all"
  if (grants.some((g) => g.role)) return "role"
  if (grants.some((g) => g.group_id)) return "group"
  if (grants.some((g) => g.user_id)) return "user"
  return "off"
}

export type GrantScopeKind = "off" | "all" | "role" | "group" | "user"

/** 按范围类型生成 grants（互斥：一次只产生一种）。 */
export function grantsForScope(
  kind: GrantScopeKind,
  value: {
    roles?: readonly ("admin" | "user" | "group_admin")[]
    groupIds?: readonly string[]
    memberIds?: readonly string[]
  }
): Grant[] {
  const usage_requirement = "optional" as const
  switch (kind) {
    case "all":
      return [{ all_users: true, usage_requirement }]
    case "role":
      return (value.roles ?? []).map((role) => ({ role, usage_requirement }))
    case "group":
      return (value.groupIds ?? []).map((group_id) => ({
        group_id,
        usage_requirement,
      }))
    case "user":
      return (value.memberIds ?? []).map((user_id) => ({
        user_id,
        usage_requirement,
      }))
    default:
      return []
  }
}
export function grants(
  value: AuthorizationSelection,
  required = false
): Grant[] {
  return [
    ...value.groupIds.map((group_id) => ({
      group_id,
      usage_requirement: required
        ? ("required" as const)
        : ("optional" as const),
    })),
    ...value.memberIds.map((user_id) => ({
      user_id,
      usage_requirement: required
        ? ("required" as const)
        : ("optional" as const),
    })),
  ]
}
export function match(revision: number) {
  return { "If-Match": `"${revision}"` }
}
export function saveResource(path: string, body: unknown, revision?: number) {
  return api<ResourceRow>(base + path, {
    method: revision === undefined ? "POST" : "PUT",
    headers: revision === undefined ? {} : match(revision),
    body: JSON.stringify(body),
  })
}
export function savePackageGrants(
  kind: "skill" | "rule" | "connector" | "expert" | "kb",
  resource: Pick<ResourceRow, "id" | "revision" | "grants">,
  authorization: AuthorizationSelection,
  required = false,
  /** 直接给出完整 grants（支持 role / all_users）；省略时按 authorization 推导。 */
  explicit?: Grant[]
) {
  const key = (grant: Grant) =>
    grant.role
      ? `role:${grant.role}`
      : grant.all_users
        ? "all"
        : grant.group_id
          ? `group:${grant.group_id}`
          : `user:${grant.user_id}`
  const requirements = new Map(
    resource.grants.map((grant) => [key(grant), grant.usage_requirement])
  )
  const scope = (explicit ?? grants(authorization, required)).map((grant) => ({
    ...grant,
    usage_requirement: requirements.get(key(grant)) ?? grant.usage_requirement,
  }))
  return api<{ grants: Grant[]; revision: number }>(
    `${base}/resources/${kind}/${resource.id}/grants`,
    {
      method: "PUT",
      headers: match(resource.revision),
      body: JSON.stringify({ grants: scope }),
    }
  )
}

export function useResources<T>(
  path: string,
  convert: (row: ResourceRow) => T
) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [items, setItems] = useState<T[]>([])
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState(false)
  const [revision, setRevision] = useState(0)
  const lock = useRef(false)
  const reload = useCallback(async () => {
    const result = await listResources(base + path)
    setItems(result.items.map(convert))
  }, [path, convert])
  useEffect(() => {
    let cancelled = false
    listResources(base + path)
      .then((result) => {
        if (!cancelled) setItems(result.items.map(convert))
      })
      .catch((e) => {
        if (!cancelled) {
          showToast(
            requestErrorToast(e, {
              label: t("statistics.retry"),
              onClick: () => {
                setLoading(true)
                setRevision((value) => value + 1)
              },
            })
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [path, convert, revision, showToast, t])
  const run = async (action: () => Promise<void>, successMessage?: string) => {
    if (lock.current) return false
    lock.current = true
    setPending(true)
    try {
      await action()
      await reload()
      if (successMessage) {
        showToast({ status: "success", title: successMessage })
      }
      return true
    } catch (e) {
      showToast({
        status: "error",
        title: e instanceof Error ? e.message : "操作失败",
      })
      return false
    } finally {
      lock.current = false
      setPending(false)
    }
  }
  return { items, reload, run, error: "", loading, pending }
}
export function useSubjects() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [groups, setGroups] = useState<AuthorizationGroupNode[]>([])
  const [members, setMembers] = useState<AuthorizationMember[]>([])
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let cancelled = false
    api<{
      groups: { id: string; parent_id?: string; name: string }[]
      users: { id: string; name: string; email: string; group_id: string }[]
    }>(base + "/resources/authorization-subjects")
      .then((data) => {
        if (cancelled) return
        const tree = (parent?: string): AuthorizationGroupNode[] =>
          data.groups
            .filter((g) => (g.parent_id ?? undefined) === parent)
            .map((g) => ({
              value: g.id,
              labelKey: g.name,
              children: tree(g.id),
            }))
        setGroups(tree())
        setMembers(data.users.map((u) => ({ ...u, groupId: u.group_id })))
      })
      .catch((e) => {
        if (!cancelled) {
          showToast(
            requestErrorToast(e, {
              label: t("statistics.retry"),
              onClick: () => setRevision((value) => value + 1),
            })
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [revision, showToast, t])
  const flat = (nodes: AuthorizationGroupNode[]): AuthorizationGroupNode[] =>
    nodes.flatMap((n) => [n, ...flat(n.children ?? [])])
  return { groups, members, flatGroups: flat(groups), error: "" }
}

export async function listResources(
  path: string
): Promise<{ items: ResourceRow[] }> {
  const items: ResourceRow[] = []
  let cursor = ""
  const seen = new Set<string>()
  do {
    const page = await api<{ items: ResourceRow[]; next_cursor?: string }>(
      path +
        (cursor
          ? (path.includes("?") ? "&" : "?") +
            "cursor=" +
            encodeURIComponent(cursor)
          : "")
    )
    items.push(...page.items)
    cursor = page.next_cursor ?? ""
    if (cursor && seen.has(cursor)) throw new Error("资源分页游标重复")
    seen.add(cursor)
  } while (cursor)
  return { items }
}

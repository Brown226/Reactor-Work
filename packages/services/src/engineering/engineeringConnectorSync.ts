/**
 * 服务端工程软件连接器目录同步。
 *
 * 背景：11 个工程软件连接器（AutoCAD/Tekla/SAP2000/…）此前硬编码在
 * `mcp-link/registry.ts`，支持新软件或改 ProgID 都要发客户端版本。改为
 * 服务端下发「目录与发现规则」后，管理员在管理台改一次即可生效。
 *
 * 为什么落磁盘而不是运行时 fetch：工程目录有三个消费方，分布在两个进程——
 *   - 设置页「能力总览」/「环境检查」与市场页「连接器」：desktop main（经 IPC）
 *   - MCP 工具 `connect_engineering_software` 等 5 个：**独立 CLI 子进程**
 * 后者由 CLI 以 `process.execPath` 启动，不感知企业服务端，无法自己发请求。
 * 因此由 services 层同步到固定路径，三个消费方都读同一份文件——与
 * `server-skills` 完全同构（见 serverSkillsRoot.ts 的目录所有权说明）。
 *
 * 语义（对齐 server-skills 与 reactorPolicySync 的不变量）：
 *   - 未登录 / 无服务端地址 → **不清空**已下载的目录。失败不等于清空限制，
 *     否则一次掉线会让用户的工程能力整批消失。
 *   - 拉取成功 → 原子写（tmp + rename），避免读到半份 JSON。
 *   - 拉取失败 → 保留上一份。
 *   - 单飞：登录 / 启动 / 设置页三个触发点并发到达时只发一次请求。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { mkdir, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

import { USER_DATA_DIR_NAME } from "./userDataDir.js"
import type { IServerV2ReactorServerService } from "../reactor-server/index.js"

/**
 * 工程运行时自带的极简日志。
 *
 * 为什么不用 services 的 `createServiceLogger`：工程 MCP 服务由 CLI 以独立进程启动
 * （`process.execPath` + `mcp-server-main.js`），那条链路会 import `@zcode/shared`
 * 与 `#src/*` 映射，独立进程解析不到，服务启动即崩——模型侧因此看不到
 * `mcp__engineering__run_engineering_script` 等工具。
 *
 * 只写 stderr：stdio 传输下 stdout 是 JSON-RPC 帧，写日志会污染协议。
 */
function logEngineering(
  level: "debug" | "warn",
  message: string,
  fields?: Record<string, unknown>,
): void {
  const suffix = fields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : ""
  process.stderr.write(`[engineering] ${level} ${message}${suffix}\n`)
}

/** Error 直接 JSON 序列化会得到 `{}`，这里取可读信息。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 与服务端 `GET /api/v1/engineering/connectors` 的响应一一对应。 */
export interface EngineeringConnectorSpec {
  server: string
  productName: string
  exeName: string
  progId?: string
  bridge: string
  catalogId?: string
  /** 对应技能目录名（如 PKPM-Link）。建模内核没有本地 API 目录，靠它定位技能包。 */
  skillDir?: string
  /** 多条示例问法；客户端详情弹层逐条列出，点一下预填到新会话草稿。 */
  starters?: string[]
  featurePaths?: string[]
  exeEnvVars?: string[]
  rootEnvVars?: string[]
  note?: string
  hint?: string
}

export interface EngineeringConnectorCatalog {
  revision: string
  connectors: EngineeringConnectorSpec[]
  /** 最近一次成功同步的时间（ISO）。缺失表示老缓存或手工写入，按过期处理。 */
  fetchedAt?: string
}

/**
 * 目录新鲜度窗口：超过这个时长没能与服务端对齐，就不再允许新建连接。
 *
 * 为什么必须有：目录是本机可执行清单，服务端停用/收回授权后，旧文件仍然
 * 「看起来合法」。断网时不能无限期沿用旧授权，这是 fail-closed 的取舍。
 * 取 5 分钟是为了给轮询（60 秒）留足容错，又不至于让管理台的改动长时间不生效。
 */
export const ENGINEERING_CATALOG_TTL_MS = 5 * 60_000

/**
 * 当前目录是否已经过期。
 *
 * 三种情况要分开：
 *   - 没有缓存文件：这台机器从未与服务端对齐过（未登录 / 本地独立模式），
 *     没有服务端意见可遵循，按内置清单放行，**不算过期**。
 *   - 缓存有 fetchedAt 且在窗口内：新鲜。
 *   - 缓存存在但没有 fetchedAt，或超出窗口：过期。
 */
export function isEngineeringCatalogStale(
  now: number = Date.now(),
  ttlMs: number = ENGINEERING_CATALOG_TTL_MS,
): boolean {
  const catalog = readEngineeringConnectorCatalogSync()
  if (!catalog) return false
  const fetchedAt = Date.parse(catalog.fetchedAt ?? "")
  if (!Number.isFinite(fetchedAt)) return true
  return now - fetchedAt > ttlMs
}

/** 缓存文件里额外记录来源，便于诊断「这份目录是哪来的」。 */
interface CachedCatalog extends EngineeringConnectorCatalog {
  serverUrl?: string
  fetchedAt?: string
}

const CACHE_FILE_NAME = "connectors.json"
const CACHE_DIR_NAME = "engineering"

/**
 * 缓存文件路径的唯一所有者。
 *
 * 解析口径与 serverSkillsRoot 逐字一致：env `HOME`/`USERPROFILE` → `homedir()`，
 * 再拼 `USER_DATA_DIR_NAME`。写入方（本模块）与读取方（registry.ts）必须同一个
 * 目录，否则会出现「同步下来没人读」。
 */
export function resolveEngineeringConnectorCatalogPath(): string {
  const envHome = process.env.HOME?.trim() || process.env.USERPROFILE?.trim()
  const home = envHome && envHome.length > 0 ? envHome : homedir()
  return join(home, USER_DATA_DIR_NAME, CACHE_DIR_NAME, CACHE_FILE_NAME)
}

/**
 * 同步读取缓存目录，供 registry.ts 在模块加载期使用。
 *
 * 任何异常（文件不存在、JSON 损坏、字段不符）一律返回 null，让调用方回退到
 * 内置默认——工程能力不能因为一个坏缓存文件就整体不可用。这与 CONTRACT.md 的
 * 「读注册表失败一律静默降级」是同一原则。
 */
export function readEngineeringConnectorCatalogSync(): EngineeringConnectorCatalog | null {
  let raw: string
  try {
    raw = readFileSync(resolveEngineeringConnectorCatalogPath(), "utf8")
  } catch {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    return normalizeCatalog(parsed)
  } catch {
    return null
  }
}

/**
 * 「本机已登录企业服务端」的跨进程标记文件。
 *
 * 为什么需要落盘：登录态只在主进程内存里，而真正发起连接的是 CLI 子进程
 * （`mcp-server-main.js`），它看不到主进程的布尔值。没有这个标记，登录后
 * 一次同步都没成功时，子进程会按出厂清单放行——管理台停用等于没停用。
 *
 * 语义：标记存在 = 这台机器必须按服务端目录走；目录缺失即「无授权」，
 * 不再回退内置清单。登出时删标记，恢复本地独立用法。
 */
const CATALOG_REQUIRED_MARKER = "catalog-required"

export function resolveEngineeringCatalogRequiredPath(): string {
  return join(dirname(resolveEngineeringConnectorCatalogPath()), CATALOG_REQUIRED_MARKER)
}

/** 登录成功写标记、登出删除；写失败只影响跨进程收紧，不影响登录本身。 */
export function setEngineeringCatalogRequired(required: boolean): void {
  const path = resolveEngineeringCatalogRequiredPath()
  try {
    if (required) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, `${new Date().toISOString()}\n`, "utf8")
    } else {
      rmSync(path, { force: true })
    }
  } catch (error) {
    logEngineering("warn", "工程连接器目录标记写入失败", { error: describeError(error) })
  }
}

export function isEngineeringCatalogRequired(): boolean {
  try {
    return existsSync(resolveEngineeringCatalogRequiredPath())
  } catch {
    return false
  }
}

/** 校验并裁剪服务端/缓存返回的形状；非法条目逐条丢弃，不整份失败。 */
export function normalizeCatalog(value: unknown): EngineeringConnectorCatalog | null {
  if (!value || typeof value !== "object") return null
  const record = value as Record<string, unknown>
  const rawConnectors = record.connectors
  if (!Array.isArray(rawConnectors)) return null
  const connectors: EngineeringConnectorSpec[] = []
  for (const item of rawConnectors) {
    if (!item || typeof item !== "object") continue
    const entry = item as Record<string, unknown>
    const server = text(entry.server)
    const exeName = text(entry.exeName)
    const bridge = text(entry.bridge)
    // 这三项缺任何一项客户端都无法发现安装，条目无意义。
    if (!server || !exeName || !bridge) continue
    connectors.push({
      server,
      productName: text(entry.productName) || server,
      exeName,
      ...(text(entry.progId) ? { progId: text(entry.progId) } : {}),
      bridge,
      ...(text(entry.catalogId) ? { catalogId: text(entry.catalogId) } : {}),
      ...(text(entry.skillDir) ? { skillDir: text(entry.skillDir) } : {}),
      ...optionalList(entry.featurePaths, "featurePaths"),
      ...optionalList(entry.exeEnvVars, "exeEnvVars"),
      ...optionalList(entry.rootEnvVars, "rootEnvVars"),
      ...optionalList(entry.starters, "starters"),
      ...(text(entry.note) ? { note: text(entry.note) } : {}),
      ...(text(entry.hint) ? { hint: text(entry.hint) } : {}),
    })
  }
  return {
    revision: text(record.revision),
    connectors,
    ...(text(record.fetchedAt) ? { fetchedAt: text(record.fetchedAt) } : {}),
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function optionalList<K extends string>(
  value: unknown,
  key: K,
): { [P in K]?: string[] } {
  if (!Array.isArray(value)) return {}
  const items = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
  return items.length > 0 ? ({ [key]: items } as { [P in K]?: string[] }) : {}
}

export interface IEngineeringConnectorSyncService {
  /** 拉取并落缓存（单飞）；未登录时保留既有缓存。 */
  refresh(): Promise<EngineeringConnectorCatalog | null>
  /** 只读视图（不发起网络）。 */
  getCached(): EngineeringConnectorCatalog | null
}

export function createServerV2EngineeringConnectorSync(options: {
  reactorServer: Pick<IServerV2ReactorServerService, "withSession" | "getClient">
  /** 仅测试注入。 */
  catalogPath?: string
  /**
   * 目录落盘成功后的回调；生产由 node.ts 注入
   * `invalidateEngineeringFactories`，让注册表下次连接重读目录。
   * 这里用回调而不是直接 import registry：registry 依赖 node:fs 的链路
   * 与同步器同层，直接引用会形成模块环。
   */
  onCatalogUpdated?: () => void
}): IEngineeringConnectorSyncService {
  const catalogPath =
    options.catalogPath ?? resolveEngineeringConnectorCatalogPath()
  const onCatalogUpdated = options.onCatalogUpdated
  let pending: Promise<EngineeringConnectorCatalog | null> | null = null

  async function requestCatalog(): Promise<unknown> {
    // 复用服务端的鉴权与 401 轮换语义：withSession 负责取有效 token，
    // 这里只把 token 传给底层 client 发这一个新端点的请求。
    return await options.reactorServer.withSession(async (session) => {
      const client = await options.reactorServer.getClient()
      return await client.engineeringConnectors(session.accessToken)
    })
  }

  async function refreshOnce(): Promise<EngineeringConnectorCatalog | null> {
    let payload: unknown
    try {
      payload = await requestCatalog()
    } catch (error) {
      // 未登录是正常态（未启用企业服务端 / 已登出）：保留既有缓存。
      logEngineering("debug", "工程连接器目录拉取跳过", { error: describeError(error) })
      return readEngineeringConnectorCatalogSync()
    }
    const catalog = normalizeCatalog(payload)
    if (!catalog) {
      logEngineering("warn", "工程连接器目录形状无效，保留上一份")
      return readEngineeringConnectorCatalogSync()
    }
    // 内容没变就别触发工厂重建：轮询每分钟一次，重建会让新连接重新探测安装，
    // 也让「下架回收」的副作用多跑一遍。落盘照旧，fetchedAt 必须向前走，
    // 否则过期判定会把一份其实刚校验过的目录判成 stale。
    const previous = readEngineeringConnectorCatalogSync()
    const changed = !previous || !catalog.revision || previous.revision !== catalog.revision
    const cached: CachedCatalog = {
      ...catalog,
      fetchedAt: new Date().toISOString(),
    }
    try {
      await mkdir(dirname(catalogPath), { recursive: true })
      const tmp = `${catalogPath}.tmp`
      await writeFile(tmp, `${JSON.stringify(cached, null, 2)}\n`, "utf8")
      await rename(tmp, catalogPath)
      // 目录变了：让注册表的惰性工厂表重建，否则已运行的长会话会一直用旧清单。
      // 已建立的连接实例不受影响（activeLinks 独立持有），只有新连接走新表。
      if (changed) onCatalogUpdated?.()
    } catch (error) {
      // 落盘失败不影响本次会话：内存里没有第二份状态，读路径会回退到旧文件。
      logEngineering("warn", "工程连接器目录落盘失败", { error: describeError(error) })
    }
    return cached
  }

  return {
    async refresh() {
      if (!pending) {
        pending = refreshOnce().finally(() => {
          pending = null
        })
      }
      return await pending
    },
    getCached() {
      return readEngineeringConnectorCatalogSync()
    },
  }
}

/**
 * 本机工程软件连接器的类型与表单值转换。
 *
 * 放在 lib 而不是页面内：管理台表单、提交载荷、以及后续可能的下发预览
 * 都需要同一套字段定义，重复一份会让「表单能填的」和「下发能用的」漂移。
 */

/**
 * 连接器传输类型。
 *
 * remote = 远端 MCP 服务（服务端代理，现有行为）。
 * local  = 本机工程软件（AutoCAD/Tekla/…）。执行发生在用户机器上
 *          （stdio MCP server + Python Dispatch 本机 COM 对象），服务端只下发
 *          「有哪些软件、怎么发现安装、走什么接口」，网关会明确拒绝代理。
 */
export type ConnectorTransport = "remote" | "local"

/** 工程软件桥接方式，与客户端 DesktopServerSpec.bridge 一一对应。 */
export type LocalBridgeKind = "com" | "dotnet" | "http" | "ruby" | "python" | "mcp"

/** 管理台表单里的 local_spec 草稿；数组字段用换行分隔的文本编辑。 */
export type LocalSpecDraft = {
  server: string
  productName: string
  exeName: string
  progId: string
  bridge: LocalBridgeKind
  catalogId: string
  /** 技能目录名（如 PKPM-Link）。建模内核没有本地 API 目录，靠它定位技能包。 */
  skillDir: string
  /** 多条示例问法，每行一条；客户端详情弹层逐条列出、点一下预填草稿。 */
  starters: string
  featurePaths: string
  exeEnvVars: string
  rootEnvVars: string
  note: string
  hint: string
}

export const EMPTY_LOCAL_SPEC: LocalSpecDraft = {
  server: "",
  productName: "",
  exeName: "",
  progId: "",
  bridge: "com",
  catalogId: "",
  skillDir: "",
  starters: "",
  featurePaths: "",
  exeEnvVars: "",
  rootEnvVars: "",
  note: "",
  hint: "",
}

export const LOCAL_BRIDGE_OPTIONS: { value: LocalBridgeKind; label: string }[] = [
  { value: "com", label: "COM" },
  { value: "dotnet", label: ".NET" },
  { value: "http", label: "本地 HTTP API" },
  { value: "ruby", label: "Ruby 插件" },
  { value: "python", label: "自带 Python" },
  { value: "mcp", label: "MCP（建模内核）" },
]

/** 换行分隔的文本框 ↔ 数组。空行与首尾空白一律丢弃。 */
export function linesToList(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

function listToLines(value: unknown): string {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string").join("\n")
    : ""
}

/** 把库里的 local_spec 还原成表单草稿。 */
export function toLocalSpecDraft(raw: unknown): LocalSpecDraft {
  const spec =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const text = (key: string) =>
    typeof spec[key] === "string" ? (spec[key] as string) : ""
  const bridge = text("bridge") as LocalBridgeKind
  return {
    server: text("server"),
    productName: text("productName"),
    exeName: text("exeName"),
    progId: text("progId"),
    bridge: LOCAL_BRIDGE_OPTIONS.some((option) => option.value === bridge)
      ? bridge
      : "com",
    catalogId: text("catalogId"),
    skillDir: text("skillDir"),
    starters: listToLines(spec.starters),
    featurePaths: listToLines(spec.featurePaths),
    exeEnvVars: listToLines(spec.exeEnvVars),
    rootEnvVars: listToLines(spec.rootEnvVars),
    note: text("note"),
    hint: text("hint"),
  }
}

/** 草稿 → 提交给服务端的 local_spec（省略空字段，保持载荷干净）。 */
export function localSpecPayload(
  draft: LocalSpecDraft
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    exeName: draft.exeName.trim(),
    bridge: draft.bridge,
  }
  const optionalText = (key: keyof LocalSpecDraft) => {
    const value = String(draft[key]).trim()
    if (value) payload[key] = value
  }
  optionalText("server")
  optionalText("productName")
  optionalText("progId")
  optionalText("catalogId")
  optionalText("skillDir")
  optionalText("note")
  optionalText("hint")
  for (const key of ["featurePaths", "exeEnvVars", "rootEnvVars", "starters"] as const) {
    const items = linesToList(draft[key])
    if (items.length > 0) payload[key] = items
  }
  return payload
}

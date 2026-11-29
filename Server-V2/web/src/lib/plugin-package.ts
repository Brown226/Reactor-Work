import type JSZipType from "jszip"
import type { JSZipObject } from "jszip"

/**
 * 插件包前端预检。
 *
 * 目的不是替代服务端校验（服务端 reactor/pluginmarket/package.go 才是权威），
 * 而是在上传前就把「这个 ZIP 能不能被客户端装上」反馈给管理员：
 * 客户端只认 .zcode-plugin / .claude-plugin / .codex-plugin 下的 plugin.json，
 * 且 name 必须匹配 ^[a-z0-9][a-z0-9._-]{0,127}$。若等到上传后才报错，
 * 管理员看到的是服务端错误码，很难自己定位到包结构问题。
 */

const MAX_PACKAGE_SIZE = 200 * 1024 * 1024
const MAX_UNPACKED_SIZE = 512 * 1024 * 1024
const MAX_MANIFEST_SIZE = 1024 * 1024

/** 与客户端 PLUGIN_NAME_PATTERN 完全一致。 */
const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/

/** 客户端认可的清单目录，按优先级排列。 */
const MANIFEST_DIRS = [".zcode-plugin", ".claude-plugin", ".codex-plugin"] as const

export type PluginPackageErrorCode =
  | "fileTooLarge"
  | "invalidZip"
  | "unsafePath"
  | "symlink"
  | "unpackedTooLarge"
  | "missingManifest"
  | "manifestTooLarge"
  | "invalidManifest"
  | "invalidName"
  | "emptyArchive"

export class PluginPackageError extends Error {
  code: PluginPackageErrorCode

  constructor(code: PluginPackageErrorCode) {
    super(code)
    this.name = "PluginPackageError"
    this.code = code
  }
}

export type PluginPackageAnalysis = {
  name: string
  version: string
  description: string
  author: string
  homepage: string
  keywords: string[]
  manifestPath: string
  fileCount: number
  unpackedSize: number
}

type SizedZipObject = JSZipObject & {
  _data?: { uncompressedSize?: number }
}

function unixPermissions(entry: JSZipObject): number {
  if (typeof entry.unixPermissions === "number") return entry.unixPermissions
  if (typeof entry.unixPermissions === "string") {
    return Number.parseInt(entry.unixPermissions, 8)
  }
  return 0
}

function isUnsafePath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/")
  const segments = normalized.split("/")
  return (
    normalized.includes("\0") ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:\//.test(normalized) ||
    segments.includes("..")
  )
}

function isMeaningfulPath(path: string): boolean {
  return (
    !path.startsWith("__MACOSX/") &&
    !path.endsWith("/.DS_Store") &&
    path !== ".DS_Store"
  )
}

/** 按客户端优先级找清单：目录前缀匹配任意深度（客户端 stripRoot 会剥掉一层顶层目录）。 */
function findManifestEntry(entries: JSZipObject[]): JSZipObject | undefined {
  for (const dir of MANIFEST_DIRS) {
    const exact = entries.find((entry) => entry.name === `${dir}/plugin.json`)
    if (exact) return exact
    const nested = entries
      .filter((entry) => entry.name.endsWith(`/${dir}/plugin.json`))
      // 路径最短的候选优先：顶层清单胜过嵌套目录里的同名文件。
      .sort((a, b) => a.name.length - b.name.length)
    if (nested.length > 0) return nested[0]
  }
  return undefined
}

function normalizeAuthor(value: unknown): string {
  if (typeof value === "string") return value.trim()
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const name = (value as { name?: unknown }).name
    if (typeof name === "string") return name.trim()
  }
  return ""
}

function normalizeKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== "string") continue
    const text = item.trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    result.push(text)
    if (result.length >= 32) break
  }
  return result
}

export async function inspectPluginPackage(
  file: File
): Promise<PluginPackageAnalysis> {
  if (file.size > MAX_PACKAGE_SIZE) {
    throw new PluginPackageError("fileTooLarge")
  }

  const { default: JSZip } = await import("jszip")
  let archive: JSZipType
  try {
    archive = await JSZip.loadAsync(await file.arrayBuffer(), {
      createFolders: true,
    })
  } catch {
    throw new PluginPackageError("invalidZip")
  }

  const allEntries = Object.values(archive.files)
  for (const entry of allEntries) {
    if (isUnsafePath(entry.unsafeOriginalName ?? entry.name)) {
      throw new PluginPackageError("unsafePath")
    }
    if ((unixPermissions(entry) & 0o170000) === 0o120000) {
      throw new PluginPackageError("symlink")
    }
  }

  const files = allEntries.filter(
    (entry) => !entry.dir && isMeaningfulPath(entry.name)
  )
  if (files.length === 0) {
    throw new PluginPackageError("emptyArchive")
  }

  const unpackedSize = files.reduce(
    (total, entry) => total + ((entry as SizedZipObject)._data?.uncompressedSize ?? 0),
    0
  )
  if (unpackedSize > MAX_UNPACKED_SIZE) {
    throw new PluginPackageError("unpackedTooLarge")
  }

  const manifestEntry = findManifestEntry(files)
  if (!manifestEntry) {
    throw new PluginPackageError("missingManifest")
  }
  const manifestText = await manifestEntry.async("string")
  if (manifestText.length > MAX_MANIFEST_SIZE) {
    throw new PluginPackageError("manifestTooLarge")
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(manifestText)
  } catch {
    throw new PluginPackageError("invalidManifest")
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PluginPackageError("invalidManifest")
  }
  const manifest = parsed as Record<string, unknown>
  const name = typeof manifest.name === "string" ? manifest.name.trim() : ""
  if (!PLUGIN_NAME_PATTERN.test(name)) {
    throw new PluginPackageError("invalidName")
  }

  return {
    name,
    // 客户端把缺失版本当 0.0.0，这里保持一致，避免两边显示不同。
    version:
      typeof manifest.version === "string" && manifest.version.trim()
        ? manifest.version.trim()
        : "0.0.0",
    description:
      typeof manifest.description === "string" ? manifest.description.trim() : "",
    author: normalizeAuthor(manifest.author),
    homepage: typeof manifest.homepage === "string" ? manifest.homepage.trim() : "",
    keywords: normalizeKeywords(manifest.keywords),
    manifestPath: manifestEntry.name,
    fileCount: files.length,
    unpackedSize,
  }
}

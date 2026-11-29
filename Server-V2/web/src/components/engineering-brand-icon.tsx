/**
 * 本机工程软件图标：品牌 glyph > 首字母色块。
 *
 * 与桌面端的 `packages/ui/src/components/connectorIcons.tsx` 同一套视觉规则，
 * 但管理台不能跨包 import，因此这里只实现「path 类品牌 + 首字母回退」两档
 * （位图资产在桌面包内，管理台用不到）。
 *
 * 为什么需要：连接器列表原来对所有 system 连接器一律画通用 MCP 图标，
 * 11 个工程软件长得一模一样，管理员无法一眼分辨是哪一个。
 */
import { BRAND_GLYPH_CLASS, BRAND_PATHS } from "@/lib/engineering-brand-icons"
import { cn } from "@/lib/utils"

/**
 * 首字母色块的稳定配色。
 *
 * 按 server 名哈希取色，保证同一产品每次渲染同色（不随渲染顺序或数据顺序变化）。
 */
const FALLBACK_COLORS = [
  "bg-sky-500/15 text-sky-600 dark:text-sky-300",
  "bg-violet-500/15 text-violet-600 dark:text-violet-300",
  "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300",
  "bg-amber-500/15 text-amber-600 dark:text-amber-300",
  "bg-rose-500/15 text-rose-600 dark:text-rose-300",
  "bg-teal-500/15 text-teal-600 dark:text-teal-300",
] as const

function hashServer(server: string): number {
  // FNV-1a 的简化版：只要稳定且分布均匀，不需要密码学强度。
  let hash = 0x811c9dc5
  for (let index = 0; index < server.length; index += 1) {
    hash ^= server.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return Math.abs(hash)
}

/** 从产品名取一个到两个字符作为首字母标记。 */
function initialsOf(productName: string): string {
  const trimmed = productName.trim()
  if (!trimmed) return "?"
  // 中文名取首字；拉丁名取每个词的首字母（最多两个）。
  if (/[\u4e00-\u9fff]/.test(trimmed[0] ?? "")) return trimmed.slice(0, 1)
  const words = trimmed.split(/[\s/（）()]+/).filter(Boolean)
  const letters = words.slice(0, 2).map((word) => word[0]?.toUpperCase() ?? "")
  return letters.join("") || trimmed.slice(0, 1).toUpperCase()
}

export function EngineeringBrandIcon({
  server,
  productName,
  className,
}: {
  server?: string
  productName: string
  className?: string
}) {
  const key = (server ?? "").trim().toLowerCase()
  const paths = key ? BRAND_PATHS[key] : undefined
  const glyphClass = key ? BRAND_GLYPH_CLASS[key] : undefined

  if (paths && glyphClass) {
    // 中性面 + 品牌色 glyph，与桌面端「白底彩色 logo」一致；深色主题另给提亮色。
    return (
      <span
        className={cn(
          "inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-background ring-1 ring-border",
          className
        )}
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 24 24"
          fill="currentColor"
          className={cn("size-5", glyphClass)}
        >
          {paths.map((path, index) => (
            <path key={index} d={path} />
          ))}
        </svg>
      </span>
    )
  }

  const color =
    FALLBACK_COLORS[hashServer(key || productName) % FALLBACK_COLORS.length]
  return (
    <span
      className={cn(
        "inline-flex size-9 shrink-0 items-center justify-center rounded-md text-sm font-medium",
        color,
        className
      )}
      aria-hidden="true"
    >
      {initialsOf(productName)}
    </span>
  )
}

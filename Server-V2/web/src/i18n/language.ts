export const DEFAULT_LANGUAGE = "en-US"
export const LANGUAGE_STORAGE_KEY = "monkeyai-admin-language"

// 内网交付只保留中英：上游带来的日/韩/俄/西/法/德/阿/繁中表已移除，
// 减少后续上游 i18n 变更的补齐成本。
export const LANGUAGE_OPTIONS = [
  { value: "en-US", label: "English" },
  { value: "zh-CN", label: "简体中文" },
] as const

export type SupportedLanguage = (typeof LANGUAGE_OPTIONS)[number]["value"]

export const SUPPORTED_LANGUAGES = LANGUAGE_OPTIONS.map(
  (language) => language.value
)

export function isSupportedLanguage(
  language: string | null
): language is SupportedLanguage {
  return SUPPORTED_LANGUAGES.includes(language as SupportedLanguage)
}

export function matchSupportedLanguage(
  language: string
): SupportedLanguage | null {
  const normalized = language.trim().replaceAll("_", "-").toLowerCase()
  const exactMatch = LANGUAGE_OPTIONS.find(
    (option) => option.value.toLowerCase() === normalized
  )

  if (exactMatch) {
    return exactMatch.value
  }

  if (normalized === "zh" || normalized.startsWith("zh-")) {
    // 繁体中文表已随语言精简移除，zh-Hant/zh-TW 等变体统一落到简体。
    return "zh-CN"
  }

  const languageMatches: ReadonlyArray<
    readonly [languageCode: string, supportedLanguage: SupportedLanguage]
  > = [["en", "en-US"]]

  for (const [languageCode, supportedLanguage] of languageMatches) {
    if (
      normalized === languageCode ||
      normalized.startsWith(`${languageCode}-`)
    ) {
      return supportedLanguage
    }
  }

  return null
}

export function detectBrowserLanguage(
  languages: readonly string[]
): SupportedLanguage {
  for (const language of languages) {
    const match = matchSupportedLanguage(language)
    if (match) {
      return match
    }
  }

  return DEFAULT_LANGUAGE
}

export function getLanguageDirection(): "ltr" | "rtl" {
  // 阿拉伯语表已移除，当前所有支持的语言均为 LTR。
  // 保留函数是为了 document.documentElement.dir 的调用点稳定（未来加 RTL 语言时在这里判断）。
  return "ltr"
}

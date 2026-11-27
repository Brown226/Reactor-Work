/**
 * [本地定制] 语言标签归一化（多语言包，上游 0.3.5 #1315）。
 *
 * 为什么独立成 TS 模块：`shell/locale.js` 是上游移植的 JS 壳（在 vendor-shims 里
 * 声明为 ambient），E2E 与适配层要引用归一化逻辑时没有类型。这里放纯函数，
 * 由 `shell/locale.js` 与测试共同引用，避免两处各写一份规则。
 *
 * 为什么需要归一化：`i18n.js` 的 `installLocale` 按标签注册字典，标签对不上就
 * **静默回退英文**。把 BCP-47 的常见变体（zh-CN / zh-Hant / ja-JP…）归一过来，
 * 避免「用户选了繁体却看到英文」。
 */

/** 支持的语言标签（上游 0.3.5 的六种 + 原有的 zh / en）。 */
export const SUPPORTED_LOCALES = ["zh", "zh-tw", "ja", "ko", "es", "fr", "de"] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number] | "en";

/** 把任意语言标签归一到受支持的标签；不认识的一律回退 en。 */
export function normalizeLocale(tag: unknown): SupportedLocale {
  // 先统一分隔符：BCP-47 用 `-`，但 POSIX/Java 环境常给 `zh_TW`。
  // 只匹配 `-` 会让 `zh_TW` 落到简体分支，用户看到简体而非繁体。
  const lower = String(tag ?? "")
    .trim()
    .toLowerCase()
    .replace(/_/gu, "-");
  if (lower === "") return "en";
  // 繁体优先判：zh-TW / zh-HK / zh-MO / zh-Hant 都归到 zh-tw。
  if (/^zh-(tw|hk|mo|hant)/u.test(lower)) return "zh-tw";
  if (/^zh\b/u.test(lower)) return "zh";
  const primary = lower.split("-")[0] ?? "";
  return (SUPPORTED_LOCALES as readonly string[]).includes(primary)
    ? (primary as SupportedLocale)
    : "en";
}

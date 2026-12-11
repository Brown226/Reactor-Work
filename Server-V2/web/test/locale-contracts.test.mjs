import assert from "node:assert/strict"
import test from "node:test"

import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import { enUS } from "../src/i18n/locales/en-US.ts"
import { zhCN } from "../src/i18n/locales/zh-CN.ts"

const locales = {
  "en-US": enUS,
  "zh-CN": zhCN,
}
const pages = [
  "experts",
  "knowledgeBases",
  "rules",
  "skills",
  "tools",
  "otherSettings",
  "realtimeStatus",
  "taskHistory",
  "billingDetails",
  "billingSettings",
  "clientDevices",
]

function leafKeys(value, prefix) {
  return Object.entries(value)
    .flatMap(([key, child]) => {
      const path = prefix + "." + key
      return child !== null && typeof child === "object"
        ? leafKeys(child, path)
        : [path]
    })
    .sort()
}

test("各语言的统计和管理页面词条与英文基准一致", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const locale = locales[lang]
    assert.ok(locale, lang)
    assert.match(locale.audit.targets.connector_credential, /\S/, lang)
    const { quotaRefresh, groupQuota } = locale.pages.billingSettings
    assert.ok(quotaRefresh.resetSuccess.includes("{{count}}"), lang)
    assert.ok(groupQuota.remaining.includes("{{credits}}"), lang)
    assert.deepEqual(
      leafKeys(locale.statistics, "statistics"),
      leafKeys(enUS.statistics, "statistics"),
      lang
    )
    for (const page of pages) {
      const path = "pages." + page
      assert.ok(locale.pages[page], lang + ": " + path)
      assert.deepEqual(
        leafKeys(locale.pages[page], path),
        leafKeys(enUS.pages[page], path),
        lang + ": " + path
      )
    }
  }
})

test("各语言模型页包含重排模型词条", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const locale = locales[lang]
    assert.ok(locale, lang)
    assert.match(locale.pages.models.rerankKind, /\S/, lang)
    assert.match(locale.pages.models.rerankHint, /\S/, lang)
  }
})

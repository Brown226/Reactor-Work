// The part of DSH's locale service that the plugin's copy (ds-bot/src/client/i18n.js)
// uses: it registers its dictionary and translates through a bound namespace.
//
// [本地定制] 语言标签归一化在 `../adapters/localeTag.ts`（纯函数、有类型），
// 这里只做 re-export，让上游壳与适配层共用同一份规则。
import { normalizeLocale } from "../adapters/localeTag.js";

export { normalizeLocale };

const fill = (text, params) => (params
  ? text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
  : text)

export function createLocale(tag) {
  const active = normalizeLocale(tag)
  const dictionaries = new Map()
  return {
    getLocale: () => ({ active }),
    register(namespace, language, dictionary) {
      const key = `${namespace}:${language}`
      dictionaries.set(key, dictionary)
      return () => { dictionaries.delete(key) }
    },
    bind: namespace => (key, params) => fill(dictionaries.get(`${namespace}:${active}`)?.[key] ?? key, params),
  }
}

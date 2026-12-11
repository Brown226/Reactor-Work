import i18n from "i18next"
import { initReactI18next } from "react-i18next"

import { enUS } from "@/i18n/locales/en-US"
import { zhCN } from "@/i18n/locales/zh-CN"
import {
  DEFAULT_LANGUAGE,
  detectBrowserLanguage,
  getLanguageDirection,
  isSupportedLanguage,
  LANGUAGE_STORAGE_KEY,
  matchSupportedLanguage,
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from "@/i18n/language"

export {
  DEFAULT_LANGUAGE,
  detectBrowserLanguage,
  getLanguageDirection,
  isSupportedLanguage,
  LANGUAGE_OPTIONS,
  LANGUAGE_STORAGE_KEY,
  matchSupportedLanguage,
  type SupportedLanguage,
} from "@/i18n/language"

function readStoredLanguage(): SupportedLanguage | null {
  try {
    const storedLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY)
    return isSupportedLanguage(storedLanguage) ? storedLanguage : null
  } catch {
    return null
  }
}

const browserLanguages =
  navigator.languages.length > 0 ? navigator.languages : [navigator.language]
const initialLanguage =
  readStoredLanguage() ?? detectBrowserLanguage(browserLanguages)

void i18n.use(initReactI18next).init({
  resources: {
    "en-US": { translation: enUS },
    "zh-CN": { translation: zhCN },
  },
  lng: initialLanguage,
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: SUPPORTED_LANGUAGES,
  load: "currentOnly",
  interpolation: {
    escapeValue: false,
  },
})

function applyDocumentLanguage(language: string) {
  const resolvedLanguage = matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE

  document.documentElement.lang = resolvedLanguage
  document.documentElement.dir = getLanguageDirection()
}

applyDocumentLanguage(initialLanguage)
i18n.on("languageChanged", applyDocumentLanguage)

export async function changeLanguage(language: SupportedLanguage) {
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language)
  } catch {
    // The language can still change when storage is unavailable.
  }
  await i18n.changeLanguage(language)
}

export default i18n

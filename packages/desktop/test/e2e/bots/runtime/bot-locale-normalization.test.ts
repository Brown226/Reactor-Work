import { normalizeLocale } from "../../../../../ui/src/bot/adapters/localeTag.js";

/**
 * BOT-E2E-I18N-01：语言标签归一化（上游 0.3.5 #1315 的六语言）。
 *
 * 真实风险：`i18n.js` 的 `installLocale` 按标签注册字典，标签对不上就**静默回退英文**。
 * 用户把系统语言设成 zh-Hant / ja-JP 时，如果归一化漏了，界面会莫名其妙变成英文，
 * 而日志里什么也没有。这里锁定归一化契约。
 */
describe("BOT-E2E-I18N-01 locale tag normalization", () => {
  it("keeps the base tags", () => {
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("zh")).toBe("zh");
    expect(normalizeLocale("ja")).toBe("ja");
    expect(normalizeLocale("ko")).toBe("ko");
    expect(normalizeLocale("es")).toBe("es");
    expect(normalizeLocale("fr")).toBe("fr");
    expect(normalizeLocale("de")).toBe("de");
  });

  it("routes every Traditional Chinese variant to zh-tw", () => {
    for (const tag of ["zh-TW", "zh-HK", "zh-MO", "zh-Hant", "zh-Hant-TW", "ZH-TW"]) {
      expect(normalizeLocale(tag)).toBe("zh-tw");
    }
  });

  it("routes Simplified Chinese variants to zh", () => {
    for (const tag of ["zh-CN", "zh-Hans", "zh-SG", "zh-Hans-CN"]) {
      expect(normalizeLocale(tag)).toBe("zh");
    }
  });

  it("drops the region subtag for the other languages", () => {
    expect(normalizeLocale("ja-JP")).toBe("ja");
    expect(normalizeLocale("ko-KR")).toBe("ko");
    expect(normalizeLocale("es-419")).toBe("es");
    expect(normalizeLocale("fr-CA")).toBe("fr");
    expect(normalizeLocale("de-AT")).toBe("de");
  });

  it("accepts underscore separators", () => {
    expect(normalizeLocale("zh_TW")).toBe("zh-tw");
    expect(normalizeLocale("ja_JP")).toBe("ja");
  });

  it("falls back to en for anything unsupported", () => {
    expect(normalizeLocale("pt-BR")).toBe("en");
    expect(normalizeLocale("ru")).toBe("en");
    expect(normalizeLocale("")).toBe("en");
    expect(normalizeLocale(undefined)).toBe("en");
    expect(normalizeLocale("   ")).toBe("en");
  });
});

/**
 * 市场分类 chips 的派生逻辑。
 *
 * 词表以服务端为准：chips 来自 `category` 与 `tags`，客户端不维护固定分类表。
 * 之所以两者都收：服务端管理台的策展分类（curation.category / preset.category）
 * 在实际数据里经常为空（本地测试库 10 个技能、1 个专家，0 条有分类），
 * 「分类」实际由资源标签承载；只取 category 会让筛选栏只剩「全部」。
 * 服务端新增、改名或下架分类后，下一次目录同步即反映到 chips，不需要发版。
 *
 * 大小写归并：管理台分类是自由文本，`Office` 与 `office` 视为同一分类，
 * 展示用首次出现的写法，避免 chips 出现只差大小写的重复项。
 *
 * 排序：按该分类下的条目数降序，同数量按名称排序，保证「大分类靠前、顺序稳定」。
 * 没有任何条目的分类不出现——空分类对用户没有意义。
 */
export function deriveCategories(
  entries: ReadonlyArray<readonly (string | null | undefined)[]>,
  locale: string,
): string[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const fields of entries) {
    // 同一条目重复出现同一分类只计一次，避免双计把排序拉偏。
    const seen = new Set<string>();
    for (const raw of fields) {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!value) continue;
      const key = value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const existing = counts.get(key);
      if (existing) existing.count += 1;
      else counts.set(key, { label: value, count: 1 });
    }
  }
  const collator = new Intl.Collator(locale);
  const ordered = [...counts.values()]
    .sort((left, right) => right.count - left.count || collator.compare(left.label, right.label))
    .map((entry) => entry.label);
  return ["all", ...ordered];
}

/**
 * 一个条目的分类集合 = `category` + 全部标签。
 *
 * 客户端口径：标签**等价于**分类（管理台的分类筛选在服务端也是走标签），
 * 所以两者合成一份、去重且忽略大小写，`category` 排在前面，展示沿用先出现的写法。
 */
export function collectEntryCategories(
  category: string | null | undefined,
  tags: readonly string[],
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of [category ?? "", ...tags]) {
    const value = raw.trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

/**
 * 分类码 → 文案 key。词表本身在服务端（管理台自由填写的 `category`），
 * 这里只翻译历史上用过的英文码；映射外的值返回 undefined，调用方原样显示——
 * 管理台直接写中文时那就是最终文案，不必再维护一份两端同步的字典。
 */
const CATEGORY_LABEL_IDS = new Map<string, string>([
  ["all", "marketplace.category.all"],
  ["office", "marketplace.category.office"],
  ["dev", "marketplace.category.dev"],
  ["data", "marketplace.category.data"],
  ["content", "marketplace.category.content"],
  ["other", "marketplace.category.other"],
]);

export function resolveMarketplaceCategoryLabelId(code: string): string | undefined {
  return CATEGORY_LABEL_IDS.get(code.trim().toLowerCase());
}

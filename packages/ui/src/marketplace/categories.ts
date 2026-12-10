/**
 * 市场分类 chips 的派生逻辑。
 *
 * 词表以服务端为准：管理台在技能/专家上写的 `category` 与 `tags` 就是 chips 的全部来源，
 * 客户端不再维护固定分类表。这样服务端新增、改名或下架分类后，下一次目录同步就会
 * 反映到 chips 上，不需要发版。
 *
 * 排序：按该分类下的条目数降序，同数量按名称排序，保证「大分类靠前、顺序稳定」。
 * 没有任何条目的分类不出现——空分类对用户没有意义。
 */
export function deriveCategories(
  entries: ReadonlyArray<readonly (string | null | undefined)[]>,
  locale: string,
): string[] {
  const counts = new Map<string, number>();
  for (const fields of entries) {
    // 同一条目同时带 category 和 tag 时只计一次，避免双计把排序拉偏。
    const seen = new Set<string>();
    for (const raw of fields) {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!value || seen.has(value)) continue;
      seen.add(value);
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  const collator = new Intl.Collator(locale);
  const ordered = [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || collator.compare(left[0], right[0]))
    .map(([value]) => value);
  return ["all", ...ordered];
}

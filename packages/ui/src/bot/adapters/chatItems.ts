/**
 * chat 条目的稳定 key 与增量切片。
 *
 * 这些函数同时被 `botStore.ts`（增量屏计算）和视图侧复用；拆出来只为守住
 * `botStore.ts` 的单文件行数上限（oxlint `max-lines` 800）。
 */
import type { DsBotChatItem } from "./botStore.js";

/** 消息在 DS-Bot item 形状里的稳定 key：有 id 用 id，否则退回 时间+文本。 */
export function itemKeyOf(item: DsBotChatItem): string {
  return item.id ? `id:${item.id}` : `t:${item.time ?? 0}:${item.text ?? ""}`;
}

export function lastKeyOf(items: DsBotChatItem[]): string {
  return items.length > 0 ? itemKeyOf(items[items.length - 1]!) : "";
}

/** seen 之后的所有条目（按 key 顺序，seen 为空则全量）。 */
export function afterSeen<T extends DsBotChatItem>(
  items: T[],
  seen: string,
): T[] {
  if (!seen) return items;
  const index = items.findIndex((item) => itemKeyOf(item) === seen);
  return index === -1 ? items : items.slice(index + 1);
}

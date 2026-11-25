/**
 * 群聊时间线聚合。
 *
 * DS-Bot 的群是「多个 Agent 共享一个话题」：每个成员都在自己的会话里说话，
 * 视图需要把它们的消息按时间合并成一条时间线，并把助手消息标成 `post`
 * （chatRow 的 `post` 分支按 botId + name 渲染发言人，见 cells.js:602-643）。
 * 拆到单独文件只为守住 `botStore.ts` 的单文件行数上限。
 */
import type { DsBotChatItem } from "./botStore.js";

export interface RoomMemberPage {
  botId: string;
  items: DsBotChatItem[];
}

/** 合并各成员会话的消息：转 post、按时间排序、去掉重复的用户消息。 */
export function mergeRoomItems(
  roomName: string,
  pages: RoomMemberPage[],
  botNames: Record<string, string | undefined>,
): DsBotChatItem[] {
  const merged = pages
    .flatMap(({ botId, items }) =>
      items.map((item) =>
        item.kind === "bot"
          ? ({
              ...item,
              kind: "post",
              botId,
              name: botNames[botId] ?? roomName,
            } as DsBotChatItem)
          : item,
      ),
    )
    .sort((left, right) => (left.time ?? 0) - (right.time ?? 0));

  // 群里一条用户消息会被发到每个成员的会话，聚合后会出现多份同样的气泡。
  // 不能只和「相邻」比较：成员回复会插在用户消息之间，重复的用户消息往往不相邻。
  // 因此按文本记最后一次出现时间，60 秒内的同文本用户消息只保留第一条。
  const lastUserAt = new Map<string, number>();
  return merged.filter((item) => {
    if (item.kind !== "user") return true;
    const text = item.text ?? "";
    const time = item.time ?? 0;
    const previous = lastUserAt.get(text);
    if (previous !== undefined && Math.abs(time - previous) < 60_000)
      return false;
    lastUserAt.set(text, time);
    return true;
  });
}

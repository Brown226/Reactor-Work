import type { BotContextState } from "@zcode/shared";

/**
 * [Reactor] IM 渠道机器人能力已移除。
 *
 * v4 时间线仍会渲染历史的 `botGroupSource` 行，需要这个成员名上下文；
 * 现在固定返回 null，历史行用 `source.senderName` 兜底显示，不再请求任何
 * 渠道接口。保留函数与类型，避免重写整条渲染链。
 */
export function useBotGroupMemberNames(_context: BotContextState | null) {
  return null;
}

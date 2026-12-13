import type { BotState, FeishuBotProvider } from "@zcode/shared";

/**
 * [Reactor] IM 渠道机器人能力已移除。
 *
 * v4 时间线仍会挂载投递状态块（历史行），组件通过这个 hook 取群状态。
 * 现在固定返回空状态：历史行照常显示，但不再有任何新的 IM 投递、重试或对账。
 */
export function useBotGroupTask(
  _taskId: string | null,
  _workspacePath?: string,
  _workspaceIdentity?: string,
) {
  return {
    context: null as BotState | null,
    provider: undefined as FeishuBotProvider | undefined,
    busyId: null as string | null,
    retry: async (_id: string): Promise<void> => undefined,
    reconcile: async (_id: string, _received: boolean): Promise<void> => undefined,
    retryPreparation: async (_id: string): Promise<void> => undefined,
  };
}

/**
 * 待处理交互（审批 / 提问）的读取与路由表。
 *
 * 单独放一个文件的原因有两个：
 * 1. `botStore.ts` 有 800 行的 lint 上限，这部分有近百行；
 * 2. 这张表和后端 `respondPermission` / `respondElicitation` 的调用是同一件事，
 *    放在一起比散在 store 里更容易对照。
 */

/** 一个待处理的权限请求或用户提问（BotClusterView 从 v4 快照映射出来）。 */
export interface PendingInteraction {
  interactionId: string;
  kind: "permission" | "userInput" | string;
  /** 权限请求：DS-Bot 卡片的 callId 用 toolCallId。 */
  toolCallId?: string;
  toolName?: string;
  summary?: string;
  options?: Array<{ optionId: string; label?: string; kind?: string }>;
  /** 提问：题干与可选项。 */
  question?: string;
  detail?: string;
  choices?: Array<{ value: string; label?: string }>;
  multiSelect?: boolean;
}

/**
 * 审批卡片 id → 真实的 (sessionId, requestId, options)。
 *
 * 为什么需要这张表：vendor 的 ApprovalCard 只会回传 `(approval.id, 'allow' | 'reject')`
 * （见 member-status.js:136），既没有 taskId 也没有 optionId。而 Reactor 的
 * respondPermission 必须拿到真实 sessionId 才能路由 resolveInteraction，optionId
 * 也要匹配 CLI 侧投放的选项。表在组装 approvals 时写入，approvalAnswer 时查。
 */
export const approvalTargets = new Map<
  string,
  {
    sessionId: string;
    requestId: string;
    options: Array<{ optionId: string; kind?: string }>;
  }
>();

/**
 * 会话 / 群 id → 当前待回答的 elicitation 路由。
 *
 * 为什么需要：vendor 的 `dismiss-question` 只带 sessionId（见 team-actions.js:130），
 * 而 respondElicitation 必须给 requestId；群聊的问答卡片以 room.id 为键展示，
 * 真正的 taskId 是群内发言位，必须一起记住。
 */
export const questionTargets = new Map<
  string,
  { requestId: string; sessionId: string }
>();

export interface PendingSource {
  readPendingInteractions(input: {
    taskId: string;
  }): Promise<PendingInteraction[]>;
}

/** 一个需要检查待处理交互的会话。群内发言位也在这里，否则群成员等待审批永远不显示。 */
export interface PendingTarget {
  sessionId: string;
  botId: string;
  /** 该会话属于某个群时带上群 id；单聊会话不带。 */
  roomId?: string;
}

/**
 * 读一遍所有相关会话的待处理交互，产出 DS-Bot 的 questions 与 work.approvals。
 *
 * 抽成函数是因为它必须被反复调用：`readState` 只拉一次就会被缓存，而审批是
 * 用户在别处（DSH 会话、其他窗口）随时可能产生的，缓存不刷新的话审批卡片
 * 永远不会出现。`readState` 每次轮询都会重跑这里。
 */
export async function readPending(
  deps: Pick<PendingSource, "readPendingInteractions">,
  targets: PendingTarget[],
): Promise<{
  questions: Record<string, unknown>;
  approvals: Array<Record<string, unknown>>;
}> {
  const questions: Record<string, unknown> = {};
  const approvals: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  await Promise.all(
    targets.map(async (target) => {
      const sessionId = target.sessionId;
      if (!sessionId || !sessionId.startsWith("sess_") || seen.has(sessionId))
        return;
      seen.add(sessionId);
      const pending = await deps
        .readPendingInteractions({ taskId: sessionId })
        .catch(() => [] as PendingInteraction[]);
      for (const interaction of pending) {
        if (interaction.kind === "permission") {
          // 形状对齐 vendor/ds-bot-client/member-status.js 的 ApprovalCard：
          // 它读 approval.id / botId / sessionId / tool / detail.text / reason /
          // answerable / roomId，按钮只有 allow / reject 两个 choice。
          const approvalId =
            interaction.toolCallId ?? interaction.interactionId;
          approvals.push({
            id: approvalId,
            botId: target.botId,
            sessionId,
            ...(target.roomId ? { roomId: target.roomId } : {}),
            tool: interaction.toolName,
            reason: interaction.summary,
            detail: interaction.summary
              ? { text: interaction.summary }
              : undefined,
            options: interaction.options ?? [],
            answerable: true,
          });
          approvalTargets.set(approvalId, {
            sessionId,
            requestId: interaction.interactionId,
            options: interaction.options ?? [],
          });
        } else if (interaction.kind === "userInput") {
          // 群里的提问以 room.id 为键展示（Chat 拿到的是 room.id），回答时再路由到群内发言位。
          const key = target.roomId ?? sessionId;
          questions[key] = {
            id: interaction.interactionId,
            callId: interaction.toolCallId ?? interaction.interactionId,
            question: interaction.question ?? "",
            detail: interaction.detail,
            options: interaction.choices ?? [],
            multiSelect: interaction.multiSelect === true,
          };
          questionTargets.set(key, {
            requestId: interaction.interactionId,
            sessionId,
          });
        }
      }
    }),
  );
  return { questions, approvals };
}

/** 只比较「哪些请求还在等」，用于判断是否需要提升 revision。 */
export function pendingSignature(
  questions: Record<string, unknown>,
  approvals: Array<Record<string, unknown>>,
): string {
  return JSON.stringify({
    approvals: approvals.map((entry) => entry.id).sort(),
    questions: Object.entries(questions)
      .map(([sessionId, value]) => [sessionId, (value as { id?: string }).id])
      .sort(),
  });
}

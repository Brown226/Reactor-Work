/**
 * BotAdminPort 的宿主实现：把工具意图变成一次交互，交给渲染进程执行并取回结果。
 *
 * 与 `plugin-install-interaction.ts` 同一套结构（先登记再发布、finally 里收尾），
 * 区别是它**不弹窗**：渲染侧收到 pending 后静默调 `botBridge` 执行，再用同一条
 * `resolveInteraction` 命令把结果写回 `answer.content`。
 *
 * 为什么不自己落库：Bot 的事实（人格在 localStorage、模型/分组/工作目录在本地 flags）
 * 只有渲染进程写得进去，见 `packages/ui/src/bot/adapters/botStore.ts` 的 createBot。
 */
import {
  createSessionEvent,
  SessionEventType,
  type BotAdminCallContext,
  type BotAdminCreateInput,
  type BotAdminCreateResult,
  type BotAdminMessageInput,
  type BotAdminMessageResult,
  type BotAdminPort,
  type SessionId,
  type TraceId,
  type TurnId,
} from "@zcode/contracts";
import {
  botAdminRequestPayloadSchema,
  botAdminResultSchema,
  type BotAdminResult,
} from "@zcode/shared/zcode-protocol-v4";

import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

export function createBotAdminPort(server: ZCodeProtocolAgentServerContext): BotAdminPort {
  return {
    async createBot(input, context): Promise<BotAdminCreateResult> {
      const result = await requestBotAdmin(server, context, "create", input);
      return {
        botId: requireField(result, "botId"),
        name: requireField(result, "name"),
        ...(result.workDir === undefined ? {} : { workDir: result.workDir }),
      };
    },
    async messageBot(input, context): Promise<BotAdminMessageResult> {
      const result = await requestBotAdmin(server, context, "message", input);
      return {
        botId: requireField(result, "botId"),
        name: requireField(result, "name"),
      };
    },
  };
}

/** 渲染侧回的结果缺字段时按失败处理：静默补一个空串会让模型报告一个不存在的 id。 */
function requireField(result: BotAdminResult, field: "botId" | "name"): string {
  const value = result[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`bot_admin_invalid_answer: missing ${field}`);
  }
  return value;
}

async function requestBotAdmin(
  server: ZCodeProtocolAgentServerContext,
  context: BotAdminCallContext,
  operation: "create" | "message",
  input: BotAdminCreateInput | BotAdminMessageInput,
): Promise<BotAdminResult> {
  context.signal.throwIfAborted();
  if (!context.emitEvent) {
    throw new Error(
      "bot_admin_interaction_unavailable: this session has no client event stream, so the agent cannot be created from here",
    );
  }
  const interactionId = `bot-admin:${context.sessionId}:${context.toolCallId}`;
  const request = botAdminRequestPayloadSchema.parse({
    kind: "botAdmin",
    operation,
    input,
    toolCallId: context.toolCallId,
  });

  let settle!: (value: BotAdminResult) => void;
  let fail!: (error: unknown) => void;
  const response = new Promise<BotAdminResult>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  // 发布失败/取消可能先于 await response；提前挂拒绝处理，避免未处理 Promise rejection。
  void response.catch(() => undefined);

  const unregister = server.v4Interactions.register(
    interactionId,
    (answer) => {
      const parsed = botAdminResultSchema.safeParse(answer.content);
      settle(parsed.success ? parsed.data : { ok: false, error: "bot_admin_invalid_answer" });
    },
    { sessionId: context.sessionId, kind: "botAdmin" },
  );
  const abort = () => fail(context.signal.reason ?? new Error("Bot admin request cancelled"));
  context.signal.addEventListener("abort", abort, { once: true });

  try {
    await emit(context, SessionEventType.BotAdminRequested, { interactionId, request });
    context.signal.throwIfAborted();
    const result = await response;
    if (!result.ok) throw new Error(result.error ?? "bot_admin_failed");
    return result;
  } finally {
    unregister();
    context.signal.removeEventListener("abort", abort);
    await emit(context, SessionEventType.BotAdminResolved, {
      interactionId,
      toolCallId: context.toolCallId,
    });
  }
}

async function emit(
  context: BotAdminCallContext,
  type:
    | typeof SessionEventType.BotAdminRequested
    | typeof SessionEventType.BotAdminResolved,
  payload: unknown,
): Promise<void> {
  if (!context.emitEvent) return;
  await context.emitEvent(
    createSessionEvent(type, context.sessionId as SessionId, payload, {
      turnId: context.turnId as TurnId | undefined,
      traceId: context.traceId as TraceId,
    }),
  );
}

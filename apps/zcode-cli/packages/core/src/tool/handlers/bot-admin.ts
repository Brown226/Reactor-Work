// ============================================================
// CreateBot / MessageBot Tool Handlers
// ============================================================
// 主 Bot 管 Agent：新建一个持久 Agent，或给指定 Agent 递一条消息。
//
// 落库事实在渲染进程（项目表 + localStorage 人格 + 本地 flags），core 不碰存储：
// handler 只校验入参，执行交给宿主注入的 {@link BotAdminPort}。端口缺席时报**能力
// 缺席**而不是静默成功——否则模型会向用户报告一个没有发生的「已创建」。

import {
  CREATE_BOT_TOOL_NAME,
  CreateBotInputJsonSchema,
  CreateBotInputSchema,
  CreateBotOutputJsonSchema,
  CreateBotOutputSchema,
  MESSAGE_BOT_TOOL_NAME,
  MessageBotInputJsonSchema,
  MessageBotInputSchema,
  MessageBotOutputJsonSchema,
  MessageBotOutputSchema,
  type CreateBotOutput,
  type MessageBotOutput,
  type ModelMessageContent,
  type BotAdminCallContext,
} from "@zcode/contracts";
import type { ToolEntry, ToolExecutionContext, ToolHandler, ToolHandlerFailure } from "../types.js";

const BOT_ADMIN_TIMEOUT_MS = 60_000;
const BOT_ADMIN_MODEL_BYTES = 4_000;

/** 业务失败码只作日志位；判别键在 message 前缀（同 ListModels）。 */
const BOT_ADMIN_ERROR_CODE = { UNAVAILABLE: 41, CALL_FAILED: 42 } as const;

const CREATE_BOT_DESCRIPTION = [
  "Create a persistent agent (the same thing the sidebar's \"New Agent\" button creates) and return its id.",
  "",
  "- Use this when the user asks you to set up another agent: a specialist with its own persona, model, and working directory.",
  "- Only `name` is required. Leave `instructions` empty rather than inventing a persona the user did not ask for; the user can fill it in later.",
  "- The new agent gets its own working directory under `.reactor/agents/<slug>` and the current workspace as its root, matching what the UI does.",
  "- This does not switch the current conversation to the new agent, and does not send it anything. Use MessageBot if the user wants it to start working.",
].join("\n");

const MESSAGE_BOT_DESCRIPTION = [
  "Deliver one message into another agent's conversation and return immediately.",
  "",
  "- `bot` is the agent's name or id. Use names from the user's request; if the target does not resolve, the call fails instead of guessing.",
  "- Delivery only: you get \"delivered\", not the agent's reply. Ask the user to open that agent's conversation to read the answer, or have that agent reply back.",
  "- Keep the message self-contained: the target agent does not see this conversation.",
].join("\n");

/** 把工具执行上下文收成端口要的那一份：端口只关心「哪次调用、写进哪个事件流」。 */
function botAdminCallContext(context: ToolExecutionContext): BotAdminCallContext {
  return {
    sessionId: context.sessionId,
    toolCallId: context.toolCallId,
    traceId: context.traceId,
    ...(context.turnId === undefined ? {} : { turnId: context.turnId }),
    signal: context.abortSignal,
    ...(context.emitEvent === undefined ? {} : { emitEvent: context.emitEvent }),
  };
}

function unavailableFailure(toolName: string): ToolHandlerFailure {
  return {
    result: false,
    errorCode: BOT_ADMIN_ERROR_CODE.UNAVAILABLE,
    message: `${toolName}_unavailable: this session cannot manage agents — the host did not provide a bot admin port. This is a capability gap, not an empty agent list. Tell the user to create the agent from the sidebar instead.`,
  };
}

function callFailedFailure(toolName: string, error: unknown): ToolHandlerFailure {
  const message = error instanceof Error ? error.message : String(error);
  return {
    result: false,
    errorCode: BOT_ADMIN_ERROR_CODE.CALL_FAILED,
    message: `${toolName}_failed: ${message}`,
  };
}

const createBotHandler: ToolHandler = async (input, context) => {
  const parsed = CreateBotInputSchema.parse(input);

  const port = context.botAdminPort;
  if (port === undefined) return unavailableFailure(CREATE_BOT_TOOL_NAME);

  try {
    const created = await port.createBot(parsed, botAdminCallContext(context));
    return {
      botId: created.botId,
      name: created.name,
      ...(created.workDir === undefined ? {} : { workDir: created.workDir }),
    } satisfies CreateBotOutput;
  } catch (error) {
    return callFailedFailure(CREATE_BOT_TOOL_NAME, error);
  }
};

const messageBotHandler: ToolHandler = async (input, context) => {
  const parsed = MessageBotInputSchema.parse(input);

  const port = context.botAdminPort;
  if (port === undefined) return unavailableFailure(MESSAGE_BOT_TOOL_NAME);

  try {
    const delivered = await port.messageBot(parsed, botAdminCallContext(context));
    return {
      botId: delivered.botId,
      name: delivered.name,
    } satisfies MessageBotOutput;
  } catch (error) {
    return callFailedFailure(MESSAGE_BOT_TOOL_NAME, error);
  }
};

function formatCreateBotModelContent(output: unknown): ModelMessageContent {
  const parsed = CreateBotOutputSchema.safeParse(output);
  if (!parsed.success) return "CreateBot returned an invalid result.";
  const { botId, name, workDir } = parsed.data;
  return [
    `<agent id="${botId}" name="${name}">`,
    workDir === undefined ? "created" : `created; workDir: ${workDir}`,
    "</agent>",
  ].join("\n");
}

function formatMessageBotModelContent(output: unknown): ModelMessageContent {
  const parsed = MessageBotOutputSchema.safeParse(output);
  if (!parsed.success) return "MessageBot returned an invalid result.";
  return `<agent id="${parsed.data.botId}" name="${parsed.data.name}">delivered</agent>`;
}

export const createBotToolEntry: ToolEntry = {
  capability: "Create a persistent agent with its own persona, model and working directory",
  metadata: {
    shouldDefer: true,
    name: CREATE_BOT_TOOL_NAME,
    description: CREATE_BOT_DESCRIPTION,
    readOnly: false,
    destructive: false,
    concurrentSafe: false,
    timeoutMs: BOT_ADMIN_TIMEOUT_MS,
    maxOutputBytes: BOT_ADMIN_MODEL_BYTES,
    sideEffectScope: "session",
    riskLevel: "medium",
    needsApproval: false,
  },
  handler: createBotHandler,
  inputSchema: CreateBotInputJsonSchema,
  outputSchema: CreateBotOutputJsonSchema,
  runtimeInputSchema: CreateBotInputSchema,
  runtimeOutputSchema: CreateBotOutputSchema,
  formatModelContent: formatCreateBotModelContent,
  permission: {
    permission: "bot.create",
    reason: "CreateBot creates a persistent agent in the user's workspace",
    riskLevel: "medium",
    sideEffectScope: "session",
    needsApproval: false,
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: BOT_ADMIN_MODEL_BYTES,
    maxModelBytes: BOT_ADMIN_MODEL_BYTES,
    strategy: "truncate",
    preview: { maxBytes: BOT_ADMIN_MODEL_BYTES, direction: "head" },
  },
  timeout: {
    kind: "timed",
    defaultMs: BOT_ADMIN_TIMEOUT_MS,
    maxMs: BOT_ADMIN_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: false,
    cleanup: "none",
    userVisibleMessage: "CreateBot waits for the host to persist the agent and cannot be cancelled",
  },
  trace: { required: true, propagateToAdapters: false, recordInput: "summary", recordOutput: "summary" },
};

export const messageBotToolEntry: ToolEntry = {
  capability: "Deliver a message into another agent's conversation",
  metadata: {
    shouldDefer: true,
    name: MESSAGE_BOT_TOOL_NAME,
    description: MESSAGE_BOT_DESCRIPTION,
    readOnly: false,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: BOT_ADMIN_TIMEOUT_MS,
    maxOutputBytes: BOT_ADMIN_MODEL_BYTES,
    sideEffectScope: "session",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: messageBotHandler,
  inputSchema: MessageBotInputJsonSchema,
  outputSchema: MessageBotOutputJsonSchema,
  runtimeInputSchema: MessageBotInputSchema,
  runtimeOutputSchema: MessageBotOutputSchema,
  formatModelContent: formatMessageBotModelContent,
  permission: {
    permission: "bot.message.send",
    reason: "MessageBot writes a message into another agent's conversation",
    riskLevel: "low",
    sideEffectScope: "session",
    needsApproval: false,
    patternSources: ["toolName", "input"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: BOT_ADMIN_MODEL_BYTES,
    maxModelBytes: BOT_ADMIN_MODEL_BYTES,
    strategy: "truncate",
    preview: { maxBytes: BOT_ADMIN_MODEL_BYTES, direction: "head" },
  },
  timeout: {
    kind: "timed",
    defaultMs: BOT_ADMIN_TIMEOUT_MS,
    maxMs: BOT_ADMIN_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: false,
    cleanup: "none",
    userVisibleMessage: "MessageBot delivers one message and cannot be cancelled",
  },
  trace: { required: true, propagateToAdapters: false, recordInput: "summary", recordOutput: "summary" },
};

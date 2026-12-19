// Experimental MiniMax Code kernel bridge for the ZCode agent runtime.
// Enabled only when ZCODE_AGENT_KERNEL=minimax. It keeps the ZCode protocol/session/UI
// shell intact and delegates the model/tool loop of each turn to a local `mcode exec`
// process over its public stream-json contract.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import {
  CoreErrorType,
  SessionEventType,
  TurnMachineImpl,
  createChildTraceContext,
  createMessageId,
  createPartId,
  getModelUsageTotalTokens,
  traceContextToLogContext,
} from "../deps.js";
import type { ModelStreamingPayload, ModelUsage, ToolCallId } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { captureAssistantPersistenceAnchor, persistCompletedAssistantStep } from "./turn-stop.js";
import { persistTextBlockParts } from "./message-persistence.js";
import { createModelStreamingEventQueue } from "./model-streaming-event-queue.js";
import { querySourceForTask, recordMainTurnModelUsage } from "./turn-model-step-usage.js";
import { recordModelHistoryRound } from "./turn-loop-state.js";

interface MinimaxExecUsage extends ModelUsage {
  totalTokens?: number;
}

interface MinimaxExecItem {
  id?: string;
  type?: string;
  content?: string;
  contentDelta?: string;
  toolCall?: {
    id?: string;
    parentToolCallId?: string;
    name?: string;
    status?: number;
    input?: unknown;
    output?: unknown;
  };
}

interface MinimaxLiveToolCall {
  id: string;
  partId: ReturnType<typeof createPartId>;
  name: string;
  input: Record<string, unknown>;
  startedAt: number;
  completed: boolean;
}

interface MinimaxExecEvent {
  type?: string;
  sessionId?: string;
  timestampMs?: number;
  item?: MinimaxExecItem;
  usage?: MinimaxExecUsage;
  model?: { providerId?: string; modelId?: string };
  status?: string;
  error?: { message?: string; code?: string };
  result?: {
    status?: string;
    output?: unknown;
    error?: { message?: string; code?: string };
    usage?: MinimaxExecUsage;
    model?: { providerId?: string; modelId?: string };
  };
}

interface MinimaxExecResult {
  sessionId?: string;
  text: string;
  reasoning: string;
  toolCallNames: string[];
  usage: ModelUsage;
  exitCode: number | null;
}

const minimaxSessions = new Map<string, string>();
const MINIMAX_TOOL_STATUS_START = 1;
const MINIMAX_TOOL_STATUS_FINISHED = 2;
const MINIMAX_TOOL_STATUS_FAILED = 3;

function minimaxToolInput(input: unknown): Record<string, unknown> {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  if (input === undefined || input === null) return {};
  return { value: input };
}

function minimaxToolOutputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (!output || typeof output !== "object") return "";
  const content = (output as { content?: unknown }).content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) =>
        part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
          ? (part as { text: string }).text
          : "",
      )
      .filter(Boolean)
      .join("\n");
    if (text) return text;
  }
  const details = (output as { details?: unknown }).details;
  const ptc =
    details && typeof details === "object" ? (details as { ptc?: unknown }).ptc : undefined;
  const childCalls =
    ptc && typeof ptc === "object" ? (ptc as { child_calls?: unknown }).child_calls : undefined;
  if (Array.isArray(childCalls) && childCalls.length > 0) {
    const summary = childCalls
      .map((call) => {
        if (!call || typeof call !== "object") return "";
        const child = call as { tool_name?: unknown; input?: unknown };
        const name = typeof child.tool_name === "string" ? child.tool_name : "tool";
        let inputText = "{}";
        try {
          inputText = JSON.stringify(child.input ?? {});
        } catch {
          /* keep fallback */
        }
        return `${name}(${inputText})`;
      })
      .filter(Boolean)
      .join("\n");
    if (summary) return summary;
  }
  try {
    return JSON.stringify(output);
  } catch {
    return String(output);
  }
}

function minimaxToolFailed(status: number | undefined, output: unknown): boolean {
  if (status === MINIMAX_TOOL_STATUS_FAILED) return true;
  if (!output || typeof output !== "object") return false;
  const record = output as { isError?: unknown; error?: unknown };
  return record.isError === true || (record.error !== undefined && record.error !== null);
}

function isMinimaxKernelEnabled(): boolean {
  return process.env.ZCODE_AGENT_KERNEL?.trim().toLowerCase() === "minimax";
}

function resolveMinimaxCommand(): { command: string; prefixArgs: string[] } {
  const bin = process.env.ZCODE_MINIMAX_MCODE_BIN?.trim();
  if (!bin) {
    throw new Error(
      "MiniMax 内核未配置：请设置 ZCODE_MINIMAX_MCODE_BIN 指向 @minimax-ai/code 的 cli.js 或 mcode 可执行文件",
    );
  }
  if (/\.(?:js|cjs|mjs)$/i.test(bin)) {
    const nodeBin = process.env.ZCODE_MINIMAX_NODE_BIN?.trim() || process.execPath;
    return { command: nodeBin, prefixArgs: [bin] };
  }
  return { command: bin, prefixArgs: [] };
}

function runMinimaxExec(input: {
  zcodeSessionId: string;
  prompt: string;
  cwd: string;
  sessionId?: string;
  onEvent: (event: MinimaxExecEvent) => Promise<void>;
  signal: AbortSignal;
}): Promise<MinimaxExecResult> {
  const { command, prefixArgs } = resolveMinimaxCommand();
  const profile = process.env.ZCODE_MINIMAX_PROFILE?.trim();
  const dataDir = process.env.ZCODE_MINIMAX_DATA_DIR?.trim();
  const model = process.env.ZCODE_MINIMAX_MODEL?.trim();
  const permission = process.env.ZCODE_MINIMAX_PERMISSION?.trim() || "full";
  const mode = process.env.ZCODE_MINIMAX_MODE?.trim();
  const effort = process.env.ZCODE_MINIMAX_EFFORT?.trim();
  const noPtc = process.env.ZCODE_MINIMAX_NO_PTC?.trim() === "1";
  const args = [
    ...prefixArgs,
    "exec",
    "--cwd",
    input.cwd,
    "--output-format",
    "stream-json",
    "--input",
    "-",
    "--input-format",
    "json",
    "--permission",
    permission,
    "--timeout",
    "10m",
  ];
  if (profile) args.push("--profile", profile);
  if (dataDir) args.push("--config", `${dataDir}\\config.yaml`);
  if (model) args.push("--model", model);
  if (mode) args.push("--mode", mode);
  if (effort) args.push("--effort", effort);
  if (noPtc) args.push("--no-ptc");
  if (input.sessionId) args.push("--session", input.sessionId);

  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  if (dataDir) childEnv.MINIMAX_DATA_DIR = dataDir;
  if (profile) childEnv.MINIMAX_PROFILE = profile;
  if (command === process.execPath) childEnv.ELECTRON_RUN_AS_NODE = "1";

  return new Promise((resolve, reject) => {
    let settled = false;
    let sessionId = input.sessionId;
    let text = "";
    let reasoning = "";
    let usage: ModelUsage = {};
    const toolCallNames: string[] = [];
    const streamedItems = new Set<string>();
    let reasoningItemKey: string | undefined;
    let textItemKey: string | undefined;
    let fatalError: Error | undefined;
    let stderrTail = "";
    const child = spawn(command, args, {
      cwd: input.cwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const cleanupAbort = () => {
      input.signal.removeEventListener("abort", abort);
    };
    const finishError = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanupAbort();
      reject(error);
    };
    const abort = () => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finishError(new Error("MiniMax 内核请求已取消"));
    };
    input.signal.addEventListener("abort", abort, { once: true });
    child.on("error", (error) => finishError(error));
    child.stdin.on("error", () => undefined);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrTail = `${stderrTail}${chunk}`.slice(-4000);
    });
    const lines = createInterface({ input: child.stdout });
    let queue = Promise.resolve();
    lines.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      queue = queue.then(async () => {
        let parsed: MinimaxExecEvent;
        try {
          parsed = JSON.parse(trimmed) as MinimaxExecEvent;
        } catch {
          return;
        }
        if (parsed.sessionId) sessionId = parsed.sessionId;
        if (parsed.type === "turn.completed" || parsed.type === "exec.completed") {
          const resultUsage = parsed.result?.usage ?? parsed.usage;
          if (resultUsage) usage = { ...usage, ...resultUsage };
        }
        if (parsed.type === "turn.failed" || parsed.type === "exec.completed") {
          const failure =
            parsed.type === "turn.failed"
              ? parsed.error
              : parsed.result?.status && parsed.result.status !== "succeeded"
                ? (parsed.result.error ?? {
                    message: `MiniMax 执行未成功：${parsed.result.status}`,
                  })
                : undefined;
          if (failure && !fatalError) {
            fatalError = new Error(failure.message || failure.code || "MiniMax 内核执行失败");
          }
        }
        if (parsed.item) {
          const item = parsed.item;
          if (item.type === "agent_message") {
            const key = item.id ?? "agent_message";
            const delta = item.contentDelta ?? "";
            if (delta) {
              streamedItems.add(`text:${key}`);
              if (textItemKey !== key) {
                if (text.length > 0) text += "\n\n";
                textItemKey = key;
              }
              text += delta;
            } else if (
              parsed.type === "item.completed" &&
              item.content &&
              !streamedItems.has(`text:${key}`)
            ) {
              if (textItemKey !== key) {
                if (text.length > 0) text += "\n\n";
                textItemKey = key;
              }
              text += item.content;
            }
          } else if (item.type === "reasoning") {
            const key = item.id ?? "reasoning";
            const delta = item.contentDelta ?? "";
            if (delta) {
              streamedItems.add(`reasoning:${key}`);
              if (reasoningItemKey !== key) {
                if (reasoning.length > 0) reasoning += "\n\n";
                reasoningItemKey = key;
              }
              reasoning += delta;
            } else if (
              parsed.type === "item.completed" &&
              item.content &&
              !streamedItems.has(`reasoning:${key}`)
            ) {
              if (reasoningItemKey !== key) {
                if (reasoning.length > 0) reasoning += "\n\n";
                reasoningItemKey = key;
              }
              reasoning += item.content;
            }
          } else if (item.type === "tool_call" && item.toolCall?.name) {
            if (!toolCallNames.includes(item.toolCall.name)) toolCallNames.push(item.toolCall.name);
          }
        }
        await input.onEvent(parsed);
      });
    });
    child.once("exit", (code) => {
      lines.close();
      void queue.then(() => {
        cleanupAbort();
        if (settled) return;
        if (fatalError) {
          finishError(fatalError);
          return;
        }
        if (code !== 0) {
          const detail = stderrTail.trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 500);
          finishError(new Error(`MiniMax 内核进程退出 code=${code}${detail ? `：${detail}` : ""}`));
          return;
        }
        settled = true;
        if (sessionId) minimaxSessions.set(input.zcodeSessionId, sessionId);
        resolve({ sessionId, text, reasoning, toolCallNames, usage, exitCode: code });
      });
    });
    child.stdin.end(`${JSON.stringify({ prompt: input.prompt })}\n`);
  });
}

export async function runMinimaxKernelTurn(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  if (!state.model) throw new Error("MiniMax kernel requires a loop model");
  const model = state.model;
  const assistantMessageId = createMessageId();
  const assistantCreatedAt = Date.now();
  const assistantPersistenceAnchor = captureAssistantPersistenceAnchor(this);
  const querySource = querySourceForTask(this.config.taskType);
  const executionContextWindow = model.properties.contextWindow;
  const modelTraceContext = createChildTraceContext(state.turnTraceContext, {
    attributes: {
      providerId: String(model.providerId),
      modelId: String(model.modelId),
      querySource,
    },
  });
  state.turnMachine = new TurnMachineImpl(
    state.turnMachine.startModelRequest(`${model.providerId}/${model.modelId}`, []),
  );
  await this.persistAssistantMessage(
    assistantMessageId,
    state.currentUserMessageId,
    assistantCreatedAt,
    undefined,
    modelTraceContext,
    model,
  );
  await this.persistPart(
    {
      id: createPartId(),
      sessionID: this.sessionId,
      messageID: assistantMessageId,
      type: "step-start",
    },
    modelTraceContext,
  );
  const modelRequestEvent = this.createEvent(
    SessionEventType.ModelRequest,
    {
      messages: [],
      providerId: String(model.providerId),
      modelId: String(model.modelId),
      querySource,
      toolCount: 0,
      iteration: 0,
    },
    modelTraceContext,
  );
  await this.appendEvent(modelRequestEvent, modelTraceContext);
  state.events.push(modelRequestEvent);

  const queue = createModelStreamingEventQueue({
    runtime: this,
    traceContext: modelTraceContext,
    events: state.events,
  });
  const emit = (payload: ModelStreamingPayload) => {
    queue.enqueue(payload);
  };
  let textStarted = false;
  let reasoningStarted = false;
  await emit({ assistantMessageId, delta: "", done: false, kind: "start" });
  const zcodeSessionId = String(this.sessionId);
  const existingSessionId = minimaxSessions.get(zcodeSessionId);
  const startedTools = new Map<string, MinimaxLiveToolCall>();
  const finishedToolIds: ToolCallId[] = [];
  let toolSuccessCount = 0;
  let toolErrorCount = 0;
  let streamedReasoningItemId: string | undefined;
  let streamedTextItemId: string | undefined;

  let result: MinimaxExecResult;
  try {
    result = await runMinimaxExec({
      zcodeSessionId,
      prompt: state.input,
      cwd: this.workingDirectory,
      sessionId: existingSessionId,
      signal: state.turnAbortSignal,
      onEvent: async (event) => {
        if (
          event.type !== "item.started" &&
          event.type !== "item.updated" &&
          event.type !== "item.completed"
        ) {
          return;
        }
        const item = event.item;
        if (!item) return;
        if (item.type === "tool_call") {
          const toolCall = item.toolCall;
          // Only top-level calls become product tool rows; PTC child calls stay inside run_code.
          if (!toolCall?.id || toolCall.parentToolCallId) return;
          const toolId = toolCall.id;
          const toolName = toolCall.name?.trim() || "tool";
          const status = toolCall.status;
          const terminal =
            status === MINIMAX_TOOL_STATUS_FINISHED ||
            status === MINIMAX_TOOL_STATUS_FAILED ||
            (event.type === "item.completed" && status !== MINIMAX_TOOL_STATUS_START);
          const started = status === MINIMAX_TOOL_STATUS_START;
          let live = startedTools.get(toolId);
          if (!live && (started || terminal)) {
            live = {
              id: toolId,
              partId: createPartId(),
              name: toolName,
              input: minimaxToolInput(toolCall.input),
              startedAt: event.timestampMs ?? Date.now(),
              completed: false,
            };
            startedTools.set(toolId, live);
            await this.persistPart(
              {
                id: live.partId,
                sessionID: this.sessionId,
                messageID: assistantMessageId,
                type: "tool",
                callID: toolId,
                tool: toolName,
                metadata: { minimaxKernel: true },
                state: {
                  status: "running",
                  input: live.input,
                  title: toolName,
                  metadata: { minimaxKernel: true },
                  time: { start: live.startedAt },
                },
              },
              modelTraceContext,
            );
            const toolCallId = toolId as ToolCallId;
            const scheduledEvent = this.createEvent(
              SessionEventType.ToolCallScheduled,
              {
                toolCallId,
                assistantMessageId,
                toolName,
                input: live.input,
                canRunParallel: true,
                schedule: { parallelGroups: [[toolCallId]], executionOrder: [toolCallId] },
              },
              modelTraceContext,
            );
            await this.appendEvent(scheduledEvent, modelTraceContext);
            state.events.push(scheduledEvent);
            const startedEvent = this.createEvent(
              SessionEventType.ToolCallStarted,
              {
                toolCallId,
                toolName,
                startedAt: new Date(live.startedAt),
              },
              modelTraceContext,
            );
            await this.appendEvent(startedEvent, modelTraceContext);
            state.events.push(startedEvent);
          } else if (live && toolCall.input !== undefined && !live.completed) {
            live.input = minimaxToolInput(toolCall.input);
          }
          if (live && !live.completed && terminal) {
            live.completed = true;
            const endedAt = event.timestampMs ?? Date.now();
            const failed = minimaxToolFailed(status, toolCall.output);
            const outputText = minimaxToolOutputText(toolCall.output);
            const errorMessage = outputText || `${live.name} 执行失败`;
            await this.persistPart(
              {
                id: live.partId,
                sessionID: this.sessionId,
                messageID: assistantMessageId,
                type: "tool",
                callID: toolId,
                tool: live.name,
                metadata: { minimaxKernel: true },
                state: failed
                  ? {
                      status: "error",
                      input: live.input,
                      error: errorMessage,
                      metadata: { minimaxKernel: true },
                      time: { start: live.startedAt, end: endedAt },
                    }
                  : {
                      status: "completed",
                      input: live.input,
                      output: outputText,
                      title: live.name,
                      metadata: { minimaxKernel: true },
                      time: { start: live.startedAt, end: endedAt },
                    },
              },
              modelTraceContext,
            );
            const toolCallId = toolId as ToolCallId;
            const resultEvent = this.createEvent(
              SessionEventType.ToolCallResult,
              {
                toolCallId,
                result: failed
                  ? {
                      success: false,
                      content: outputText,
                      error: {
                        type: CoreErrorType.ToolExecutionFailed,
                        code: "MINIMAX_TOOL_FAILED",
                        message: errorMessage,
                      },
                    }
                  : { success: true, content: outputText },
                duration: Math.max(0, endedAt - live.startedAt),
              },
              modelTraceContext,
            );
            await this.appendEvent(resultEvent, modelTraceContext);
            state.events.push(resultEvent);
            finishedToolIds.push(toolCallId);
            if (failed) toolErrorCount += 1;
            else toolSuccessCount += 1;
            state.toolCallCount += 1;
          }
          return;
        }
        if (item.type === "reasoning") {
          const delta = item.contentDelta ?? "";
          if (!delta) return;
          const streamItemId = item.id ?? "reasoning";
          if (!reasoningStarted) {
            reasoningStarted = true;
            streamedReasoningItemId = streamItemId;
            emit({ assistantMessageId, delta: "", done: false, kind: "reasoning_start" });
          } else if (streamedReasoningItemId !== streamItemId) {
            streamedReasoningItemId = streamItemId;
            emit({ assistantMessageId, delta: "\n\n", done: false, kind: "reasoning_delta" });
          }
          emit({ assistantMessageId, delta, done: false, kind: "reasoning_delta" });
          await queue.maybeApplyBackpressure();
          return;
        }
        if (item.type === "agent_message") {
          const delta = item.contentDelta ?? "";
          if (!delta) return;
          const streamItemId = item.id ?? "agent_message";
          if (!textStarted) {
            textStarted = true;
            streamedTextItemId = streamItemId;
            emit({ assistantMessageId, delta: "", done: false, kind: "text_start" });
          } else if (streamedTextItemId !== streamItemId) {
            streamedTextItemId = streamItemId;
            emit({ assistantMessageId, delta: "\n\n", done: false, kind: "text_delta" });
          }
          emit({ assistantMessageId, delta, done: false, kind: "text_delta" });
          await queue.maybeApplyBackpressure();
        }
      },
    });
  } catch (error) {
    const endedAt = Date.now();
    const failureMessage = error instanceof Error ? error.message : String(error);
    for (const live of startedTools.values()) {
      if (live.completed) continue;
      live.completed = true;
      try {
        await this.persistPart(
          {
            id: live.partId,
            sessionID: this.sessionId,
            messageID: assistantMessageId,
            type: "tool",
            callID: live.id,
            tool: live.name,
            metadata: { minimaxKernel: true },
            state: {
              status: "error",
              input: live.input,
              error: failureMessage,
              metadata: { minimaxKernel: true },
              time: { start: live.startedAt, end: endedAt },
            },
          },
          modelTraceContext,
        );
        const failureEvent = this.createEvent(
          SessionEventType.ToolCallResult,
          {
            toolCallId: live.id as ToolCallId,
            result: {
              success: false,
              content: "",
              error: {
                type: CoreErrorType.ToolExecutionFailed,
                code: "MINIMAX_TOOL_INTERRUPTED",
                message: failureMessage,
              },
            },
            duration: Math.max(0, endedAt - live.startedAt),
          },
          modelTraceContext,
        );
        await this.appendEvent(failureEvent, modelTraceContext);
        state.events.push(failureEvent);
      } catch {
        /* keep original kernel failure */
      }
    }
    emit({ assistantMessageId, delta: "", done: true, kind: "error" });
    await queue.drain().catch(() => undefined);
    throw error;
  }
  if (!textStarted && result.text) {
    textStarted = true;
    emit({ assistantMessageId, delta: "", done: false, kind: "text_start" });
    emit({ assistantMessageId, delta: result.text, done: false, kind: "text_delta" });
  }
  if (textStarted) {
    emit({ assistantMessageId, delta: "", done: false, kind: "text_end" });
  }
  if (!reasoningStarted && result.reasoning) {
    reasoningStarted = true;
    emit({ assistantMessageId, delta: "", done: false, kind: "reasoning_start" });
    emit({ assistantMessageId, delta: result.reasoning, done: false, kind: "reasoning_delta" });
  }
  if (reasoningStarted) {
    emit({ assistantMessageId, delta: "", done: false, kind: "reasoning_end" });
  }
  emit({ assistantMessageId, delta: "", done: true, kind: "finish" });
  await queue.drain();

  if (finishedToolIds.length > 0) {
    const batchEvent = this.createEvent(
      SessionEventType.ToolBatchComplete,
      {
        toolCallIds: finishedToolIds,
        successCount: toolSuccessCount,
        errorCount: toolErrorCount,
      },
      modelTraceContext,
    );
    await this.appendEvent(batchEvent, modelTraceContext);
    state.events.push(batchEvent);
  }

  const usage: ModelUsage = {
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    totalTokens: result.usage.totalTokens,
    reasoningTokens: result.usage.reasoningTokens,
    cacheReadTokens: result.usage.cacheReadTokens,
    cacheWriteTokens: result.usage.cacheWriteTokens,
  };
  const text = result.text;
  if (result.reasoning.trim()) {
    await this.persistPart(
      {
        id: createPartId(),
        sessionID: this.sessionId,
        messageID: assistantMessageId,
        type: "reasoning",
        text: result.reasoning,
        time: { start: assistantCreatedAt, end: Date.now() },
      },
      modelTraceContext,
    );
  }
  const runtimeResult = {
    finishReason: "stop",
    text,
    textBlocks: text ? [{ type: "text" as const, text }] : undefined,
    usage,
  };
  await persistTextBlockParts(
    this,
    {
      messageId: assistantMessageId,
      textBlocks: runtimeResult.textBlocks,
      text,
      time: { start: assistantCreatedAt, end: Date.now() },
    },
    modelTraceContext,
  );
  state.modelResponse = text;
  state.modelStepCount += 1;
  state.tokenCount += getModelUsageTotalTokens(usage);
  if (usage.cacheReadTokens && usage.cacheReadTokens > 0) {
    this.messageHistory.setCacheHit(usage.cacheReadTokens);
  }
  const modelCompleteEvent = this.createEvent(
    SessionEventType.ModelComplete,
    {
      content: text,
      ...(executionContextWindow !== undefined ? { contextWindow: executionContextWindow } : {}),
      querySource,
      stopReason: "stop",
      usage,
      toolCallCount: finishedToolIds.length,
    },
    modelTraceContext,
  );
  await this.appendEvent(modelCompleteEvent, modelTraceContext);
  state.events.push(modelCompleteEvent);
  await recordMainTurnModelUsage(this, state, {
    assistantMessageId,
    model,
    modelTraceContext,
    networkEventStartIndex: state.events.length - 1,
    result: runtimeResult,
    startedAt: assistantCreatedAt,
    status: "completed",
    toolCallCount: finishedToolIds.length,
  });
  state.turnMachine = new TurnMachineImpl(
    state.turnMachine.receiveModelResponse(state.modelResponse),
  );
  this.logger?.info("MiniMax kernel model request completed", {
    ...traceContextToLogContext(modelTraceContext),
    durationMs: Date.now() - assistantCreatedAt,
    event: "model.request.completed",
    module: "core.runtime",
    minimaxSessionId: result.sessionId ?? null,
    status: "completed",
    toolCalls: result.toolCallNames,
    totalTokens: state.tokenCount,
  });
  const assistantCommitted = await persistCompletedAssistantStep(this, state, {
    assistantPersistenceAnchor,
    assistantCreatedAt,
    assistantMessageId,
    includeEmptyAssistant: true,
    modelTraceContext,
    result: runtimeResult,
  });
  if (assistantCommitted) recordModelHistoryRound(state);
  if (state.activeTurn) state.activeTurn.steerable = false;
  state.stableProductStartMessageId = state.currentUserMessageId;
  state.stableBoundaryAssistantMessageId = assistantMessageId;
  state.turnMachine = new TurnMachineImpl(
    state.turnMachine.complete(state.modelResponse, "success"),
  );
}

export { isMinimaxKernelEnabled };

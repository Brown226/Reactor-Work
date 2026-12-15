/**
 * [本地定制] 运行时会话消息 → DS-Bot 聊天 item 的投影。
 *
 * 从 BotClusterView 拆出：这是「宿主消息格式 → vendor 视图格式」的适配，
 * 放在视图组件里会让 BotClusterView 超过单文件 800 行上限。
 *
 * [Reactor 本地定制] 对齐 Octop 的回合渲染：
 * - 一回合内「思考 + 工具调用」收进一条可折叠的过程摘要，正文不塞进过程；
 * - 最后一段正文作为答案气泡；若中途出现「文本 → 工具 → 结论」，
 *   答案只取最后一段，否则把同一轮的多段文本合并（对齐 Octop 的 joinAnswerParts）；
 * - 工具带上名称、状态、入参/输出/错误，展开时能看细节。
 */
import { getConversationMessageProjectionPolicy } from "@zcode/shared";
import type { DsBotChatItem } from "./botStore.js";
import type { TurnChanges } from "./botTurnChanges.js";

export interface ChatProcessTool {
  name: string;
  title: string;
  status: "running" | "completed" | "failed";
  /** [本地定制] 上游 toolCallId：原生卡片的身份键。 */
  toolId?: string;
  input?: string;
  /** [本地定制] 原始入参对象：原生 ToolCallBlock 按结构化入参分流，必须保留。 */
  inputRaw?: unknown;
  output?: string;
  error?: string;
  /** [本地定制] 首次出现时间，原生卡片用它判定「长时间运行」。 */
  startedAt?: number;
  /** [本地定制] 富工具（提问/视图/密钥/连接器/邮件/电脑操作等）不塞进折叠，单独露出。 */
  pinned?: boolean;
}

export interface ChatProcessStep {
  kind: "thinking" | "tool";
  /** 工具标题或思考的短标签。 */
  label: string;
  /** 思考正文（展开时显示）。 */
  text?: string;
  /** 工具详情（展开时显示）。 */
  tool?: ChatProcessTool;
}

interface AssistantEntry {
  kind: "text" | "thinking" | "tool";
  text: string;
  id?: string;
  tool?: ChatProcessTool;
}

/**
 * 把 Reactor 的 `ZCodeMessageWithParts[]` 投影成 DS-Bot 的聊天 item。
 *
 * `turnChanges` 来自 `getTaskSnapshot()`：运行时消息的 `info` 没有 `turnIndex`，
 * 所以用 `info.messageId` 去 `turnByMessageId` 映射里查，再把该轮的改动摘要
 * 挂到答案 item 的 `changes` 字段上（`ChangesCard` 的入口）。
 */
export function toDsBotChatItems(
  messages: unknown[],
  turnChanges?: TurnChanges,
  taskId?: string,
): DsBotChatItem[] {
  const items: DsBotChatItem[] = [];
  let entries: AssistantEntry[] = [];
  let errors: Array<{ text: string; code?: string; time: number }> = [];
  let turnStart = 0;
  let lastAssistantSettled = false;

  const flushTurn = (live: boolean) => {
    const texts = entries.filter((entry) => entry.kind === "text");
    const steps = entries.filter(
      (entry): entry is AssistantEntry & { kind: "thinking" | "tool" } =>
        entry.kind !== "text",
    );
    const answerText = answerOf(entries, texts);
    const answer = answerText ? texts.at(-1) : undefined;
    const firstTime = turnStart || Date.now();
    const toolCount = steps.filter((step) => step.kind === "tool").length;
    const thinkingCount = steps.length - toolCount;

    if (steps.length > 0) {
      items.push({
        kind: "process",
        time: firstTime,
        toolCount,
        thinkingCount,
        ...(live ? { live: true } : {}),
        steps: steps.map((entry): ChatProcessStep =>
          entry.kind === "tool"
            ? {
                kind: "tool",
                label: entry.tool?.title || entry.tool?.name || entry.text,
                ...(entry.tool ? { tool: entry.tool } : {}),
              }
            : { kind: "thinking", label: truncate(entry.text, 40), text: entry.text },
        ),
      });
    }

    if (answerText && answer) {
      const messageId = answer.id;
      const turnIndex = messageId
        ? turnChanges?.turnByMessageId.get(messageId)
        : undefined;
      const changes =
        turnIndex !== undefined ? turnChanges?.summaries.get(turnIndex) : undefined;
      items.push({
        kind: "bot",
        text: answerText,
        time: firstTime,
        ...(messageId ? { id: messageId } : {}),
        ...(changes && turnIndex !== undefined
          ? {
              changes: {
                ...changes,
                ...(taskId ? { taskId } : {}),
                turnIndex,
              },
            }
          : {}),
      });
    }

    // [本地定制] 流失败不混进答案气泡：单独一条错误行，和 Octop 的 errorMessages 一致。
    for (const error of errors) {
      items.push({ kind: "error", text: error.text, time: error.time, code: error.code });
    }
    entries = [];
    errors = [];
    turnStart = 0;
  };

  for (const message of messages ?? []) {
    const info = (message as any)?.info;
    if (!info) continue;
    const role = info.role;
    if (role !== "user" && role !== "assistant") continue;
    // 会话里有一批「provider context」消息（SessionStart hook、AGENTS.md、环境说明等），
    // 它们是模型输入而不是用户说的话。主会话用同一套投影策略把它们判成
    // providerContextOnly / hiddenSynthetic；这里必须复用，否则 Bot 聊天区会把
    // 几万字的系统上下文当成用户气泡显示。
    const rawParts = Array.isArray((message as any)?.parts)
      ? (message as any).parts
      : [];
    const policy = getConversationMessageProjectionPolicy({
      info,
      parts: rawParts.filter(Boolean),
    } as never);
    if (policy !== "realUserInput" && policy !== "visibleAssistant") continue;

    const time = Number(
      (message as any)?.info?.time?.created ??
        (message as any)?.createdAt ??
        Date.now(),
    );

    if (role === "user") {
      flushTurn(false);
      const text = extractText(message as any);
      if (!text) continue;
      items.push({ kind: "user", text, time });
      lastAssistantSettled = true;
      continue;
    }

    // [本地定制] 出错的 assistant 消息只当错误行，不参与过程/答案投影。
    const error = errorOf(message as any);
    if (error) {
      errors.push({ ...error, time });
      lastAssistantSettled =
        typeof (message as any)?.info?.time?.completed === "number";
      continue;
    }

    if (!turnStart) turnStart = time;
    lastAssistantSettled =
      typeof (message as any)?.info?.time?.completed === "number";
    const messageId =
      typeof info.messageId === "string"
        ? info.messageId
        : typeof info.id === "string"
          ? info.id
          : undefined;
    for (const part of rawParts) {
      if (part?.type === "text" && part?.synthetic !== true && part?.ignored !== true) {
        const text = typeof part.text === "string" ? part.text.trim() : "";
        if (!text) continue;
        entries.push({ kind: "text", text, ...(messageId ? { id: messageId } : {}) });
      } else if (part?.type === "reasoning" && typeof part.text === "string") {
        const text = part.text.trim();
        if (!text) continue;
        entries.push({ kind: "thinking", text, ...(messageId ? { id: messageId } : {}) });
      } else if (part?.type === "tool" && typeof part.tool === "string") {
        entries.push({
          kind: "tool",
          text: part.tool,
          ...(messageId ? { id: messageId } : {}),
          tool: toolOf(part),
        });
      }
    }
  }

  // 最后一条 assistant 没有完成时间，说明这轮还在生成。
  flushTurn(!lastAssistantSettled);
  return items;
}

/** 「1:1 ReAct」时答案只取最后一段；纯碎片/流式则按 Octop 的方式拼接。 */
function answerOf(entries: AssistantEntry[], texts: AssistantEntry[]): string | undefined {
  if (texts.length === 0) return undefined;
  if (texts.length === 1 || !hasCompletedToolBetweenTexts(entries)) {
    return texts.length === 1 ? texts[0]?.text : joinAnswerParts(texts.map((entry) => entry.text));
  }
  return texts.at(-1)?.text;
}

function hasCompletedToolBetweenTexts(entries: AssistantEntry[]): boolean {
  let sawText = false;
  let sawToolAfterText = false;
  for (const entry of entries) {
    if (entry.kind === "tool" && entry.tool?.status !== "running" && sawText) {
      sawToolAfterText = true;
    }
    if (entry.kind === "text" && sawToolAfterText) return true;
    if (entry.kind === "text") sawText = true;
  }
  return false;
}

/** 同一轮被流式拆成多段文本时合并，避免重复片段越拼越长。 */
function joinAnswerParts(parts: string[]): string {
  let out = "";
  for (const part of parts) {
    if (!part) continue;
    if (!out) {
      out = part;
      continue;
    }
    if (part === out || out.endsWith(part)) continue;
    if (part.startsWith(out) || part.endsWith(out)) {
      out = part.length > out.length ? part : out;
      continue;
    }
    const needSpace =
      !/\s$/u.test(out) && !/^\s/u.test(part) && !/^[，。！？、,.!?;:]/u.test(part);
    out += needSpace ? ` ${part}` : part;
  }
  return out;
}

/** 取一条 assistant 消息上的错误信息；兼容 info.error / errorInfo / 顶层 error。 */
function errorOf(message: any): { text: string; code?: string } | undefined {
  const info = message?.info ?? {};
  const raw = info.error ?? info.errorInfo ?? message?.error;
  if (!raw) return undefined;
  if (typeof raw === "string") return { text: raw.trim() };
  const data = raw.data ?? {};
  const text =
    (typeof raw.message === "string" && raw.message.trim()) ||
    (typeof data.message === "string" && data.message.trim()) ||
    (typeof raw.text === "string" && raw.text.trim()) ||
    "";
  const code =
    (typeof raw.code === "string" && raw.code) ||
    (typeof data.code === "string" && data.code) ||
    "";
  return {
    text: text || "模型请求失败",
    ...(code ? { code } : {}),
  };
}

/** 有专属 UI 的工具：折叠里不吞掉，作为过程摘要的兄弟行直接显示。 */
export const PINNED_TOOLS = new Set([
  "ask_user",
  "ask_user_question",
  "request_secret",
  "request_connector",
  "mail_send",
  "show_view",
  "browser_handoff",
  "computer_handoff",
  "create_bot",
  "update_bot",
  "create_group",
  "update_group",
  "delete_group",
  "group_relay",
  "post_to_group",
  "read_group_chat",
]);

/** 工具 part → 展开区需要的最小信息（入参/输出都截断，避免一条消息撑爆渲染）。 */
function toolOf(part: any): ChatProcessTool {
  const state = part.state ?? {};
  const name = typeof part.tool === "string" ? part.tool : "tool";
  const title =
    typeof state.title === "string" && state.title.trim() ? state.title.trim() : name;
  const toolId =
    typeof part.id === "string"
      ? part.id
      : typeof part.toolCallId === "string"
        ? part.toolCallId
        : undefined;
  const status =
    state.status === "completed"
      ? "completed"
      : state.status === "error"
        ? "failed"
        : "running";
  return {
    name,
    title,
    status,
    ...(toolId ? { toolId } : {}),
    ...(PINNED_TOOLS.has(name) ? { pinned: true } : {}),
    ...(state.input !== undefined ? { input: pretty(state.input) } : {}),
    // 原始入参：原生 ToolCallBlock 的 renderer 要靠它分流（command / file_path …）。
    ...(state.input !== undefined ? { inputRaw: state.input } : {}),
    ...(typeof state.output === "string" || state.output !== undefined
      ? { output: pretty(state.output) }
      : {}),
    ...(typeof state.error === "string" || state.error !== undefined
      ? { error: pretty(state.error) }
      : {}),
    ...(typeof state.time?.start === "number" ? { startedAt: state.time.start } : {}),
  };
}

function pretty(value: unknown, limit = 1600): string {
  let text: string;
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  const flat = text.replace(/\r\n/g, "\n").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

function truncate(text: string, limit: number) {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

/** 从消息里取纯文本：只取 type='text' 的正文片段，跳过 reasoning / tool 等。 */
function extractText(message: any) {
  const parts = (message as any)?.parts ?? (message as any)?.content;
  if (typeof parts === "string") return parts;
  if (!Array.isArray(parts)) return "";
  const texts = [];
  for (const part of parts) {
    if (typeof part === "string") texts.push(part);
    else if (
      part?.type === "text" &&
      part?.synthetic !== true &&
      part?.ignored !== true &&
      typeof part.text === "string"
    )
      texts.push(part.text);
  }
  return texts.join("\n");
}

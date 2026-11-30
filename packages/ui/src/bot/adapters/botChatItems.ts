/**
 * [本地定制] 运行时会话消息 → DS-Bot 聊天 item 的投影。
 *
 * 从 BotClusterView 拆出：这是「宿主消息格式 → vendor 视图格式」的适配，
 * 放在视图组件里会让 BotClusterView 超过单文件 800 行上限。
 */
import { getConversationMessageProjectionPolicy } from "@zcode/shared";
import type { DsBotChatItem } from "./botStore.js";
import type { TurnChanges } from "./botTurnChanges.js";

/**
 * 把 Reactor 的 `ZCodeMessageWithParts[]` 投影成 DS-Bot 的聊天 item。
 *
 * 只保留真实用户输入与可见 assistant 正文；provider context、工具调用、推理等
 * 不在这条投影里（首版按文本投影，避免视图拿到不认识的 kind 白屏）。
 *
 * `turnChanges` 来自 `getTaskSnapshot()`：运行时消息的 `info` 没有 `turnIndex`，
 * 所以用 `info.messageId` 去 `turnByMessageId` 映射里查，再把该轮的改动摘要
 * 挂到 assistant item 的 `changes` 字段上（`ChangesCard` 的入口）。
 */
export function toDsBotChatItems(
  messages: unknown[],
  turnChanges?: TurnChanges,
  taskId?: string,
): DsBotChatItem[] {
  const items: DsBotChatItem[] = [];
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
    const text = extractText(message as any);
    if (!text) continue;

    // 运行时消息的 id 字段叫 `messageId`，不是 `id`。
    const messageId =
      typeof info.messageId === "string"
        ? info.messageId
        : typeof info.id === "string"
          ? info.id
          : undefined;
    const turnIndex = messageId
      ? turnChanges?.turnByMessageId.get(messageId)
      : undefined;
    const changes =
      role === "assistant" && turnIndex !== undefined
        ? turnChanges?.summaries.get(turnIndex)
        : undefined;
    items.push({
      kind: role === "user" ? "user" : "bot",
      text,
      time: Number(
        (message as any)?.info?.time?.created ??
          (message as any)?.createdAt ??
          Date.now(),
      ),
      ...(messageId ? { id: messageId } : {}),
      // 只有 assistant 挂改动：一轮的改动归属那轮的回复，挂到用户消息上语义就错了。
      // `taskId` / `turnIndex` 必须一起带下去，审查端点靠它们读同一轮的快照。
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
  return items;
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

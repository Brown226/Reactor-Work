/**
 * [本地定制] 工具调用卡片 —— 直接复用原生的 `ToolCallBlock`。
 *
 * 为什么不再自己画：Bot 原来的工具行只是「名字 + 状态 + 一段 pre 文本」，
 * 而原生卡片按工具身份分流（execute / read / edit / mcp / 子代理 / 计划 …），
 * 能显示命令输出、文件读写摘要、逐行 diff、进度条与错误详情。自己重写这套
 * 等于把 ToolCallBlocks 复刻一遍，且永远追不上。这里做的是**形状转换**：
 * Bot 的 `ChatProcessTool` → 原生 `TaskChatToolCallTreeNode`。
 *
 * 关键字段是 `input`：原生 renderer 按结构化入参分流（`command` / `file_path` …），
 * 所以必须传原始对象，不能传 JSON 字符串。`inputRaw` 由 store 侧保留。
 */
import { useMemo } from "react";
import { ToolCallBlock } from "@/ToolCallBlocks.js";
import { DEFAULT_CODE_PREVIEW_SETTINGS } from "@/lib/codePreviewSettings.js";
import { useBotHost } from "./botHostContext.js";

/** Bot 的过程工具状态 → 原生 `ChatToolCall.status` 词表。 */
function legacyStatus(status) {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return "in_progress";
}

/**
 * `ChatProcessTool` → `TaskChatToolCallTreeNode`。
 *
 * 只填原生 renderer 实际读取的字段：`toolName`/`kind` 决定分流，
 * `input` 决定 renderer 取哪几个参数，`output`/`error` 决定展开区内容。
 */
export function botToolToCallNode(tool, toolId) {
  const status = legacyStatus(tool.status);
  const name = tool.name || tool.title || "tool";
  // inputRaw 缺席时退回解析 input 字符串（历史数据只存了 pretty 后的文本）。
  let input = tool.inputRaw;
  if (input === undefined && typeof tool.input === "string" && tool.input) {
    try {
      input = JSON.parse(tool.input);
    } catch {
      input = tool.input;
    }
  }
  return {
    toolCall: {
      toolId: toolId || `${name}:${tool.title || ""}`,
      toolName: name,
      kind: name,
      input,
      status,
      ...(tool.output !== undefined ? { output: tool.output } : {}),
      ...(tool.error !== undefined ? { error: tool.error } : {}),
      ...(tool.startedAt !== undefined ? { startedAt: tool.startedAt } : {}),
      raw: {
        status,
        toolName: name,
        ...(tool.inputRaw !== undefined ? { input: tool.inputRaw } : {}),
        ...(tool.output !== undefined ? { rawOutput: tool.output } : {}),
      },
    },
    childToolCalls: [],
  };
}

export function BotToolCallCard({ tool, toolId, sessionId }) {
  const host = useBotHost();
  const node = useMemo(() => botToolToCallNode(tool, toolId), [tool, toolId]);
  return (
    <ToolCallBlock
      toolCallNode={node}
      workspacePath={host.workspacePath}
      workspaceIdentity={host.workspaceIdentity}
      sessionId={sessionId ?? host.sessionId}
      theme={host.theme ?? "system"}
      codePreviewSettings={host.codePreviewSettings ?? DEFAULT_CODE_PREVIEW_SETTINGS}
      // 流式阶段新出现的卡片播一次入场动画，与正文的逐字淡入同一节奏。
      streamingEntranceActive={tool.status === "running"}
    />
  );
}
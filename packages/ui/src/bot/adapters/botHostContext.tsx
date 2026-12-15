/**
 * [本地定制] Bot 视图的宿主上下文。
 *
 * 为什么需要：Bot 聊天区要复用原生的消息/工具渲染内核
 * （`MessageResponse` / `ToolCallBlock`），它们都要求宿主注入
 * `workspacePath` / `theme` / `codePreviewSettings` / `sessionId`。
 * 这些值只有 `BotClusterView`（React 侧）拿得到，而聊天视图是 vendor 的
 * `DsBotApp`（用 h() 写的独立子树）。
 *
 * 用 Context 而不是模块级单例：Bot 集群可能在分屏里同时存在多个实例
 * （不同 workspace），单例会让它们互相覆盖。
 */
import { createContext, useContext, type ReactNode } from "react";
import type { CodePreviewSettings } from "@/lib/codePreviewSettings.js";

export interface BotHostValue {
  workspacePath: string;
  workspaceIdentity?: string;
  theme: "light" | "dark" | "system";
  sessionId?: string | null;
  codePreviewSettings?: CodePreviewSettings;
}

const EMPTY: BotHostValue = {
  workspacePath: "",
  theme: "system",
};

const BotHostContext = createContext<BotHostValue>(EMPTY);

export function BotHostProvider({
  value,
  children,
}: {
  value: BotHostValue;
  children: ReactNode;
}) {
  return <BotHostContext.Provider value={value}>{children}</BotHostContext.Provider>;
}

export function useBotHost(): BotHostValue {
  return useContext(BotHostContext);
}
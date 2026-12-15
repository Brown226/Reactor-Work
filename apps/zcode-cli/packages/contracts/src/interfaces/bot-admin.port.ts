// ============================================================
// Bot Admin Port - 运行时把「建 Agent / 给 Agent 发消息」交回渲染进程
// ============================================================
// 存在理由只有一个：Bot 的事实落在渲染进程（项目走 projectService，人格在 localStorage，
// 模型/分组/工作目录在本地 flags，见 packages/ui/src/bot/adapters/botStore.ts 的 createBot）。
// CLI 进程没有这些存储，也没有 workspace 侧的 UI store，所以工具层只能把意图递回宿主，
// 由宿主转给渲染进程执行，再把结果带回来。
//
// 端口刻意**异步**：跨进程往返，且渲染进程可能正在重挂载。失败的语义由实现决定
// （抛错即可），handler 负责把它翻成可读的业务失败。

import type { SessionEvent } from "../events/session.events.js";

/** 新建 Agent 的入参；默认值与界面「新建 Agent」完全一致。 */
export interface BotAdminCreateInput {
  /** 角色名，也就是侧栏里的 Agent 名。必填。 */
  name: string;
  /** 人格里的「角色」。 */
  role?: string;
  /** 人格里的角色说明（系统提示的宿主侧版本）。 */
  instructions?: string;
  /** 卡片上的一句话说明。 */
  description?: string;
  /** 规范形 `providerId/modelId`；缺省跟随宿主默认。 */
  model?: string;
  /** 侧栏分组；缺省不分组。 */
  sectionId?: string | null;
}

export interface BotAdminCreateResult {
  botId: string;
  name: string;
  /** 该 Agent 自己的工作目录；宿主没给就缺席。 */
  workDir?: string;
}

export interface BotAdminMessageInput {
  /** 目标 Agent：名称或 id，由渲染侧解析。 */
  bot: string;
  text: string;
}

export interface BotAdminMessageResult {
  botId: string;
  name: string;
}

/**
 * 一次工具调用给宿主的上下文。
 *
 * 端口本身是单例（每个 Host 一份），靠这份上下文区分「哪一次调用、写进哪个会话的事件流」。
 * `traceId` 是 SessionEvent 的必填项；`emitEvent` 缺席即宿主没接事件流，直接以能力缺席失败，
 * 不留下一条渲染侧永远看不到的挂起请求。
 */
export interface BotAdminCallContext {
  sessionId: string;
  toolCallId: string;
  traceId: string;
  turnId?: string;
  signal: AbortSignal;
  emitEvent?: (event: SessionEvent) => Promise<void>;
}

export interface BotAdminPort {
  /** 新建一个持久 Agent；失败抛错（错误 message 会原样成为工具失败原因）。 */
  createBot(input: BotAdminCreateInput, context: BotAdminCallContext): Promise<BotAdminCreateResult>;
  /**
   * 给指定 Agent 的会话递一条消息。
   *
   * 只保证「递到了」，不等待对方完整回答——与宿主侧「回复里点名即转发」同语义。
   */
  messageBot(input: BotAdminMessageInput, context: BotAdminCallContext): Promise<BotAdminMessageResult>;
}

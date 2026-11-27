/**
 * [本地定制] Bot 后台任务 —— 移植自上游 DS-Bot v0.3.9 `src/host/bot-tasks.js`（#783）。
 *
 * 上游模型：每个任务是一条独立 Session，存在 `bot.tasks[]` 里，有自己的生命周期
 * 状态机，消息经 `rt.deliver` 投递。
 *
 * Reactor 的对应物是 `ZCodeTaskService`：一条任务本来就是独立 Session，已有
 * 创建 / 发送 / 停止 / 读历史 / 读快照的能力。因此这里**不做第二套任务存储**，
 * 只做形状投影：
 *
 * - `bot-task-read`  → `deps.readEarlier`（读该任务的消息分页）
 * - `bot-task-send`  → `deps.sendMessage`（向该任务追加一条用户消息）
 * - `bot-stop-task`  → `deps.stopGeneration`（停止该任务）
 *
 * 状态唯一所有者仍是 `ZCodeTaskService`；本模块只在读取时投影，不缓存。
 */

import type { DsBotChatPage } from "./botStore.js";

/** 运行中的任务状态（与上游 `ACTIVE_TASK_STATUSES` 对齐）。 */
export const ACTIVE_TASK_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "waiting_work",
  "waiting_approval",
]);

/** DS-Bot 视图读的后台任务形状（`bot-tasks.js` 的 task）。 */
export interface DsBotBackgroundTask {
  id: string;
  title: string;
  status: string;
  startedAt?: number;
  updatedAt?: number;
  roomId?: string;
}

/** 一个会话的投影输入。 */
export interface BackgroundTaskPart {
  taskId: string;
  title?: string;
  createdAt?: number;
  updatedAt?: number;
  status?: string;
}

export function isActiveTask(task: DsBotBackgroundTask | undefined | null): boolean {
  return task !== undefined && task !== null && ACTIVE_TASK_STATUSES.has(task.status);
}

/**
 * 把 Reactor 的会话 + 运行状态投影成 DS-Bot 的任务形状。
 * 当前前台会话不算后台任务，由 `excludeSessionId` 排除。
 */
export function tasksOfBot(input: {
  parts: readonly BackgroundTaskPart[];
  isRunning(taskId: string): boolean;
  approvalOf(taskId: string): string | undefined;
  roomId?: string;
  excludeSessionId?: string;
}): DsBotBackgroundTask[] {
  const out: DsBotBackgroundTask[] = [];
  for (const part of input.parts) {
    const id = part.taskId;
    if (id === input.excludeSessionId) continue;
    const running = input.isRunning(id);
    const approval = input.approvalOf(id);
    const status = approval
      ? "waiting_approval"
      : running
        ? "running"
        : part.status === "failed"
          ? "failed"
          : "completed";
    out.push({
      id,
      title: part.title?.trim() || id,
      status,
      ...(part.createdAt !== undefined ? { startedAt: part.createdAt } : {}),
      ...(part.updatedAt !== undefined ? { updatedAt: part.updatedAt } : {}),
      ...(input.roomId ? { roomId: input.roomId } : {}),
    });
  }
  return out;
}

/** 后台任务端点依赖：全部转发到 Reactor 既有能力，不新建存储。 */
export interface BotTaskDeps {
  readEarlier(input: { taskId: string; cursor?: string }): Promise<DsBotChatPage>;
  sendMessage(input: { taskId: string; text: string }): Promise<void>;
  stopGeneration(input: { taskId: string }): Promise<void>;
}

export function createBotTaskGroups(deps: BotTaskDeps) {
  return {
    /** 读一个任务的消息分页（上游 `bot-task-read`）。 */
    async readTask(
      payload?: { taskId?: string; cursor?: string } | null,
    ): Promise<{ sessionId: string | null; items: DsBotChatPage["items"]; cursor: string | null }> {
      const taskId = payload?.taskId;
      if (!taskId) return { sessionId: null, items: [], cursor: null };
      const page = await deps.readEarlier({
        taskId,
        ...(payload?.cursor ? { cursor: payload.cursor } : {}),
      });
      return { sessionId: taskId, items: page.items, cursor: page.cursor };
    },
    /** 向一个后台任务追加消息（上游 `bot-task-send`）。 */
    async sendTask(payload?: { taskId?: string; text?: string } | null): Promise<{ ok: boolean }> {
      const taskId = payload?.taskId;
      const text = typeof payload?.text === "string" ? payload.text.trim() : "";
      if (!taskId || text === "") return { ok: false };
      await deps.sendMessage({ taskId, text });
      return { ok: true };
    },
    /** 停止一个后台任务（上游 `bot-stop-task`）。 */
    async stopTask(payload?: { taskId?: string } | null): Promise<{ ok: boolean }> {
      const taskId = payload?.taskId;
      if (!taskId) return { ok: false };
      await deps.stopGeneration({ taskId });
      return { ok: true };
    },
  };
}

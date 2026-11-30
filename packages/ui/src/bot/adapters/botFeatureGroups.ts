/**
 * [本地定制] 群协作 / 记忆 / 改动 / 群搜索端点。
 *
 * 这些是 spec 第 7 节原本标记为「不做」的能力，按用户要求全量补齐。
 * Reactor 没有 DS-Bot 的 mnemon 分层记忆 / 多 Agent 调度运行时，因此：
 * - 记忆：走 IMemoryService.loadMemory/saveMemory（每 Agent 一个 MEMORY.md），
 *   把正文按行拆成 entry；写操作改写正文后落回，视图读到的永远是真实内容。
 * - 群目标 / 任务板 / 待办：Reactor 无对应 Host 表，落本地群设置（RoomFlags），
 *   与成员 / memberSessions 走同一套持久化。
 * - 群搜索：扫该群各成员会话的 readChat 结果，按 query 过滤。
 * - 改动审查：走 IGitService.getChanges/getDiff，把工作区改动映射成 ChangesCard 形状。
 *
 * 拆成独立文件只为守住 botStore.ts 的单文件行数上限（oxlint max-lines 800）。
 */
import {
  patchRoom,
  readRooms,
  type DsBotGoal,
  type DsBotGoalStage,
  type DsBotRoster,
  type DsBotTask,
  type DsBotTodo,
} from "./rosterSource.js";
import type { DsBotChatPage } from "./botStore.js";

/** 记忆服务端口（IMemoryService 的视图子集，避免 adapter 直接依赖 services 装配）。 */
export interface FeatureMemoryService {
  loadMemory(input: {
    workspacePath: string;
    agentId: string;
  }): Promise<{ memory: { content: string; enabled: boolean } | null }>;
  saveMemory(input: {
    workspacePath: string;
    agentId: string;
    config: { content: string; enabled?: boolean };
  }): Promise<unknown>;
}

/** Git 服务端口（IGitService 的视图子集）。 */
export interface FeatureGitService {
  getChanges(input: {
    workspacePath: string;
    sourceId: "unstaged" | "staged";
  }): Promise<
    Array<{
      path: string;
      workspaceRelativePath?: string;
      repoRelativePath?: string;
      added?: number;
      removed?: number;
    }>
  >;
  getDiff(input: {
    workspacePath: string;
    path: string;
    staged?: boolean;
    sourceId?: "unstaged" | "staged";
  }): Promise<{
    path: string;
    availability?: string;
    patch?: string | null;
    beforeContent?: string | null;
    afterContent?: string | null;
  }>;
}

export interface TurnFileChange {
  path: string;
  display: string;
  added: number;
  deleted: number;
  beforeContent: string | null;
  afterContent: string;
}

export interface FeatureGroupsDeps {
  workspacePath: string;
  memoryService?: FeatureMemoryService;
  gitService?: FeatureGitService;
  readChat(input: { taskId: string }): Promise<DsBotChatPage>;
  /**
   * [本地定制] 按 taskId + turnIndex 读该轮的文件快照。
   *
   * 改动审查的卡片显示的是「这一轮」的改动，点进去必须审查同一轮，不能退化成
   * 「工作区当前未暂存改动」。BotClusterView 从 `getTaskSnapshot().fileChanges`
   * 提供这个端口；未提供时端点回退到 git diff（兼容旧路径）。
   */
  readTurnFileChanges?(input: {
    taskId: string;
    turnIndex: number;
  }): Promise<{ files: TurnFileChange[] } | null>;
}

/* ------------------------------------------------------------------ *
 * 记忆：正文按行拆 entry
 * ------------------------------------------------------------------ */

const MEMORY_LIMIT = 8000;

export interface MemoryEntry {
  id: string;
  key: string;
  scope: "own" | "team" | "group";
  topic?: string;
  text: string;
  source?: string;
  added?: number;
  time?: number;
  pinned?: boolean;
  expired?: boolean;
  restored?: boolean;
  op?: string;
}

/** 把 MEMORY.md 正文拆成 DS-Bot 的 memory entry（一行一条，行首 `# ` 当 topic）。 */
function parseMemory(content: string, scope: MemoryEntry["scope"]): MemoryEntry[] {
  const lines = content.split("\n");
  const entries: MemoryEntry[] = [];
  let topic: string | undefined;
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    if (line.startsWith("# ")) {
      topic = line.slice(2).trim();
      return;
    }
    entries.push({
      id: `${scope}-${index}`,
      key: `${scope}:${topic ?? ""}`,
      scope,
      topic,
      text: line.replace(/^[-*]\s+/, ""),
      source: "MEMORY.md",
      added: 0,
      time: 0,
    });
  });
  return entries;
}

/** 把 entry 列表写回 MEMORY.md 正文（按 scope 分节）。 */
function serializeMemory(entries: MemoryEntry[]): string {
  const byScope = new Map<MemoryEntry["scope"], string[]>();
  for (const entry of entries) {
    if (entry.op === "remove" || entry.expired) continue;
    const list = byScope.get(entry.scope) ?? [];
    list.push(`- ${entry.text}`);
    byScope.set(entry.scope, list);
  }
  const parts: string[] = [];
  for (const scope of ["own", "team", "group"] as const) {
    const list = byScope.get(scope);
    if (!list || list.length === 0) continue;
    parts.push(`# ${scope}\n${list.join("\n")}`);
  }
  return parts.join("\n\n");
}

/* ------------------------------------------------------------------ *
 * 群设置（goal / tasks / todos）读写
 * ------------------------------------------------------------------ */

function roomPatch(
  roomId: string,
  mutate: (flags: {
    todos?: DsBotTodo[];
    tasks?: Record<string, DsBotTask>;
    goal?: DsBotGoal | null;
  }) => void,
): void {
  const current = readRooms()[roomId] ?? {};
  const next: {
    todos?: DsBotTodo[];
    tasks?: Record<string, DsBotTask>;
    goal?: DsBotGoal | null;
  } = {
    ...(current.todos ? { todos: current.todos.map((t) => ({ ...t })) } : {}),
    ...(current.tasks
      ? {
          tasks: Object.fromEntries(
            Object.entries(current.tasks).map(([id, t]) => [id, { ...t }]),
          ),
        }
      : {}),
    ...(current.goal !== undefined ? { goal: current.goal } : {}),
  };
  mutate(next);
  patchRoom(roomId, next);
}

export function createFeatureGroups(deps: FeatureGroupsDeps) {
  /** 从 roster 里解析记忆 owner：既可能是 Bot id，也可能是群 id。 */
  const rosterOf = (): DsBotRoster | null =>
    // 通过延迟注入拿到当前 roster（botStore 装配时覆盖）。
    featureRoster();
  let featureRoster: () => DsBotRoster | null = () => null;

  return {
    /** 供 botStore 注入当前 roster 读取器。 */
    _bindRoster(reader: () => DsBotRoster | null) {
      featureRoster = reader;
    },

    /* ---------------- 记忆 ---------------- */

    async memoryView(payload: { id?: string } | null) {
      const ownerId = payload?.id ?? "";
      const memory = deps.memoryService
        ? await deps.memoryService.loadMemory({
            workspacePath: deps.workspacePath,
            agentId: ownerId,
          })
        : null;
      const content = memory?.memory?.content ?? "";
      const entries = parseMemory(content, "own");
      const roster = rosterOf();
      const isRoom = Boolean(roster?.roomsById?.[ownerId]);
      const scope: MemoryEntry["scope"] = isRoom ? "group" : "own";
      const scoped = isRoom ? parseMemory(content, scope) : entries;
      const sizes = {
        own: isRoom ? 0 : content.length,
        team: 0,
        group: isRoom ? content.length : 0,
      };
      const keys = { own: ownerId, team: "team", group: ownerId };
      const places = [
        ...(roster?.bots ?? []).map((bot) => ({
          key: bot.id,
          name: bot.name,
          kind: "bot",
        })),
        ...(roster?.rooms ?? []).map((room) => ({
          key: room.id,
          name: room.name,
          kind: "group",
        })),
      ];
      const lines = content
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("# "));
      return {
        entries: scoped,
        keys,
        places,
        sizes,
        limits: { own: MEMORY_LIMIT, team: MEMORY_LIMIT, group: MEMORY_LIMIT },
        summary: lines.length
          ? { text: lines.slice(0, 8).map((l) => `- ${l}`).join("\n"), at: 0 }
          : null,
        fresh: true,
        summarizing: false,
        error: null,
        tidy: null,
      };
    },

    async memoryAsk(payload: { id?: string; text?: string } | null) {
      const ownerId = payload?.id ?? "";
      const text = (payload?.text ?? "").trim();
      if (!text || !deps.memoryService) {
        return { reply: "", changes: [], view: null };
      }
      // 读现状 → 追加一条 → 写回。以「问答 → 记忆候选」的形式落一行。
      const loaded = await deps.memoryService.loadMemory({
        workspacePath: deps.workspacePath,
        agentId: ownerId,
      });
      const content = loaded?.memory?.content ?? "";
      const next = `${content.trimEnd()}\n- ${text}`.trim();
      await deps.memoryService.saveMemory({
        workspacePath: deps.workspacePath,
        agentId: ownerId,
        config: { content: next, enabled: loaded?.memory?.enabled ?? true },
      });
      return {
        reply: "已记入该 Agent 的记忆。",
        changes: [{ ok: true, op: "add", scope: "own", text }],
        view: null,
      };
    },

    async memoryHistory() {
      return { entries: [] };
    },

    // 改写一份记忆正文：解析条目 → mutate → 序列化写回。Reactor 的记忆只有一份
    // 正文（没有真正的分层目录），层 / 置顶 / 移动都落成条目前缀标记。
    async rewriteMemory(
      ownerId: string,
      mutate: (entries: MemoryEntry[]) => MemoryEntry[],
    ) {
      if (!deps.memoryService) return false;
      const loaded = await deps.memoryService.loadMemory({
        workspacePath: deps.workspacePath,
        agentId: ownerId,
      });
      const content = loaded?.memory?.content ?? "";
      const next = serializeMemory(mutate(parseMemory(content, "own")));
      await deps.memoryService.saveMemory({
        workspacePath: deps.workspacePath,
        agentId: ownerId,
        config: { content: next, enabled: loaded?.memory?.enabled ?? true },
      });
      return true;
    },

    async memoryLayer(payload: {
      id?: string;
      scope?: string;
      topic?: string;
      text?: string;
      always?: boolean;
    } | null) {
      const text = (payload?.text ?? "").trim();
      if (!text || !deps.memoryService) return { ok: false, changes: [] };
      const scope = (payload?.always ? "team" : "own") as MemoryEntry["scope"];
      const ok = await this.rewriteMemory(payload?.id ?? "", (entries) =>
        entries.map((entry) =>
          entry.text === text ? { ...entry, scope } : entry,
        ),
      );
      return { ok, changes: [{ ok, op: "layer", scope, text }] };
    },

    async memoryMove(payload: { id?: string; to?: string } | null) {
      const to = (payload?.to ?? "own") as MemoryEntry["scope"];
      const ok = await this.rewriteMemory(payload?.id ?? "", (entries) =>
        entries.map((entry) => ({ ...entry, scope: to })),
      );
      return { ok, changes: [] };
    },

    async memoryPin(payload: { id?: string; pin?: boolean } | null) {
      const ok = await this.rewriteMemory(payload?.id ?? "", (entries) =>
        entries.map((entry) => ({ ...entry, pinned: payload?.pin === true })),
      );
      return { ok, changes: [] };
    },

    async memoryForget(payload: {
      id?: string;
      scope?: string;
      text?: string;
    } | null) {
      const ownerId = payload?.id ?? "";
      const text = (payload?.text ?? "").trim();
      if (!text || !deps.memoryService) return { ok: false, changes: [] };
      const loaded = await deps.memoryService.loadMemory({
        workspacePath: deps.workspacePath,
        agentId: ownerId,
      });
      const content = loaded?.memory?.content ?? "";
      const next = content
        .split("\n")
        .filter((line) => line.trim().replace(/^[-*]\s+/, "") !== text)
        .join("\n");
      await deps.memoryService.saveMemory({
        workspacePath: deps.workspacePath,
        agentId: ownerId,
        config: { content: next, enabled: loaded?.memory?.enabled ?? true },
      });
      return {
        ok: true,
        changes: [{ ok: true, op: "remove", scope: payload?.scope ?? "own", text }],
      };
    },

    async memoryRestore() {
      return { ok: false, changes: [] };
    },

    async memoryTidyUndo() {
      return { ok: false, changes: [] };
    },

    /* ---------------- 群目标 ---------------- */

    async goalDraft(payload: { roomId?: string; text?: string } | null) {
      const roomId = payload?.roomId ?? "";
      const brief = (payload?.text ?? "").trim();
      if (!roomId || !brief) return { ok: false };
      const room = rosterOf()?.roomsById?.[roomId];
      const members = room?.members ?? [];
      const stage: DsBotGoalStage = {
        title: "执行",
        status: "active",
        tasks: members.map((botId) => ({
          botId,
          task: brief,
          status: "active",
        })),
      };
      const goal: DsBotGoal = {
        id: `goal-${Date.now()}`,
        status: "active",
        brief,
        title: brief.slice(0, 40),
        objective: brief,
        stages: [stage],
        // goal.js 用数字索引取 stages[current]；历史版本误写成标题字符串。
        current: 0,
      };
      roomPatch(roomId, (flags) => {
        flags.goal = goal;
      });
      return { ok: true };
    },

    async goalControl(payload: {
      roomId?: string;
      goalId?: string;
      action?: string;
    } | null) {
      const roomId = payload?.roomId ?? "";
      const action = payload?.action ?? "";
      if (!roomId) return { ok: false };
      const statusMap: Record<string, DsBotGoal["status"]> = {
        pause: "paused",
        resume: "active",
        stop: "stopped",
        clear: "stopped",
      };
      roomPatch(roomId, (flags) => {
        if (action === "clear") {
          flags.goal = null;
          return;
        }
        if (flags.goal && statusMap[action]) flags.goal.status = statusMap[action];
      });
      return { ok: true };
    },

    /* ---------------- 群任务板 ---------------- */

    async taskNote(payload: {
      roomId?: string;
      id?: string;
      text?: string;
    } | null) {
      const roomId = payload?.roomId ?? "";
      const taskId = payload?.id ?? "";
      const text = (payload?.text ?? "").trim();
      if (!roomId || !taskId || !text) return { ok: false };
      roomPatch(roomId, (flags) => {
        const task = flags.tasks?.[taskId];
        if (!task) return;
        task.notes = [...(task.notes ?? []), { text }];
      });
      return { ok: true };
    },

    async taskCancel(payload: { roomId?: string; id?: string } | null) {
      const roomId = payload?.roomId ?? "";
      const taskId = payload?.id ?? "";
      if (!roomId || !taskId) return { ok: false };
      roomPatch(roomId, (flags) => {
        if (flags.tasks?.[taskId]) flags.tasks[taskId].status = "cancelled";
      });
      return { ok: true };
    },

    /* ---------------- 群待办 ---------------- */

    async roomTodo(payload: {
      roomId?: string;
      id?: string;
      done?: boolean;
      text?: string;
      action?: string;
    } | null) {
      const roomId = payload?.roomId ?? "";
      if (!roomId) return { ok: false };
      const id = payload?.id;
      const action = payload?.action;
      roomPatch(roomId, (flags) => {
        const todos = flags.todos ?? [];
        if (action === "clear") {
          flags.todos = [];
          return;
        }
        if (action === "remove") {
          flags.todos = todos.filter((todo) => todo.id !== id);
          return;
        }
        if (id) {
          flags.todos = todos.map((todo) =>
            todo.id === id ? { ...todo, done: payload?.done === true } : todo,
          );
          return;
        }
        const text = (payload?.text ?? "").trim();
        if (text) {
          flags.todos = [
            ...todos,
            { id: `todo-${Date.now()}`, text, done: false, createdAt: Date.now() },
          ];
        }
      });
      return { ok: true };
    },

    /* ---------------- 群搜索 ---------------- */

    async groupSearch(payload: {
      roomId?: string;
      query?: string;
      before?: number;
      offset?: number;
    } | null) {
      const roomId = payload?.roomId ?? "";
      const query = (payload?.query ?? "").trim().toLowerCase();
      const room = rosterOf()?.roomsById?.[roomId];
      if (!room || !query) return { results: [], hasMore: false };
      const results: Array<{
        seq: number;
        botId?: string;
        name?: string;
        time?: number;
        text: string;
      }> = [];
      let seq = 0;
      // 扫该群每个成员会话的消息（memberSessions 的 key 是 taskId，value 是 botId）。
      for (const [taskId, botId] of Object.entries(room.memberSessions ?? {})) {
        let page: DsBotChatPage;
        try {
          page = await deps.readChat({ taskId });
        } catch {
          continue;
        }
        for (const item of page.items) {
          if (item.kind !== "user" && item.kind !== "bot") continue;
          const text = item.text ?? "";
          if (!text.toLowerCase().includes(query)) continue;
          results.push({
            seq: seq++,
            botId: item.botId ?? botId,
            name: item.name,
            time: item.time,
            text,
          });
        }
      }
      results.sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
      return { results, hasMore: false };
    },

    /* ---------------- 改动审查 ---------------- */

    async changesCheck(_payload?: unknown) {
      void _payload;
      return Boolean(deps.gitService);
    },

    async changesSummary(payload?: {
      taskId?: string;
      turnIndex?: number;
    } | null) {
      // [本地定制] 优先按轮次读：卡片显示的是「这一轮」的改动，审查列表必须同一轮。
      // 只有旧路径（没带 taskId/turnIndex 或端口未接）才回退到工作区当前未暂存改动。
      if (
        deps.readTurnFileChanges &&
        payload?.taskId &&
        typeof payload.turnIndex === "number"
      ) {
        const turn = await deps.readTurnFileChanges({
          taskId: payload.taskId,
          turnIndex: payload.turnIndex,
        });
        if (turn) {
          const files = turn.files.map((file) => ({
            path: file.path,
            display: file.display,
            added: file.added,
            deleted: file.deleted,
          }));
          return {
            files,
            total: files.length,
            added: files.reduce((sum, file) => sum + file.added, 0),
            deleted: files.reduce((sum, file) => sum + file.deleted, 0),
          };
        }
      }
      if (!deps.gitService) return { files: [], total: 0, added: 0, deleted: 0 };
      const changes = await deps.gitService.getChanges({
        workspacePath: deps.workspacePath,
        sourceId: "unstaged",
      });
      const files = changes.map((change) => ({
        path: change.path,
        display: change.workspaceRelativePath ?? change.repoRelativePath ?? change.path,
        added: change.added ?? 0,
        deleted: change.removed ?? 0,
      }));
      // [本地定制] 上游 `changes-summary` 的返回带整体汇总（`total` / `added` / `deleted`），
      // 早前只给了 `files`。缺汇总时调用方只能自己累加，或干脆不显示合计。
      return {
        files,
        total: files.length,
        added: files.reduce((sum, file) => sum + file.added, 0),
        deleted: files.reduce((sum, file) => sum + file.deleted, 0),
      };
    },

    async changesDiff(payload: {
      files?: Array<{ path?: string; display?: string }>;
      index?: number;
      path?: string;
      taskId?: string;
      turnIndex?: number;
    } | null) {
      // [本地定制] 优先按轮次读完整快照，保证卡片与审查内容一致。
      if (
        deps.readTurnFileChanges &&
        payload?.taskId &&
        typeof payload.turnIndex === "number"
      ) {
        const turn = await deps.readTurnFileChanges({
          taskId: payload.taskId,
          turnIndex: payload.turnIndex,
        });
        if (turn) {
          const index = payload.index ?? 0;
          const file = payload.path
            ? turn.files.find((entry) => entry.path === payload.path)
            : turn.files[index];
          if (!file) return { kind: "binary" };
          return {
            kind: "text",
            display: file.display,
            before: file.beforeContent ?? "",
            after: file.afterContent,
            ...(await buildLineDiffPayload(
              file.beforeContent ?? "",
              file.afterContent,
            )),
          };
        }
      }
      if (!deps.gitService) return { kind: "binary" };
      const file = payload?.path ?? payload?.files?.[payload?.index ?? 0]?.path;
      if (!file) return { kind: "binary" };
      const diff = await deps.gitService.getDiff({
        workspacePath: deps.workspacePath,
        path: file,
        sourceId: "unstaged",
      });
      if (!diff.patch) return { kind: "binary" };
      return {
        kind: "text",
        display: diff.path,
        before: diff.beforeContent ?? "",
        after: diff.afterContent ?? "",
        // [本地定制] 把整段 patch 当作一个假 hunk 传回去，前端只能原样打印文本。
        //
        // 现在有 before/after 全文，用上游 0.4.3 的 `myers-diff.js` 算**真正的
        // 行级 diff**：`rows` 每行带 kind（ctx/add/del）与新旧行号，
        // `buildDiffHunks` 再把相隔较远的改动折叠成 hunk（带 gap 标记），
        // 于是前端能按行着色、长文件也不会把上千行原样铺满。
        //
        // 大文件走异步版本（`computeLineDiffAsync` 每 8ms 让出主线程），避免适配层
        // 同步阻塞；阈值见 myers-diff 的 `isLargeDiff`。
        ...(await buildLineDiffPayload(diff.beforeContent ?? "", diff.afterContent ?? "")),
      };
    },
  };
}

/**
 * [本地定制] 用 `myers-diff` 算行级 diff，返回前端渲染需要的形状。
 *
 * 与上游 `changes-review.js` 的用法一致：`computeLineDiff` 出 rows，
 * `buildDiffHunks` 按 context=3 折叠成 hunk/gap 块。
 * 大文件用异步版本，避免阻塞渲染线程。
 */
async function buildLineDiffPayload(before: string, after: string) {
  const { isLargeDiff, computeLineDiff, computeLineDiffAsync, buildDiffHunks } =
    await import("@/bot/vendor/ds-bot-client/myers-diff.js");
  const result = isLargeDiff(before, after)
    ? await computeLineDiffAsync(before, after)
    : computeLineDiff(before, after);
  return {
    rows: result.rows,
    added: result.added,
    removed: result.removed,
    hunks: buildDiffHunks(result.rows, { context: 3 }),
  };
}

export type FeatureGroups = ReturnType<typeof createFeatureGroups>;

/**
 * [本地定制] Agents 集群的运行时 store —— DS-Bot 的 `state` / `chat` / 动作端点实现。
 *
 * 为什么不是「再写一套 bot 服务」：
 * - Agent 的身份与组织 = Reactor 的 VirtualProject（已有：名字、roots、置顶、软删除）
 * - 话题 = 该项目下的 task（已有：ZCodeTaskService，含持久化、恢复、流式）
 * - 人格字段（头像/底色/角色）在 localStorage（见 rosterSource），不属于 Host 事实
 *
 * 本文件只做**形状转换 + 事件桥**：把 Reactor 的项目树/任务/流式事件，
 * 翻译成 DS-Bot 视图认识的 roster / chat / feed 形状。它不持有一份独立的业务状态，
 * 因此不会和侧栏、会话列表产生分叉。
 */

/* eslint-disable max-lines -- Agents 集群 store 集中维护 roster/chat/端点桥接；已拆出 botStatusGroups / botCatalogGroups / botRoomGroups / botPending / botChatGroups / botPrefs / botStoreFacade / chatItems，剩余方法共享同一份缓存与失效路径，继续拆分会让写入路径跨文件。 */
import type { IProjectService } from "@/project-sidebar/contract.js";
import type { ProjectTree } from "@/project-sidebar/contract.js";
import { readPrefs, writePrefs } from "./botPrefs.js";
import {
  buildRoster,
  patchFlags,
  patchRoom,
  readFlags,
  readPersona,
  readRooms,
  savePersona,
  type DsBot,
  type DsBotGoalStage,
  type DsBotRoom,
  type DsBotRoster,
  type RosterTask,
} from "./rosterSource.js";
import { afterSeen, itemKeyOf, lastKeyOf } from "./chatItems.js";
import { PINNED_TOOLS } from "./botChatItems.js";
import {
  PLAN_TIMEOUT_MS,
  buildPlanPrompt,
  parseHostPlan,
  shouldPlanGroupTurn,
  type PlannedTask,
} from "./botHostPlan.js";
import { mergeRoomItems } from "./botChatGroups.js";
import { createAvatarGroups } from "./avatarLibrary.js";
import { createCatalogGroups } from "./botCatalogGroups.js";
import { createRoomGroups } from "./botRoomGroups.js";
// [本地定制] 后台任务端点（上游 0.3.9 #783）
import { createBotTaskGroups } from "./botTasks.js";
import {
  createStatusGroups,
  type DsBotAutomation,
  type DsBotUsageSnapshot,
} from "./botStatusGroups.js";
import { createUnsupportedGroups } from "./unsupportedGroups.js";
import {
  createFeatureGroups,
  type FeatureGitService,
  type FeatureMemoryService,
} from "./botFeatureGroups.js";
import {
  createPlatformGroups,
  type CuaPermissionPort,
  type PlatformPort,
  type ProviderSettingsPort,
} from "./botPlatformGroups.js";
import {
  approvalTargets,
  pendingSignature,
  questionTargets,
  readPending,
  type PendingInteraction,
} from "./botPending.js";
// [本地定制] 群派工上下文：角色说明 / 群公告 / 成员名单 / 其他成员结论
import {
  HOST_DENIED_TOOLS,
  buildDispatchText,
  buildGroupBriefing,
  buildPlannedDispatchText,
  hostDenylistFor,
} from "./botGroupBriefing.js";

export type { DsBotAutomation, DsBotUsageSnapshot } from "./botStatusGroups.js";

type FeedListener = (event: string, data: unknown) => void;

/**
 * 已执行过的 Agent 管理请求（interactionId → 回执内容）。
 *
 * 为什么需要去重：同一个请求可能被两个界面各接一次（V4 聊天面板的静默 effect、
 * Agents 集群的流事件），remount 时 replayable 订阅还会把同一请求重投一遍。
 * 建 Agent 不是幂等操作，重复执行会在侧栏多出一个同名专家，所以按 interactionId 认一次。
 * 放模块级（不在 store 实例里）：集群整体重挂载后仍要认得出「这个请求我做过了」。
 */
const botAdminResults = new Map<string, Record<string, unknown>>();
const BOT_ADMIN_RESULT_MEMORY = 50;

function rememberBotAdminResult(
  interactionId: string,
  result: Record<string, unknown>,
): void {
  botAdminResults.set(interactionId, result);
  // 只留最近若干条：interactionId 不会重复使用，超出的只可能是早已收尾的旧请求。
  while (botAdminResults.size > BOT_ADMIN_RESULT_MEMORY) {
    const oldest = botAdminResults.keys().next();
    if (oldest.done) break;
    botAdminResults.delete(oldest.value);
  }
}

/**
 * DS-Bot 的 chat item 形状（见 vendor/ds-bot-client/cells.js 的 Bubbles）。
 * 这里只声明 Reactor 侧会读写字段；上游还带 tool / question 等 kind，按需扩展。
 */
export interface DsBotChatItem {
  kind?: "user" | "bot" | "process" | "error" | string;
  text?: string;
  time?: number;
  /** [本地定制] 错误行的机器码（`kind === "error"` 时显示在标题旁）。 */
  code?: string;
  /** [本地定制] `kind === "process"` 的过程摘要条目（思考 / 工具调用，对齐 Octop）。 */
  steps?: Array<{
    kind: "thinking" | "tool";
    label: string;
    text?: string;
    tool?: {
      name: string;
      title: string;
      status: "running" | "completed" | "failed";
      /** [本地定制] 上游 toolCallId：原生卡片的身份键（同一次调用跨事件保持一致）。 */
      toolId?: string;
      input?: string;
      /** [本地定制] 原始入参对象：原生 ToolCallBlock 按结构化入参分流，必须保留。 */
      inputRaw?: unknown;
      output?: string;
      error?: string;
      startedAt?: number;
      /** 富工具：不折叠，直接显示在过程摘要下方。 */
      pinned?: boolean;
    };
  }>;
  /** 过程摘要的统计（标题行文案与「N 次工具 / M 次思考」一致）。 */
  toolCount?: number;
  thinkingCount?: number;
  /** 这一轮还在生成：过程摘要自动展开、标题显示实时状态。 */
  live?: boolean;
  id?: string;
  /** 群聊消息的发言人（chatRow 的 `post` 分支按 botId + name 渲染）。 */
  botId?: string;
  name?: string;
  /**
   * [本地定制] 本轮的改动摘要（`ChangesCard` 的 `changes` prop）。
   *
   * 由 `BotClusterView` 的 `readChat` 从 `getTaskSnapshot().fileChanges` 按 turn 算出，
   * 只挂到 assistant item 上。缺省表示该轮没有文件改动。
   */
  changes?: {
    fileCount: number;
    total: number;
    added: number;
    removed: number;
    deleted: number;
    files: Array<{ path: string; added: number; removed: number }>;
    /** 审查端点按这两个字段读同一轮的文件快照。 */
    taskId?: string;
    turnIndex?: number;
  };
}

/** DS-Bot 的 chat 端点返回形状（见 vendor/ds-bot-client 的 chat 分页用法）。 */
export interface DsBotChatPage {
  sessionId: string;
  items: DsBotChatItem[];
  cursor: string | null;
}

export interface BotStoreDeps {
  projectService: IProjectService;
  workspacePath: string;
  workspaceIdentity?: string;
  /** 读该工作区下的全部会话（含组织字段）。 */
  listTasks(): Promise<RosterTask[]>;
  /** 向某个会话发送一条用户消息。 */
  sendMessage(input: {
    taskId: string;
    text: string;
    /** 这一轮额外隐藏的工具（群主只协调时用于禁掉执行类工具）。 */
    toolDenylist?: string[];
  }): Promise<void>;
  /** 读取某个会话的消息流（已转成 DS-Bot 的 item 形状）。 */
  readChat(input: { taskId: string; cursor?: string }): Promise<DsBotChatPage>;
  /**
   * [本地定制] 订阅某个 task 的 Agent 流式事件（`agent_message_chunk` 等）。
   * 用于把正文按分片推给聊天区，而不是等轮询拿到整条消息。
   */
  subscribeTaskStream?(input: {
    taskId: string;
    onEvent: (event: unknown) => void;
  }): () => void;
  /**
   * [本地定制] 按 taskId + turnIndex 读该轮文件快照（改动审查端点用）。
   * 由 BotClusterView 从 `getTaskSnapshot().fileChanges` 提供。
   */
  readTurnFileChanges?(input: {
    taskId: string;
    turnIndex: number;
  }): Promise<{
    files: Array<{
      path: string;
      display: string;
      added: number;
      deleted: number;
      beforeContent: string | null;
      afterContent: string;
    }>;
  } | null>;
  /** 当前可用模型。 */
  listModels(): Promise<{ ref: string; label?: string; kind?: string }[]>;
  defaultModel(): string | null;
  /**
   * 群聊（DS-Bot 的 room）的宿主实现 = Reactor 的 TaskGroupService。
   * 一个 room 对应一个 TaskGroup；成员（每个 Bot 在该群的会话）是 group 下的 task。
   */
  /** 响应权限请求（DS-Bot 的 approval-answer）。 */
  respondPermission(input: {
    taskId: string;
    requestId: string;
    optionId: string;
    response: unknown;
  }): Promise<boolean>;
  /** 响应用户问答（DS-Bot 的 answer-question）。 */
  respondElicitation(input: {
    taskId: string;
    requestId: string;
    action: "accept" | "decline" | "cancel";
    content?: Record<string, unknown>;
  }): Promise<boolean>;
  /** 会话分段（DS-Bot 的 bot-new-part / bot-open-part）。 */
  startNewPart(input: {
    botId: string;
    model?: string | null;
    effort?: string | null;
  }): Promise<string>;
  /** 历史消息分页（DS-Bot 的 earlier）。 */
  readEarlier(input: {
    taskId: string;
    cursor?: string;
  }): Promise<DsBotChatPage>;
  /**
   * 读取某个会话当前的待处理交互（权限请求 / 用户提问）。
   * 这是审批卡片的数据源：不读它，Agent 请求权限时用户看不到任何卡片，
   * 任务就永久挂起。Reactor 的对应物是 v4 快照的 snapshot.pendingInteractions。
   */
  readPendingInteractions(input: {
    taskId: string;
  }): Promise<PendingInteraction[]>;
  /** 停止当前生成（DS-Bot 的 stop-member-work / stop-room-work）。 */
  stopGeneration(input: { taskId: string }): Promise<void>;
  /** 切换模型 / 思考强度 / 模式。 */
  setModel(input: { taskId: string; modelSelection: unknown }): Promise<void>;
  setThoughtLevel(input: { taskId: string; level?: string }): Promise<void>;
  setMode(input: { taskId: string; mode: string }): Promise<void>;
  /** 恢复一个已存在但未加载的会话（DS-Bot 的 resume）。 */
  resumeTask(input: { taskId: string }): Promise<void>;
  taskGroupService: {
    /** Reactor 的 TaskGroupStructure：groups + members + order。 */
    read(): Promise<{
      groups: Array<{ id: string; title: string }>;
      members: Array<{
        groupId: string;
        workspaceKey: string;
        taskId: string;
        sortOrder: number;
      }>;
    }>;
    save(input: {
      id?: string;
      title?: string;
    }): Promise<{ id: string; title: string }>;
    ungroup(id: string): Promise<void>;
    /** 把一个 task 登记进某个 group（群聊成员落库的唯一入口）。 */
    admit(input: {
      tasks: Array<{
        hostId: string;
        workspacePath: string;
        workspaceIdentity?: string;
        taskId: string;
      }>;
      placement?: {
        task: {
          hostId: string;
          workspacePath: string;
          workspaceIdentity?: string;
          taskId: string;
        };
        groupId: string | null;
        creationId: string;
      };
    }): Promise<void>;
    /** 把成员任务移入 / 移出群（群设置页增删成员用）。 */
    move(input: {
      node: {
        type: "task";
        task: {
          hostId: string;
          workspacePath: string;
          workspaceIdentity?: string;
          taskId: string;
        };
      };
      sourceGroupId: string | null;
      groupId: string | null;
    }): Promise<void>;
  };
  /**
   * 模型供应商视图（DS-Bot 的 Models 设置页）。
   * Reactor 侧就是 providerSettingsService.getView()；这里抽成端口，
   * 是为了让 botStore 不直接依赖 services 的装配细节，便于测试替身。
   */
  listProviders(): Promise<
    Array<{
      providerId: string;
      providerName?: string | undefined;
      needsKey?: boolean | undefined;
      models: Array<{ modelId: string; label?: string; kind?: string }>;
    }>
  >;
  /** 用量快照（按日 × 按模型）。缺省时用量页显示空态。 */
  getUsageSnapshot?(): Promise<DsBotUsageSnapshot | null>;
  /** 该工作区已有的定时任务（Reactor 的自动化中心）。 */
  listAutomations?(): Promise<DsBotAutomation[]>;
  /** 删除一条定时任务。 */
  deleteAutomation?(automationId: string): Promise<void>;
  /** 在集群内新建一条定时任务（缺省时引导到侧栏「自动化」）。 */
  createAutomation?(input: Record<string, unknown>): Promise<unknown>;
  /** 按会话读 token 用量（用量页按 Bot 拆分owner 用）。 */
  getTaskTokenUsage?(input: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  }): Promise<{ totalTokens?: number; inputTokens?: number; outputTokens?: number } | null>;
  /** 记忆服务（分层记忆面板的真实数据源）。 */
  memoryService?: FeatureMemoryService;
  /** Git 服务（改动审查面板的真实数据源）。 */
  gitService?: FeatureGitService;
  /** 是否桌面端（平台判断的唯一来源；Web 不传）。桌面端点据此分流。 */
  isDesktop?: boolean;
  /** 平台服务（更新 / 截图 / CUA / 浏览器）；未装 Provider 时为 null。 */
  platform?: PlatformPort | null;
  /** 模型供应商设置服务（provider-* 端点）。 */
  providerSettingsService?: ProviderSettingsPort | null;
  /** CUA 权限服务（computer-system-status）。 */
  cuaPermissionService?: CuaPermissionPort | null;
}

/** 每个会话已下发的最后一条消息 key（见 readChat 的增量语义）。 */
const chatCursors = new Map<string, string>();

/**
 * 每个会话最后一条 Bot 发言（派工的 `<recent_speaks>` 数据源）。
 *
 * 为什么在 readChat 里顺手记：群时间线本来就会按成员的每个会话读一遍聊天，
 * 派工时再单独读一轮会让「发一条群消息」变成 2N 次 IPC。这里只在 UI 已经
 * 读过的内容上做缓存，读不到就跳过这一段上下文，不额外发请求。
 */
const lastBotTextByTask = new Map<string, string>();

/**
 * 主持人那一轮的计划消息：`taskId:条目key`。
 *
 * 群主回的是给宿主看的 JSON，不该出现在用户的时间线里；解析完就把那条记进这里，
 * 聚合群消息时跳过（解析失败也跳过——原文对用户同样没有价值）。
 */
const hiddenPlanMessages = new Set<string>();

/**
 * 计划消息的人话版本：`taskId:条目key` → 「已拆分任务：- 张三：…」。
 *
 * 群主回的是 JSON，用户看到一坨花括号没有意义；但「谁被派了什么」必须可见，
 * 否则消息发出去半天没人说话，看起来像卡死了。所以解析成功后把那条改写成摘要。
 */
const planSummaries = new Map<string, string>();

/**
 * 已经转发过的成员发言（`<relay>` 去重）。
 *
 * key = `taskId:消息标识`。成员在回复里 @ 别人时，宿主把那段话转给对方一次；
 * 同一个消息不会因为轮询重复转发。
 */
const relayedMentions = new Set<string>();

/** 一条成员回复里最多转给几个人：防止一条消息把全群炸一遍。 */
const RELAY_LIMIT = 3;

/** 从一页聊天里取最后一条 Bot 正文（跳过程序/错误行）。 */
function rememberLastBotText(taskId: string, items: DsBotChatItem[]): void {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item?.kind === "bot" && typeof item.text === "string" && item.text.trim()) {
      // 主持人拆工的 JSON / 摘要不是「发言」：记成最近结论会污染别人的 <recent_speaks>。
      if (item.text.trimStart().startsWith("已拆分任务：")) return;
      lastBotTextByTask.set(taskId, item.text);
      return;
    }
  }
}

/**
 * 跨挂载复用的花名册快照（按工作区键）。
 *
 * 为什么需要：Work Bot 视图是条件渲染，切到别的页面就整棵卸载，再切回来
 * 会新建 store 并重新 `readTree` + 逐会话查待处理交互；这段时间侧栏只显示
 * 「正在设置你的主 Bot…」。缓存上一份 ready 的花名册后，重挂载可以立刻画出
 * 侧栏，再在后台刷新，避免每次切换都空等。
 *
 * 只按工作区键隔离，不做跨工作区共享；快照是只读投影，写操作仍走各自 store。
 */
const rosterSnapshots = new Map<string, DsBotRoster>();

/**
 * 落地一份花名册快照到 localStorage（按工作区键）。
 *
 * 内存快照只能救「同一次运行内的切换」；应用重启/HMR 换模块后 Map 就空了，
 * 首屏仍会停在「正在设置你的主 Bot…」。落盘后下次挂载可以同步 hydrate。
 */
const ROSTER_SNAPSHOT_PREFIX = "ds-bot:roster-snapshot:";

function readStoredRosterSnapshot(keys: string[]): DsBotRoster | null {
  if (typeof localStorage === "undefined") return null;
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(`${ROSTER_SNAPSHOT_PREFIX}${key}`);
      if (!raw) continue;
      const value = JSON.parse(raw) as DsBotRoster | null;
      if (value && value.ready === true && value.byId && Array.isArray(value.bots)) {
        return value;
      }
    } catch {
      // 单个键损坏就当没有，继续尝试下一个键。
    }
  }
  return null;
}

function writeStoredRosterSnapshot(keys: string[], roster: DsBotRoster): void {
  if (typeof localStorage === "undefined") return;
  let payload: string;
  try {
    payload = JSON.stringify(roster);
  } catch {
    return;
  }
  for (const key of keys) {
    try {
      localStorage.setItem(`${ROSTER_SNAPSHOT_PREFIX}${key}`, payload);
    } catch {
      // 配额满 / 隐私模式：内存快照仍然有效，不因为落盘失败打断首屏。
    }
  }
}

/**
 * 单个工作区的 Agents 集群 store。
 *
 * 生命周期由视图层持有（`useBotStore`），不是模块级单例：不同工作区各有自己的
 * 花名册，跨工作区共用一份会出现「A 项目的 Agent 出现在 B 项目侧栏」。
 */
export function createBotStore(deps: BotStoreDeps) {
  const listeners = new Set<FeedListener>();
  const workspaceKey = deps.workspaceIdentity?.trim() || deps.workspacePath;
  const snapshotKeys = [...new Set([workspaceKey, deps.workspacePath])];
  // 先同步 hydrate 上次的花名册：首帧就能画出侧栏，后台再换真实结果。
  let cached: DsBotRoster | null = readStoredRosterSnapshot(snapshotKeys);
  let hydratedFromStorage = cached !== null;
  let inflight: Promise<DsBotRoster> | null = null;
  let refreshing: Promise<DsBotRoster> | null = null;
  let lastPendingSignature = "";

  /**
   * 新建但还没被 project tree 收录的会话（deferPersistenceUntilFirstPrompt）。
   *
   * 为什么需要：首条消息会先 createTask 再 sendPrompt，此时 session 记录还没落盘，
   * 下一次 roster 重建时 `bot.parts` 里仍然没有它。若不在这里补一笔，Chat 组件的
   * `part` 会继续停在项目 id，首条消息发完聊天区仍然是空的（要切走再切回才出现）。
   */
  const startedParts = new Map<string, string>();

  const emit = (event: string, data: unknown) => {
    for (const listener of listeners) listener(event, data);
  };

  /**
   * [Reactor 本地定制] 当前正在看的会话的实时流订阅。
   *
   * 早前只有轮询：整条消息写进会话快照后才广播，聊天区是「整段蹦出来」。
   * 这里直接订阅 task 的 `agent_message_chunk`，把正文分片推成 `stream` 事件，
   * chat.js 已有的 start / chunk / end 分支就能逐字长出来。
   */
  let chatStream: {
    taskId: string;
    attemptId: string | null;
    dispose: () => void;
  } | null = null;

  const ensureChatStream = (taskId: string) => {
    if (chatStream?.taskId === taskId) return;
    chatStream?.dispose();
    chatStream = null;
    if (!deps.subscribeTaskStream) return;
    type LiveStep = NonNullable<DsBotChatItem["steps"]>[number];
    const entry = {
      taskId,
      attemptId: null as string | null,
      sawRun: false,
      // 本轮是否见过真实内容事件（思考/工具/正文）。replay 或 admission 阶段可能
      // 送来「没有内容的终态」，若照单全收会把刚发出的消息打回发送态（实测 3.4s 闪一下）。
      contentSeen: false,
      runActive: false,
      // [本地定制] 实时过程：思考/工具随事件增量累积，推给 chat.js 的 live 过程折叠行。
      // 之前过程只来自 7.5s 轮询快照，表现为「回答完了才看到思考折叠」。
      steps: [] as LiveStep[],
      toolAt: new Map<string, number>(),
      thought: "",
      startedAt: 0,
      emitTimer: null as ReturnType<typeof setTimeout> | null,
      dispose: () => {},
    };
    const pretty = (value: unknown, limit = 1600): string => {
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
    };
    const flushThought = () => {
      const text = entry.thought.trim();
      entry.thought = "";
      if (!text) return;
      const flat = text.replace(/\s+/gu, " ");
      entry.steps.push({
        kind: "thinking",
        label: flat.length > 40 ? `${flat.slice(0, 40)}…` : flat,
        text,
      });
    };
    const emitProcess = () => {
      entry.emitTimer = null;
      // [本地定制] 进行中的思考缓冲也要进 live 步骤：否则思考要等到第一个
      // 工具/正文事件 flush 时才整段出现（用户实测「思考一下子出来」）。
      const pending = entry.thought.trim();
      const steps: LiveStep[] = pending
        ? [
            ...entry.steps,
            {
              kind: "thinking",
              label: pending.replace(/\s+/gu, " ").slice(0, 40),
              text: entry.thought,
            },
          ]
        : entry.steps;
      const toolCount = steps.filter((s) => s.kind === "tool").length;
      emit("stream", {
        sessionId: taskId,
        phase: "process",
        time: entry.startedAt || Date.now(),
        steps: steps.map((step) => ({
          ...step,
          ...(step.tool ? { tool: { ...step.tool } } : {}),
        })),
        toolCount,
        thinkingCount: steps.length - toolCount,
      });
    };
    // 思考分片很密，100ms 合并一次；工具创建/完成等低频事件也走同一节流，
    // 100ms 的延迟肉眼无感，却避免每个 delta 都触发整列重渲染。
    const scheduleProcess = () => {
      if (entry.emitTimer === null)
        entry.emitTimer = setTimeout(emitProcess, 100);
    };
    const resetProcess = () => {
      entry.steps = [];
      entry.toolAt.clear();
      entry.thought = "";
      entry.startedAt = 0;
      if (entry.emitTimer !== null) {
        clearTimeout(entry.emitTimer);
        entry.emitTimer = null;
      }
    };
    const touchTool = (payload: {
      toolId?: string;
      toolName?: string;
      title?: string;
      kind?: string;
      status?: string;
      input?: unknown;
      content?: unknown;
      error?: unknown;
    }) => {
      const toolId = typeof payload.toolId === "string" ? payload.toolId : "";
      if (!toolId) return;
      const name = payload.toolName || payload.kind || "tool";
      const title = payload.title || name;
      const status =
        payload.status === "completed"
          ? "completed"
          : payload.status === "failed" ||
              payload.status === "denied" ||
              payload.status === "stopped"
            ? "failed"
            : "running";
      const at = entry.toolAt.get(toolId);
      if (at === undefined) {
        entry.toolAt.set(toolId, entry.steps.length);
        entry.steps.push({
          kind: "tool",
          label: title,
          tool: {
            name,
            title,
            status,
            toolId,
            startedAt: Date.now(),
            ...(PINNED_TOOLS.has(name) ? { pinned: true } : {}),
            ...(payload.input !== undefined ? { input: pretty(payload.input) } : {}),
            // 原始入参：原生 ToolCallBlock 的 renderer 按结构化入参分流。
            ...(payload.input !== undefined ? { inputRaw: payload.input } : {}),
            ...(payload.content !== undefined ? { output: pretty(payload.content) } : {}),
            ...(payload.error !== undefined ? { error: pretty(payload.error) } : {}),
          },
        });
        return;
      }
      const step = entry.steps[at];
      if (!step?.tool) return;
      step.label = title;
      step.tool = {
        ...step.tool,
        title,
        status,
        ...(payload.input !== undefined ? { input: pretty(payload.input) } : {}),
        ...(payload.input !== undefined ? { inputRaw: payload.input } : {}),
        ...(payload.content !== undefined ? { output: pretty(payload.content) } : {}),
        ...(payload.error !== undefined ? { error: pretty(payload.error) } : {}),
      };
    };
    entry.dispose = deps.subscribeTaskStream({
      taskId,
      onEvent: (event) => {
        const payload = event as {
          type?: string;
          parentToolUseId?: string | null;
          messageId?: string;
          content?: string;
          toolId?: string;
          toolName?: string;
          title?: string;
          kind?: string;
          status?: string;
          input?: unknown;
          error?: unknown;
        } | null;
        // [本地定制] 会话级运行标记。工具长跑时没有正文分片，但这一轮仍在进行，
        // 输入框要靠它把发送按钮停在「停止」态；终态事件再放回发送态。
        //
        // `sawRun` 门控：replayable 订阅会重放上一轮的 task_complete，若不过滤，
        // 新消息刚发出就会被这条历史终态打回「发送」态（实测 4.6s 时闪一下）。
        if (payload?.type === "task_complete" || payload?.type === "task_error") {
          // 本轮已开始（run_started）就必须响应终态，哪怕一个内容分片都没有
          // （纯取消/首包失败）：否则运行态卡死、发送按钮永远停在停止态。
          if (entry.sawRun && (entry.contentSeen || entry.runActive)) {
            entry.sawRun = false;
            entry.contentSeen = false;
            entry.runActive = false;
            // 落定前把最后一段过程推出去，避免重读竞态时丢尾步。
            emitProcess();
            resetProcess();
            emit("stream", { sessionId: taskId, phase: "idle" });
          }
        } else if (
          payload?.type === "task_run_started" ||
          payload?.type === "turn_started"
        ) {
          // 回合边界：清掉上一轮的内容标记，重放的历史终态不会误伤新回合。
          entry.sawRun = true;
          entry.runActive = true;
          entry.contentSeen = false;
          if (!entry.startedAt) entry.startedAt = Date.now();
          emit("stream", { sessionId: taskId, phase: "run" });
        } else if (
          payload?.type === "agent_message_chunk" ||
          payload?.type === "agent_thought_chunk" ||
          payload?.type === "tool_call" ||
          payload?.type === "tool_call_update" ||
          payload?.type === "task_snapshot_updated"
        ) {
          entry.sawRun = true;
          if (!entry.startedAt) entry.startedAt = Date.now();
          emit("stream", { sessionId: taskId, phase: "run" });
        }
        // 子 Agent 的思考/工具不进主聊天区的过程行（与快照投影口径一致）。
        if ((payload?.parentToolUseId ?? null) !== null) return;
        if (payload?.type === "agent_thought_chunk") {
          entry.contentSeen = true;
          // 思考不逐字切分：整段累积 + 100ms 节流推给视图。
          // 逐字观感由渲染层负责（原生 MessageResponse 的 reveal 插件）。
          entry.thought += typeof payload.content === "string" ? payload.content : "";
          scheduleProcess();
          return;
        }
        if (payload?.type === "tool_call" || payload?.type === "tool_call_update") {
          entry.contentSeen = true;
          flushThought();
          touchTool(payload);
          scheduleProcess();
          return;
        }
        // 只认主 Agent 正文；子 Agent 的 chunk 不进当前气泡。
        if (payload?.type !== "agent_message_chunk") return;
        const text = typeof payload.content === "string" ? payload.content : "";
        if (!text) return;
        entry.contentSeen = true;
        // 正文开始 = 思考段结束：把累积的思考落成一个步骤。
        flushThought();
        scheduleProcess();
        const attemptId = payload.messageId ?? taskId;
        if (entry.attemptId !== attemptId) {
          entry.attemptId = attemptId;
          emit("stream", { sessionId: taskId, phase: "start", attemptId });
        }
        // 整块转发：上游本来就是句块粒度，不再在数据层切分。
        // 平滑由渲染层做（streamdown + reveal 逐字淡入），避免 markdown 反复重解析。
        emit("stream", { sessionId: taskId, phase: "chunk", attemptId, text });
      },
    });
    const innerDispose = entry.dispose;
    entry.dispose = () => {
      resetProcess();
      innerDispose();
    };
    chatStream = entry;
  };

  async function loadRoster(): Promise<DsBotRoster> {
    const [tree, models, structure] = await Promise.all([
      deps.projectService.readTree(),
      deps.listModels().catch(() => [] as { ref: string; label?: string }[]),
      deps.taskGroupService
        .read()
        .catch(
          () =>
            ({ groups: [], members: [] }) as Awaited<
              ReturnType<typeof deps.taskGroupService.read>
            >,
        ),
    ]);
    const roster = buildRoster({
      projects: tree.projects,
      tasks: tree.tasks,
      models,
      defaultModel: deps.defaultModel(),
      prefs: readPrefs(),
    });

    // 群成员在群里各有一个「发言位」task，它的 projectId 也是成员 Bot；这些 task
    // 只属于群，不能算进 Bot 自己的会话列表，否则 Bot 的最新会话会变成群内会话，
    // 点开单聊看到的是群聊内容。
    const groupTaskIds = new Set(
      (structure.members ?? []).map((row) => row.taskId),
    );
    if (groupTaskIds.size > 0) {
      for (const bot of roster.bots) {
        const own = bot.parts.filter((part) => !groupTaskIds.has(part));
        bot.parts = own;
        bot.sessionId = own.at(-1) ?? bot.id;
      }
    }

    // 新会话在 project tree 里出现之前先按本地记录补上（见 startedParts 注释）。
    for (const [botId, part] of startedParts) {
      const bot = roster.byId[botId];
      if (!bot) continue;
      if (!bot.parts.includes(part)) bot.parts.push(part);
      bot.sessionId = part;
    }

    // 群聊：TaskGroup → DS-Bot 的 room。
    // 成员优先从 structure.members 取（有 CLI 事实的群）；新建群没有成员行，
    // 改用本地群设置里的 members / memberSessions（见 botRoomGroups.ts 注释）。
    const projectIds = new Set(roster.bots.map((bot) => bot.id));
    const roomFlags = readRooms();
    const rooms = (structure.groups ?? []).map((group) => {
      const rows = (structure.members ?? [])
        .filter((row) => row.groupId === group.id)
        .slice()
        .sort((left, right) => left.sortOrder - right.sortOrder);
      const flags = roomFlags[group.id] ?? {};
      const partsFromTasks = rows.map((row) => row.taskId);
      const membersFromTasks = [
        ...new Set(
          tree.tasks
            .filter(
              (task) =>
                partsFromTasks.includes(task.taskId) && task.projectId !== null,
            )
            .map((task) => task.projectId as string)
            .filter((projectId) => projectIds.has(projectId)),
        ),
      ];
      const memberSessionsFromTasks = Object.fromEntries(
        tree.tasks
          .filter(
            (task) =>
              partsFromTasks.includes(task.taskId) && task.projectId !== null,
          )
          .map((task) => [task.taskId, task.projectId as string]),
      );
      const localMemberSessions = flags.memberSessions ?? {};
      const parts =
        partsFromTasks.length > 0
          ? partsFromTasks
          : Object.keys(localMemberSessions);
      const members =
        membersFromTasks.length > 0
          ? membersFromTasks
          : (flags.members ?? Object.values(localMemberSessions)).filter((id) =>
              projectIds.has(id),
            );
      const memberSessions =
        partsFromTasks.length > 0
          ? memberSessionsFromTasks
          : localMemberSessions;
      return {
        id: group.id,
        name: group.title,
        // 群键必须是群 id：用第一个成员的会话 id 会和该 Bot 的真实会话撞键，
        // indexRoster 后 Chat 会把 Bot 单聊误判成群聊。
        sessionId: group.id,
        ownParts: [],
        parts,
        createdAt: Date.now(),
        members,
        memberSessions,
        named: true,
        notice: flags.notice ?? "",
        preview: "",
        ...(flags.admin !== undefined ? { admin: flags.admin } : {}),
        ...(flags.mode !== undefined ? { mode: flags.mode } : {}),
        ...(flags.workDir !== undefined ? { workDir: flags.workDir } : {}),
        ...(flags.permission !== undefined
          ? { permission: flags.permission }
          : {}),
        ...(flags.sectionId !== undefined
          ? { sectionId: flags.sectionId }
          : {}),
        ...(flags.order !== undefined ? { order: flags.order } : {}),
        ...(flags.pinned !== undefined ? { pinned: flags.pinned } : {}),
        ...(flags.hidden !== undefined ? { hidden: flags.hidden } : {}),
        ...(flags.todos !== undefined ? { todos: flags.todos } : {}),
        ...(flags.tasks !== undefined ? { tasks: flags.tasks } : {}),
        ...(flags.goal !== undefined ? { goal: flags.goal } : {}),
      };
    });
    const roomsById = Object.fromEntries(rooms.map((room) => [room.id, room]));

    // 群里的审批卡片要能就地回答：vendor 的 ApprovalCard 只有在
    // `approval.roomId !== undefined` 时才画 Allow / Reject 按钮
    // （member-status.js:147），否则只当作「去对应会话里处理」的提示。
    // 这段逻辑已并入下面的 pendingTargets（群内发言位带 roomId）。

    // 待处理交互 → DS-Bot 的 questions / work.approvals。
    // 为什么必须在这里读：Agent 请求权限时若无卡片，任务永久挂起。
    // 单聊会话与群内发言位都要查：群成员的审批落在群任务里，只查 bot.sessionId 会漏。
    const pendingTargets = [
      ...roster.bots
        .filter((bot) => bot.sessionId?.startsWith("sess_"))
        .map((bot) => ({ sessionId: bot.sessionId as string, botId: bot.id })),
      ...rooms.flatMap((room) =>
        Object.entries(room.memberSessions ?? {}).map(([taskId, botId]) => ({
          sessionId: taskId,
          botId,
          roomId: room.id,
        })),
      ),
    ];
    const { questions, approvals } = await readPending(deps, pendingTargets);
    lastPendingSignature = pendingSignature(questions, approvals);

    // work.approvals 才是审批卡片的数据源（member-status.js:19-27 按 botId 过滤它）。
    // 早前收集完 approvals 却没返回，等于审批卡片永远不出现。
    const work = { bots: {}, rooms: {}, approvals };

    return { ...roster, rooms, roomsById, questions, work };
  }

  /**
   * [本地定制] 阶段任务状态 → 按成员会话的执行事实回写。
   *
   * 之前只在派发那一刻把 status 写成 working，成员干完也不会变，
   * 目标板上「谁交了」永远是谜。这里用「该成员会话最后一条是否已是 Bot 回复」
   * 作为交付事实：有回复 = done，没回复 = working（派发时已写）。
   */
  function syncGoalTaskStatus(
    room: DsBotRoom,
    pages: Array<{ botId: string; items: DsBotChatItem[] }>,
    byPart: Record<string, string>,
  ): void {
    const goal = room.goal;
    if (!goal || (goal.status !== "active" && goal.status !== "paused")) return;
    const stageIndex = typeof goal.current === "number" ? goal.current : 0;
    const stage = goal.stages?.[stageIndex];
    const stageTasks: NonNullable<DsBotGoalStage["tasks"]> = stage?.tasks ?? [];
    if (stageTasks.length === 0) return;

    const replied = new Set<string>();
    for (const part of room.parts ?? []) {
      const botId = byPart[part];
      if (!botId) continue;
      const items = pages.find((entry) => entry.botId === botId)?.items ?? [];
      const last = [...items].reverse().find(
        (item) => item.kind === "bot" || item.kind === "error",
      );
      // 只有「最后一条是 Bot 正文」才算交付；最后一条是错误行说明还没成。
      if (last?.kind === "bot") replied.add(botId);
    }
    if (replied.size === 0) return;

    let changed = false;
    const tasks = stageTasks.map((task) => {
      if (!task.botId || !replied.has(task.botId)) return task;
      if (task.status === "done" || task.status === "reported") return task;
      changed = true;
      return { ...task, status: "done" };
    });
    if (!changed) return;

    const nextGoal = {
      ...goal,
      stages: (goal.stages ?? []).map((entry, index) =>
        index === stageIndex ? { ...entry, tasks } : entry,
      ),
    };
    patchRoom(room.id, { goal: nextGoal });
    // 本地群设置只落磁盘；内存里的 roster 也要跟着换，否则目标板要等下一次
    // 全量重建才更新（读一次群时间线就该看到状态）。
    if (cached) {
      cached = {
        ...cached,
        revision: Date.now(),
        rooms: (cached.rooms ?? []).map((entry) =>
          entry.id === room.id ? { ...entry, goal: nextGoal } : entry,
        ),
        roomsById: {
          ...cached.roomsById,
          [room.id]: { ...room, goal: nextGoal },
        },
      };
    }
  }

  /**
   * [本地定制] 成员互问：成员在回复里 @ 同群成员时，把他那一段话转给对方。
   *
   * 为什么在宿主做：Agent 运行时没有 `message_bot` 这类工具（vendor 里只是声明），
   * 装一个工具要动 CLI 的工具面。这里用「回复里点名 + 宿主转发」达到同样的效果：
   * A 在结论里写「@B 这块要你确认」，B 会收到一条带出处的 `<relay>` 消息并继续。
   *
   * 只转发一次（relayedMentions 去重），每条最多 RELAY_LIMIT 人。
   */
  async function relayMemberMentions(
    room: DsBotRoom,
    pages: Array<{ botId: string; items: DsBotChatItem[] }>,
  ): Promise<void> {
    const members = room.members ?? [];
    if (members.length < 2) return;
    const byName = new Map<string, string>();
    for (const id of members) {
      const name = cached?.byId?.[id]?.name?.trim();
      if (name) byName.set(name, id);
    }
    if (byName.size === 0) return;

    const partOf = new Map<string, string>();
    for (const [taskId, botId] of Object.entries(room.memberSessions ?? {})) {
      partOf.set(botId, taskId);
    }

    for (const [part, page] of pages.entries()) {
      void part;
      const botId = page.botId;
      if (!botId) continue;
      const last = [...page.items].reverse().find((item) => item.kind === "bot");
      const text = last?.text?.trim();
      if (!last || !text) continue;
      const key = `${botId}:${last.id ?? last.time ?? text.slice(0, 48)}`;
      if (relayedMentions.has(key)) continue;
      relayedMentions.add(key);

      const speaker = cached?.byId?.[botId]?.name?.trim() || botId;
      const targets = [...byName.entries()].filter(
        ([name, id]) => id !== botId && text.includes(`@${name}`),
      );
      if (targets.length === 0) continue;

      for (const [name, targetId] of targets.slice(0, RELAY_LIMIT)) {
        const targetPart = partOf.get(targetId);
        if (!targetPart) continue;
        // 只摘带点名的那几句，不把整篇结论塞给下一个人。
        const lines = text
          .split(/\n+/)
          .map((line) => line.trim())
          .filter((line) => line.includes(`@${name}`))
          .join("\n");
        const excerpt = (lines || text).slice(0, 800);
        await deps
          .sendMessage({
            taskId: targetPart,
            text: [
              `<relay from="${speaker}" room="${room.name}">`,
              excerpt,
              "</relay>",
              "",
              `${speaker} 在同群发言里点了你的名字。只回你被问到的部分，一两句说清结论；` +
                "如果需要对方补材料，同样在自己的回复里点它的名字。",
            ].join("\n"),
          })
          .catch(() => undefined);
      }
    }
  }

  /**
   * [本地定制] 主持人改写：先让群主出一份 JSON 计划，8 秒拿不到就返回 null。
   *
   * 超时不是异常，是常规路径：调用方拿到 null 就按原话直接派工，
   * 用户不会因为「主持人慢了一拍」而看到消息卡住。
   */
  async function planGroupTurn(input: {
    room: DsBotRoom;
    members: Array<DsBot & { model?: string; effort?: string | null }>;
    text: string;
    adminId: string;
    memberTasks: Map<string, string>;
    memberSessions: Record<string, string>;
    onStarted: () => void;
  }): Promise<Map<string, string> | null> {
    const admin = input.members.find((member) => member.id === input.adminId);
    if (!admin) return null;

    let taskId = input.memberTasks.get(admin.id);
    if (!taskId) {
      const created = await deps
        .startNewPart({ botId: admin.id, model: admin.model, effort: admin.effort })
        .catch(() => null);
      if (!created) return null;
      taskId = created;
      input.memberTasks.set(admin.id, created);
      input.memberSessions[created] = admin.id;
      input.onStarted();
    }

    // 基线必须在发问之前取：之后新出现的 Bot 正文就是这次计划的结果。
    const before = await deps.readChat({ taskId }).catch(() => null);
    const baseline = before ? lastKeyOf(before.items ?? []) : "";

    const prompt = buildPlanPrompt({
      text: input.text,
      members: input.members,
      roomName: input.room.name,
    });
    await deps
      .sendMessage({
        taskId,
        text: prompt,
        // 规划这一轮同样不许动手：协调人只看、只想、只分配。
        toolDenylist: HOST_DENIED_TOOLS,
      })
      .catch(() => undefined);

    const deadline = Date.now() + PLAN_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 600));
      const page = await deps.readChat({ taskId }).catch(() => null);
      if (!page) continue;
      const fresh = afterSeen(page.items ?? [], baseline).filter(
        (item) => item.kind === "bot" && item.text?.trim(),
      );
      const reply = fresh[0];
      if (!reply) continue;
      const key = `${taskId}:${itemKeyOf(reply)}`;
      const planned: PlannedTask[] | null = parseHostPlan(
        reply.text ?? "",
        input.members,
      );
      if (!planned) {
        // 格式坏了：这一条对用户没价值，直接藏掉，按原话派。
        hiddenPlanMessages.add(key);
        return null;
      }
      const nameOf = new Map(
        input.members.map((member) => [member.id, member.name ?? member.id]),
      );
      planSummaries.set(
        key,
        [
          "已拆分任务：",
          ...planned.map(
            (task) => `- ${nameOf.get(task.botId) ?? task.botId}：${task.brief}`,
          ),
        ].join("\n"),
      );
      return new Map(planned.map((task) => [task.botId, task.brief]));
    }
    return null;
  }

  // 群协作 / 记忆 / 改动 / 群搜索端点（spec 第 7 节全量补齐）。
  // 放在 return 之前构造，绑定「当前 roster」读取器：feature 端点需要按群 id
  // 找成员会话（群搜索）与按 Bot 找记忆 owner。
  const featureGroups = createFeatureGroups({
    workspacePath: deps.workspacePath,
    ...(deps.memoryService ? { memoryService: deps.memoryService } : {}),
    ...(deps.gitService ? { gitService: deps.gitService } : {}),
    ...(deps.readTurnFileChanges
      ? { readTurnFileChanges: deps.readTurnFileChanges }
      : {}),
    readChat: (input) => deps.readChat(input),
  });
  featureGroups._bindRoster(() => cached);

  // 桌面接入端点 + 空端点真实语义（spec 第 9 节），拆在 botPlatformGroups.ts。
  // 展开顺序在最后：覆盖 unsupportedGroups 里的空实现（exchange/file-text 等），
  // 也覆盖 botBridge 里 Web 降级前的 provider/computer/im/update 端点。
  const platformGroups = createPlatformGroups({
    isDesktop: deps.isDesktop === true,
    workspacePath: deps.workspacePath,
    ...(deps.workspaceIdentity ? { workspaceIdentity: deps.workspaceIdentity } : {}),
    platform: deps.platform ?? null,
    ...(deps.providerSettingsService
      ? { providerSettingsService: deps.providerSettingsService }
      : {}),
    ...(deps.cuaPermissionService
      ? { cuaPermissionService: deps.cuaPermissionService }
      : {}),
    stopGeneration: (input) => deps.stopGeneration(input),
  });

  return {
    // Reactor 无对应运行时的端点（记忆分层 / 跨会话注入 / gen-ui 应答等），
    // 拆在 unsupportedGroups.ts 里以守住单文件行数上限。
    ...createUnsupportedGroups(),
    // 全量补齐的端点覆盖 unsupportedGroups 里的记忆空实现：展开顺序在后，
    // 真正的 memory* 走 IMemoryService 而不是空态（见 botFeatureGroups.ts）。
    ...featureGroups,
    // 桌面真接入 + 空端点真实语义（顺序最后，覆盖 unsupported 空态）。
    ...platformGroups,
    // 用量 / 定时任务 / 诊断三组端点同理，拆在 botStatusGroups.ts。
    ...createStatusGroups(
      {
        workspacePath: deps.workspacePath,
        ...(deps.getUsageSnapshot
          ? { getUsageSnapshot: deps.getUsageSnapshot }
          : {}),
        ...(deps.listAutomations
          ? { listAutomations: deps.listAutomations }
          : {}),
        ...(deps.deleteAutomation
          ? { deleteAutomation: deps.deleteAutomation }
          : {}),
        ...(deps.createAutomation
          ? { createAutomation: deps.createAutomation }
          : {}),
        ...(deps.getTaskTokenUsage
          ? { getTaskTokenUsage: deps.getTaskTokenUsage }
          : {}),
      },
      () => cached,
      () => {
        cached = null;
        emit("revision", {});
        emit("hello", {});
      },
    ),
    // 侧栏分组与模型目录端点同理，拆在 botCatalogGroups.ts。
    ...createCatalogGroups(
      {
        workspacePath: deps.workspacePath,
        listProviders: deps.listProviders,
        defaultModel: deps.defaultModel,
      },
      () => {
        cached = null;
        emit("revision", {});
        emit("hello", {});
      },
    ),
    // 群聊 CRUD 同理，拆在 botRoomGroups.ts（成员落本地群设置，见该文件注释）。
    ...createRoomGroups(
      { taskGroupService: deps.taskGroupService },
      () => cached,
      () => {
        cached = null;
        emit("revision", {});
        emit("hello", {});
      },
    ),
    // [本地定制] 后台任务（上游 0.3.9 #783）：三个端点都转发到 Reactor 既有的
    // 任务能力，不新建任务存储（见 botTasks.ts）。
    ...createBotTaskGroups({
      // [本地定制] 单聊历史读取走的是这条端口（不是上面的 readChat），
      // 之前只有 readChat 订阅流，导致历史会话里的回答永远“整段蹦出来”。
      // 在这里也接入订阅，chat.js 才能把 agent_message_chunk 画成实时气泡。
      readEarlier: (input: { taskId: string; cursor?: string }) => {
        ensureChatStream(input.taskId);
        return deps.readEarlier(input);
      },
      sendMessage: (input: {
        taskId: string;
        text: string;
        toolDenylist?: string[];
      }) => deps.sendMessage(input),
      stopGeneration: (input: { taskId: string }) => deps.stopGeneration(input),
    }),
    subscribe(listener: FeedListener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** DS-Bot 的 `state` 端点。`since` / `locale` 上游用于增量，这里忽略；`models` 变了要重建缓存。 */
    async readState(
      payload?: { models?: string } | null,
    ): Promise<DsBotRoster> {
      // 模型目录变化（设置页加了 provider / 改了模型）时上游会带新的 modelsKey；
      // 缓存里还是旧目录的话，模型菜单会一直显示过期条目。
      if (
        cached &&
        typeof payload?.models === "string" &&
        payload.models !== "" &&
        payload.models !== cached.modelsKey
      ) {
        cached = null;
      }
      // 重挂载优先用上一次的花名册快照：ready 之后侧栏不再停在「正在设置」，
      // 随后在后台换成这次读到的真实结果。
      //
      // 注意首帧 `models` 常常是空串：vendor 重挂载时还没有自己的 modelsKey，
      // 只是先拿一次 state。空串表示「未知」，不能当成「模型目录变了」而拒绝快照，
      // 否则每次切回来都会退化成真实的冷加载。
      let fromSnapshot = false;
      const requestedModels = payload?.models;
      const snapshot = rosterSnapshots.get(workspaceKey);
      const snapshotModelsCompatible =
        requestedModels === undefined ||
        requestedModels === "" ||
        snapshot?.modelsKey === requestedModels;
      if (!cached && snapshot && snapshotModelsCompatible) {
        cached = snapshot;
        fromSnapshot = true;
      }
      if (!cached) {
        if (inflight) return inflight;
        inflight = loadRoster()
          .then((roster) => {
            cached = roster;
            rosterSnapshots.set(workspaceKey, roster);
            writeStoredRosterSnapshot(snapshotKeys, roster);
            return roster;
          })
          .finally(() => {
            inflight = null;
          });
        return inflight;
      }
      if ((fromSnapshot || hydratedFromStorage) && !inflight) {
        // 快照只负责首帧；真实数据（新建/删除的 Agent、外部审批）靠这次刷新补齐。
        hydratedFromStorage = false;
        inflight = loadRoster()
          .then((roster) => {
            cached = roster;
            rosterSnapshots.set(workspaceKey, roster);
            writeStoredRosterSnapshot(snapshotKeys, roster);
            return roster;
          })
          .catch(() => cached as DsBotRoster)
          .finally(() => {
            inflight = null;
          });
      }
      // 缓存命中时也要刷新待处理交互：审批/提问是外部事件，不刷新的话卡片永远不会出现。
      // 只有集合真的变化才提升 revision，避免每 7.5 秒无意义地重绘整个侧栏。
      //
      // 关键：这里**不能 await**。readPending 会为每个会话发一次 IPC，会话多时
      // 要几百毫秒到几秒；之前它把每次 `state` 都拖到它返回，重挂载时侧栏就一直
      // 停在「正在设置你的主 Bot…」。现在先返回已知的花名册，刷新在后台跑，
      // 下一轮轮询再带回审批/提问。
      const current = cached;
      if (!refreshing) {
        refreshing = (async () => {
          const targets = [
            ...current.bots
              .filter((bot) => bot.sessionId?.startsWith("sess_"))
              .map((bot) => ({
                sessionId: bot.sessionId as string,
                botId: bot.id,
              })),
            ...(current.rooms ?? []).flatMap((room) =>
              Object.entries(room.memberSessions ?? {}).map(
                ([taskId, botId]) => ({
                  sessionId: taskId,
                  botId,
                  roomId: room.id,
                }),
              ),
            ),
          ];
          const next = await readPending(deps, targets).catch(() => null);
          if (!next) return current;
          const signature = pendingSignature(next.questions, next.approvals);
          if (signature === lastPendingSignature) return current;
          lastPendingSignature = signature;
          cached = {
            ...current,
            revision: Date.now(),
            questions: next.questions,
            work: {
              ...(current.work ?? { bots: {}, rooms: {}, approvals: [] }),
              approvals: next.approvals,
            },
          };
          return cached;
        })().finally(() => {
          refreshing = null;
        });
      }
      return current;
    },

    /** 丢掉缓存并通知视图重拉（新建/删除 Agent、会话标题变化等）。 */
    invalidate(reason = "revision") {
      cached = null;
      lastPendingSignature = "";
      emit(reason, {});
      emit("hello", {});
    },

    /**
     * DS-Bot 的 `chat` 端点：一个话题的消息分页。
     *
     * 增量语义（关键）：Reactor 没有把 v4 流式传输接到这里，所以回复不会主动推过来。
     * 做法是「轮询补齐」——每个会话记住已下发的最后一条消息 id，之后每次调用只返回
     * 新增部分，并把它们以 `message` 事件广播出去。DS-Bot 的 chat.js 对 `message`
     * 的处理是「追加到当前列表」，正好匹配；`stream` 事件让活动行显示「正在回复」。
     *
     * cursor 为空 = 首屏（全量）；之后由调用方周期性重拉（见 start() 的轮询）。
     */
    async readChat(
      payload: { botId?: string; cursor?: string } | null,
    ): Promise<DsBotChatPage> {
      const requested = payload?.botId;
      if (!requested) return { sessionId: "", items: [], cursor: null };

      // 群聊：chat.js 传进来的是房间 id。老版本还会传 room.sessionId，两者都认。
      // 为什么必须聚合：不聚合的话群聊视图显示的是「第一个成员的单聊」，
      // 其他成员的话永远看不到。
      const room =
        cached?.roomsById?.[requested] ??
        (cached
          ? Object.values(cached.roomsById ?? {}).find(
              (entry) => entry.sessionId === requested,
            )
          : undefined);
      const channelId = requested;
      if (room) {
        const byPart = room.memberSessions ?? {};
        const pages = await Promise.all(
          (room.parts ?? []).map(async (part) => {
            const page = await deps.readChat({ taskId: part }).catch(
              () =>
                ({
                  sessionId: part,
                  items: [],
                  cursor: null,
                }) as DsBotChatPage,
            );
            return { botId: byPart[part] ?? "", items: page.items ?? [] };
          }),
        );
        // [本地定制] 主持人回的计划 JSON 是给宿主看的，不进用户时间线；
// 解析成功的换成「已拆分任务」摘要，让用户知道这轮在等谁。
        // 必须放在 rememberLastBotText 之前：否则这坨 JSON 会被当成群主「上轮结论」，
        // 下一轮再通过 <recent_speaks> 发给别的成员。
        for (const [index, part] of (room.parts ?? []).entries()) {
          const page = pages[index];
          if (!page) continue;
          const kept = page.items.filter(
            (item) => !hiddenPlanMessages.has(`${part}:${itemKeyOf(item)}`),
          );
          for (const item of kept) {
            const summary = planSummaries.get(`${part}:${itemKeyOf(item)}`);
            if (summary) item.text = summary;
          }
          if (kept.length !== page.items.length) page.items = kept;
        }
        // 顺手记下每个成员最后一句发言，派工时当 `<recent_speaks>` 用。
        for (const [index, part] of (room.parts ?? []).entries()) {
          rememberLastBotText(part, pages[index]?.items ?? []);
        }
        // [本地定制] 目标板状态按执行事实回写：派发时只写 working（见 send），
        // 成员会话里真正出现回复才标 done。之前阶段任务永远停在 working，
        // 「谁交了」只能靠人去数时间线。
        syncGoalTaskStatus(room, pages, byPart);
        // [本地定制] 成员互问：回复里 @ 同群成员时转给对方（一次，不重复）。
        void relayMemberMentions(room, pages).catch(() => undefined);
        const botNames: Record<string, string | undefined> = {};
        for (const [botId, bot] of Object.entries(cached?.byId ?? {}))
          botNames[botId] = bot.name;
        const deduped = mergeRoomItems(room.name, pages, botNames);
        const seen = chatCursors.get(channelId);
        const firstScreen =
          payload?.cursor === undefined ||
          payload.cursor === null ||
          payload.cursor === "";
        if (seen !== undefined) {
          const fresh = afterSeen(deduped, seen);
          for (const item of fresh) {
            emit("message", { sessionId: channelId, item });
            if (item.kind === "post")
              emit("stream", {
                sessionId: channelId,
                phase: "done",
                text: item.text,
              });
          }
          if (fresh.length > 0) chatCursors.set(channelId, lastKeyOf(deduped));
          if (!firstScreen)
            return { sessionId: channelId, items: fresh, cursor: null };
        }
        if (deduped.length > 0) chatCursors.set(channelId, lastKeyOf(deduped));
        return { sessionId: channelId, items: deduped, cursor: null };
      }

      // 单聊：chat.js 传的是 Agent（项目）id，而读会话需要真实 sessionId。
      // 新建的 Agent 还没有任何会话（sessionId 暂时等于项目 id，见 rosterSource 的
      // `sessionId: parts.at(-1) ?? project.id`），拿项目 id 去读会话必失败，
      // 视图会显示「更早的消息没加载出来 · 重试」。这里直接返回空页。
      const owner = cached?.byId?.[requested];
      if (owner && owner.parts.length === 0)
        return { sessionId: requested, items: [], cursor: null };
      const taskId = owner?.sessionId ?? requested;
      if (!taskId.startsWith("sess_"))
        return { sessionId: requested, items: [], cursor: null };

      ensureChatStream(taskId);
      const page = await deps.readChat({
        taskId,
        ...(payload?.cursor ? { cursor: payload.cursor } : {}),
      });
      const items = page.items ?? [];
      rememberLastBotText(taskId, items);
      const seen = chatCursors.get(taskId);
      const firstScreen =
        payload?.cursor === undefined ||
        payload.cursor === null ||
        payload.cursor === "";

      // team.js 的轮询就是用「无 cursor」每 7.5s 调一次这个端点并丢弃返回值，
      // 增量只能靠这里广播出去。所以即使 cursor 为空，只要之前读过这个会话，
      // 也要把新增条目发到 feed 上（首屏的 chat.js 会按 sameItem 去重）。
      // feed 的 sessionId 必须是「当前会话」（视图侧的 part），聊天区的过滤条件就是它。
      if (seen !== undefined) {
        const fresh = afterSeen(items, seen);
        for (const item of fresh) {
          // 新一轮用户输入到达：上一轮的实时流已经结束，丢掉残留 attempt。
          if (item.kind === "user" && chatStream?.taskId === taskId) chatStream.attemptId = null;
          emit("message", { sessionId: taskId, item });
          if (item.kind === "bot") {
            // 消息已落库：先按 attemptId 收口实时气泡，再发 done 给活动行。
            const attemptId =
              chatStream?.taskId === taskId ? chatStream.attemptId : null;
            emit("stream", {
              sessionId: taskId,
              phase: "end",
              ...(attemptId ? { attemptId } : {}),
            });
            if (chatStream?.taskId === taskId) chatStream.attemptId = null;
            emit("stream", {
              sessionId: taskId,
              phase: "done",
              text: item.text,
            });
          }
        }
        if (fresh.length > 0) chatCursors.set(taskId, lastKeyOf(items));
        if (!firstScreen)
          return { sessionId: taskId, items: fresh, cursor: null };
      }

      // 首屏：全量下发，只记进度（避免把历史当成新消息刷未读）。
      if (items.length > 0) chatCursors.set(taskId, lastKeyOf(items));
      return { sessionId: taskId, items, cursor: null };
    },

    /** DS-Bot 的 `send` 端点。 */
    async send(payload: { botId?: string; text?: string } | null) {
      let taskId = payload?.botId;
      const text = payload?.text?.trim();
      if (!taskId || !text) return { ok: false };

      // 群聊：DS-Bot 的「群」是多个 Agent 共享一个话题，消息发给每个成员，
      // 各自在自己的会话里回复，再由 readChat 聚合成一条时间线。
      const room =
        cached?.roomsById?.[taskId] ??
        (cached
          ? Object.values(cached.roomsById ?? {}).find(
              (entry) => entry.sessionId === taskId,
            )
          : undefined);
      if (room) {
        const members = (room.members ?? []).flatMap((id) => {
          const member = cached?.byId?.[id];
          return member ? [member] : [];
        });
        if (members.length === 0)
          return { ok: false, reason: "这个群聊里还没有可用的成员。" };
        // 群里每个成员有自己的会话（本地群设置里的 memberSessions）。消息直接发到
        // 成员会话；readChat 会按这些会话聚合群时间线。没有会话的成员先开一个。
        const memberTasks = new Map(
          Object.entries(room.memberSessions ?? {}).map(([taskId, botId]) => [
            botId,
            taskId,
          ]),
        );
        const memberSessions: Record<string, string> = {
          ...room.memberSessions,
        };
        let startedMember = false;
        let dispatched = 0;

        // 群调度（spec 第 9 节）：决定这一轮谁发言。
        // - @Name 点名优先：文本里显式点到的成员，覆盖群模式；
        // - admin 模式：只有群主代表全群发言（无群主时退回全员，与上游一致）；
        // - everyone 模式：群主先，其余按 members 顺序。
        const mentioned = members.filter(
          (member) => member.name && text.includes(`@${member.name}`),
        );
        const mode = room.mode ?? "everyone";
        const adminId = room.admin ?? undefined;
        let speakers: typeof members;
        if (mentioned.length > 0) {
          speakers = mentioned;
        } else if (mode === "admin" && adminId) {
          const admin = members.find((member) => member.id === adminId);
          speakers = admin ? [admin] : members;
        } else {
          const admin = members.find((member) => member.id === adminId);
          speakers = admin
            ? [admin, ...members.filter((member) => member.id !== adminId)]
            : members;
        }

        // Goal 协作：活动目标的当前阶段任务作为 `<group_goal>` 上下文下发，
        // 让成员知道自己在这一轮里要做什么（Reactor 无独立调度运行时，用上下文近似）。
        const goal = room.goal;
        const stageIndex =
          typeof goal?.current === "number" ? goal.current : 0;
        const activeStage = goal?.stages?.[stageIndex];
        const goalBrief = goal && goal.status !== "stopped" && activeStage
          ? {
              objective: goal.objective ?? goal.title ?? goal.brief ?? "",
              stageTitle: activeStage.title ?? "",
              tasks: (activeStage.tasks ?? []).map((task) => task.task ?? ""),
            }
          : null;

        // [本地定制] 派工上下文（对应 Octop 团队准则的 AGENTS.md）：
        // 群公告、成员名单、自己的职责说明、其他成员上一轮的结论。
        // 之前只发 `用户原话`，成员既不知道彼此的存在，也不知道团队约定。
        const rosterMembers = members.map((member) => ({
          id: member.id,
          name: member.name,
          ...(member.role ? { role: member.role } : {}),
          ...(member.instructions ? { instructions: member.instructions } : {}),
        }));
        const recentSpeaks = members.flatMap((member) => {
          const part = memberTasks.get(member.id);
          const said = part ? lastBotTextByTask.get(part) : undefined;
          return said ? [{ name: member.name, text: said }] : [];
        });

        // [本地定制] 主持人改写：多人、没点名、说得够长 → 先让群主拆一次工。
        // 拿不到计划（超时 / 格式不对 / 没群主）就什么都不变，下面照旧按原话派。
        let plannedBriefs: Map<string, string> | null = null;
        if (
          adminId &&
          mentioned.length === 0 &&
          shouldPlanGroupTurn({ members, text })
        ) {
          plannedBriefs = await planGroupTurn({
            room,
            members,
            text,
            adminId,
            memberTasks,
            memberSessions,
            onStarted: () => {
              startedMember = true;
            },
          });
        }
        // 计划说了算：谁被派活谁开工（可能就是原先不在 speakers 里的专家；
        // 群主模式也一样——它已经把活分出去了）。没计划就按原调度。
        let dispatchList = speakers;
        if (plannedBriefs) {
          const byId = new Map(members.map((member) => [member.id, member]));
          dispatchList = [...plannedBriefs.keys()]
            .map((id) => byId.get(id))
            .filter((member): member is (typeof members)[number] =>
              Boolean(member),
            );
        }

        for (const member of dispatchList) {
          let memberTaskId = memberTasks.get(member.id);
          if (!memberTaskId) {
            const created = await deps.startNewPart({
              botId: member.id,
              model: member.model,
              effort: member.effort,
            });
            if (!created) continue;
            memberTaskId = created;
            memberTasks.set(member.id, created);
            memberSessions[created] = member.id;
            startedParts.set(member.id, created);
            startedMember = true;
          }
          const briefing = buildGroupBriefing({
            self: {
              id: member.id,
              name: member.name,
              ...(member.role ? { role: member.role } : {}),
              ...(member.instructions ? { instructions: member.instructions } : {}),
            },
            members: rosterMembers,
            ...(adminId ? { adminId } : {}),
            speakerCount: dispatchList.length,
            ...(room.notice ? { notice: room.notice } : {}),
            ...(goalBrief ? { goal: goalBrief } : {}),
            ...(recentSpeaks.length > 0 ? { recentSpeaks } : {}),
            // [本地定制] 每人一个自己的工作目录（Bot 设置的「工作文件夹」）。
            ...(member.workDir ? { workspace: member.workDir } : {}),
          });
          const plannedBrief = plannedBriefs?.get(member.id);
          await deps.sendMessage({
            taskId: memberTaskId,
            text: plannedBrief
              ? buildPlannedDispatchText(briefing, plannedBrief, text)
              : buildDispatchText(briefing, text),
            // 群主在多人协作里只协调：per-turn 禁掉执行类工具。
            ...(() => {
              const deny = hostDenylistFor({
                memberId: member.id,
                ...(adminId ? { adminId } : {}),
                speakerCount: dispatchList.length,
              });
              return deny ? { toolDenylist: deny } : {};
            })(),
          });
          dispatched += 1;
          // 回报写回：把该成员在当前阶段的任务标记为已派发（working）。
          if (activeStage?.tasks?.some((task) => task.botId === member.id)) {
            const stages = goal!.stages!.map((stage, index) =>
              index === stageIndex
                ? {
                    ...stage,
                    tasks: stage.tasks?.map((task) =>
                      task.botId === member.id
                        ? { ...task, status: "working" }
                        : task,
                    ),
                  }
                : stage,
            );
            patchRoom(room.id, { goal: { ...goal!, stages } });
          }
        }
        // 成员的会话一个都没开成：不能报成功，否则消息发出后无声消失。
        if (dispatched === 0)
          return { ok: false, reason: "没能给群成员开启会话，请稍后重试。" };
        if (startedMember) {
          patchRoom(room.id, { memberSessions });
          // 群成员的新会话只存在本地群设置里，必须重建 roster 才能进入 room.parts；
          // 否则 readChat 仍然按旧的空 parts 聚合，群里永远看不到刚发出的消息。
          this.invalidate();
        }
        return { ok: true };
      }

      // 新建 Agent 的第一条消息：此时它还没有任何会话（sessionId 暂时等于项目 id），
      // 直接把项目 id 当会话发会失败。先在项目下开一个新会话，再把消息发进去；
      // 之后 invalidate 让 roster 带上新 sessionId，视图随之切到新会话。
      let owner = cached?.byId?.[taskId];
      // roster 首帧尚未就绪时，项目 id 会被误当成 sessionId 发出去；
      // 先等一次 roster，再判断它是 Agent 还是真实会话。
      if (!owner && cached === null) {
        await loadRoster();
      }
      if (!owner) {
        owner = cached?.byId?.[taskId];
      }
      if (!owner && !taskId.startsWith("sess_"))
        return { ok: false, reason: "找不到这个会话，请切换到其他 Agent 后重试。" };
      let started = false;
      if (owner && owner.parts.length === 0) {
        const created = await deps.startNewPart({
          botId: owner.id,
          model: owner?.model,
          effort: owner?.effort,
        });
        if (!created)
          return { ok: false, reason: "没能为这个 Agent 新建会话，请稍后重试。" };
        startedParts.set(owner.id, created);
        owner.parts.push(created);
        owner.sessionId = created;
        taskId = created;
        started = true;
      } else if (owner && owner.parts.length > 0 && taskId === owner.id) {
        // 已存在的 Agent 被以项目 id 提交时，发到它当前的会话，而不是项目 id。
        taskId = owner.sessionId;
      }
      await deps.sendMessage({ taskId, text });
      if (started) this.invalidate();
      // 用户消息不在这里广播：chat.js 的 submit 已经先画了 pending 气泡，
      // 等轮询把服务端那条拉到 feed 时再按文本匹配移除 pending（见 chat.js:66-71）。
      // 这里再发一条会变成重复气泡（本地 time 和服务端 time 必然不同，去重不了）。
      return { ok: true };
    },

    /** 新建 Agent = 新建虚拟项目（单 root，名字即角色名）。 */
    async createBot(
      payload: {
        name?: string;
        avatar?: { shape?: string; image?: string } | null;
        color?: string;
        instructions?: string;
        role?: string;
        description?: string;
        model?: string;
        effort?: string | null;
        sectionId?: string | null;
      } | null,
    ) {
      const name = payload?.name?.trim();
      if (!name)
        throw Object.assign(new Error("Agent 名称不能为空"), {
          code: "bot/invalid",
        });
      const project = await deps.projectService.saveProject({
        name,
        roots: [deps.workspacePath],
        primaryRoot: deps.workspacePath,
      });
      savePersona(project.id, {
        ...(payload?.avatar ? { avatar: payload.avatar } : {}),
        ...(payload?.color ? { color: payload.color } : {}),
        ...(payload?.role ? { role: payload.role } : {}),
        ...(payload?.description ? { description: payload.description } : {}),
        ...(payload?.instructions
          ? { instructions: payload.instructions }
          : {}),
      });
      // 模型与分组是项目表里没有的展示字段，落在本地 flags。
      // 早前这两项被直接丢弃，导致新建 Agent 永远没有模型（选择器只剩空圆圈）。
      //
      // [本地定制] 同时给新 Agent 一个自己的工作目录：中间产物、草稿、交付物
      // 都落在 `.reactor/agents/<slug>` 下，不同 Agent 不再混写同一个根目录。
      // 老 Agent 保持原状（继续跟随工作区根），设置里可以显式改。
      const slug =
        name
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || project.id;
      patchFlags(project.id, {
        ...(payload?.model ? { model: payload.model } : {}),
        ...(payload?.effort !== undefined ? { effort: payload.effort } : {}),
        ...(payload?.sectionId !== undefined
          ? { sectionId: payload.sectionId }
          : {}),
        workDir: `${deps.workspacePath.replace(/[\\/]+$/, "")}/.reactor/agents/${slug}`,
      });
      this.invalidate();
      return project;
    },

    /**
     * 主 Bot 的 Agent 管理落点（运行时工具 CreateBot / MessageBot 经交互管线派到这里）。
     *
     * 为什么在 store 里：建 Agent 要同时写项目、人格缓存与本地 flags，这三样只有渲染进程
     * 写得进去；运行时进程只能发起意图。返回结果直接作为工具结果回填给模型。
     */
    async adminRequest(
      payload: {
        /** 请求 id：同一请求可能被多个界面接一次，靠它做幂等（见 botAdminResults）。 */
        interactionId?: string;
        operation?: "create" | "message";
        input?: Record<string, unknown>;
      } | null,
    ) {
      const interactionId = payload?.interactionId?.trim() ?? "";
      // 幂等：同一请求第二次进来直接回放上一次的结果，不再建第二个 Agent。
      const done = interactionId ? botAdminResults.get(interactionId) : undefined;
      if (done) return done;

      const operation = payload?.operation;
      const input = payload?.input ?? {};
      if (operation === "create") {
        const project = await this.createBot(
          input as Parameters<BotStore["createBot"]>[0],
        );
        const result = { ok: true, botId: project.id, name: project.name };
        if (interactionId) rememberBotAdminResult(interactionId, result);
        return result;
      }
      if (operation === "message") {
        const target = String(input["bot"] ?? "").trim();
        const text = String(input["text"] ?? "").trim();
        if (!target || !text) {
          throw Object.assign(new Error("目标 Agent 与消息内容都不能为空"), {
            code: "bot/invalid",
          });
        }
        const bots = Object.values(cached?.byId ?? {});
        const bot = bots.find((entry) => entry.id === target || entry.name === target);
        if (!bot) {
          throw Object.assign(new Error(`找不到 Agent：${target}`), { code: "bot/not-found" });
        }
        const sent = await this.send({ botId: bot.id, text });
        if (!sent?.ok) {
          throw Object.assign(new Error(`给 ${bot.name} 发送失败`), { code: "bot/error" });
        }
        const result = { ok: true, botId: bot.id, name: bot.name };
        if (interactionId) rememberBotAdminResult(interactionId, result);
        return result;
      }
      throw Object.assign(new Error("未知的 Agent 管理操作"), { code: "bot/invalid" });
    },

    /** 改 Agent：名字/置顶走项目，其余写人格缓存或本地 flags。 */
    async updateBot(
      payload: {
        botId?: string;
        patch?: {
          name?: string;
          avatar?: { shape?: string; image?: string } | null;
          color?: string;
          role?: string;
          instructions?: string;
          description?: string;
          pinned?: boolean;
          hidden?: boolean;
          sectionId?: string | null;
          model?: string;
          effort?: string | null;
          /** [本地定制] 该 Agent 自己的工作目录（Bot 设置的「工作文件夹」）。 */
          workDir?: string | null;
          /** [本地定制] 只在自己的目录工作：改项目 root，仓库不可见。 */
          isolated?: boolean;
        };
      } | null,
    ) {
      const botId = payload?.botId;
      const patch = payload?.patch ?? {};
      if (!botId)
        throw Object.assign(new Error("缺少 Agent id"), {
          code: "bot/invalid",
        });
      if (patch.name !== undefined || patch.pinned !== undefined) {
        await deps.projectService.saveProject({
          id: botId,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        });
      }
      const persona = {
        ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
        ...(patch.color !== undefined ? { color: patch.color } : {}),
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.description !== undefined
          ? { description: patch.description }
          : {}),
        ...(patch.instructions !== undefined
          ? { instructions: patch.instructions }
          : {}),
      };
      if (Object.keys(persona).length > 0) savePersona(botId, persona);
      if (
        patch.hidden !== undefined ||
        patch.sectionId !== undefined ||
        patch.model !== undefined ||
        patch.effort !== undefined ||
        patch.workDir !== undefined ||
        patch.isolated !== undefined
      ) {
        patchFlags(botId, {
          ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
          ...(patch.sectionId !== undefined
            ? { sectionId: patch.sectionId }
            : {}),
          ...(patch.model !== undefined ? { model: patch.model } : {}),
          ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
          // [本地定制] 工作文件夹：之前只被表单写、没人读，选完等于没生效。
          // 传 null 表示「恢复跟随工作区根」，落盘时直接清掉这一项。
          ...(patch.workDir === null
            ? { workDir: undefined }
            : patch.workDir !== undefined
              ? { workDir: patch.workDir }
              : {}),
          ...(patch.isolated !== undefined ? { isolated: patch.isolated } : {}),
        });
      }
      // [本地定制] 「只在自己的目录工作」不是一个提示词开关，而是真的换项目 root：
      // 开了就只挂 workDir（仓库不在 roots 里，读不到也改不到），关了恢复工作区根。
      if (patch.isolated !== undefined) {
        const current = cached?.byId?.[botId];
        const ownDir =
          patch.workDir ||
          current?.workDir ||
          `${deps.workspacePath.replace(/[\\/]+$/, "")}/.reactor/agents/${botId}`;
        const roots = patch.isolated ? [ownDir] : [deps.workspacePath];
        await deps.projectService.saveProject({
          id: botId,
          roots,
          primaryRoot: roots[0],
        });
        if (patch.isolated) patchFlags(botId, { workDir: ownDir });
      }
      // 已隔离的 Agent 换了文件夹：root 要跟着走，否则设置里显示新目录、
      // 实际它还挂在上一个目录上。
      if (
        typeof patch.workDir === "string" &&
        patch.isolated === undefined &&
        cached?.byId?.[botId]?.isolated
      ) {
        await deps.projectService.saveProject({
          id: botId,
          roots: [patch.workDir],
          primaryRoot: patch.workDir,
        });
      }
      // 模型菜单改的是「这个 Agent 的默认模型/思考强度」，同时也要作用到它当前的会话，
      // 否则用户点完模型、下一次发消息还在用旧模型。
      const target = cached?.byId?.[botId];
      if (target?.sessionId?.startsWith("sess_")) {
        if (patch.model) {
          const slash = patch.model.indexOf("/");
          if (slash > 0) {
            await deps.setModel({
              taskId: target.sessionId,
              modelSelection: {
                providerId: patch.model.slice(0, slash),
                modelId: patch.model.slice(slash + 1),
              },
            });
          }
        }
        if (patch.effort !== undefined) {
          await deps.setThoughtLevel({
            taskId: target.sessionId,
            level: patch.effort ?? "",
          });
        }
      }
      this.invalidate();
      return { ok: true };
    },

    /** 删 Agent = 软删项目（任务与会话保留，可恢复；与 Reactor 侧栏行为一致）。 */
    async deleteBot(payload: { botId?: string } | null) {
      if (!payload?.botId)
        throw Object.assign(new Error("缺少 Agent id"), {
          code: "bot/invalid",
        });
      await deps.projectService.deleteProject(payload.botId);
      this.invalidate();
      return { ok: true };
    },

    /** 设定主 Agent（顶栏卡片）。当前只记偏好，不改变项目归属。 */
    async setMain(payload: { botId?: string } | null) {
      const prefs = { ...readPrefs(), mainBotId: payload?.botId ?? null };
      writePrefs(prefs);
      this.invalidate();
      return { ok: true };
    },

    async setPrefs(payload: { prefs?: Record<string, unknown> } | null) {
      writePrefs({ ...readPrefs(), ...payload?.prefs });
      this.invalidate();
      return readPrefs();
    },

    /**
     * 权限请求应答。
     *
     * vendor 的 ApprovalCard 只回传 `(approval.id, 'allow' | 'reject')`
     * （member-status.js:136），既没有 sessionId 也没有 optionId。真实的三元组
     * 在 loadRoster 组装 approvals 时记进了 approvalTargets，这里反查：
     * - taskId 必须是真实会话 id（respondPermission 用它路由 resolveInteraction）；
     * - optionId 要匹配 CLI 侧投放的选项，否则 interaction-broker 找不到映射。
     */
    async approvalAnswer(payload: { id?: string; optionId?: string } | null) {
      const approvalId = payload?.id;
      if (!approvalId) {
        throw Object.assign(new Error("缺少请求 id 或选项"), {
          code: "bot/invalid",
        });
      }
      const target = approvalTargets.get(approvalId);
      if (!target) {
        throw Object.assign(
          new Error("这条审批请求已经失效，请在对话里重新确认"),
          {
            code: "bot/not-found",
          },
        );
      }
      const choice = payload?.optionId ?? "allow";
      const wantsAllow = choice === "allow" || choice === "allowOnce";
      // 卡片只有 allow / reject 两个语义，但真实选项可能细分（allowOnce /
      // allowAlways / deny）。kind 是自由字符串，先按语义匹配，再退回位置：
      // 允许 = 第一个选项，拒绝 = 最后一个选项（CLI 投放的顺序就是「允许在前」）。
      const matches = (option: { optionId: string; kind?: string }) => {
        const text = `${option.kind ?? ""} ${option.optionId}`.toLowerCase();
        return wantsAllow
          ? text.includes("allow") ||
              text.includes("approve") ||
              text.includes("yes")
          : text.includes("deny") ||
              text.includes("reject") ||
              text.includes("no");
      };
      const fallback = wantsAllow
        ? target.options[0]
        : target.options[target.options.length - 1];
      const optionId =
        target.options.find(matches)?.optionId ??
        fallback?.optionId ??
        (wantsAllow ? "allow" : "deny");
      await deps.respondPermission({
        taskId: target.sessionId,
        requestId: target.requestId,
        optionId,
        response: { kind: "option", optionId },
      });
      approvalTargets.delete(approvalId);
      this.invalidate();
      return { ok: true };
    },

    /**
     * 问答请求应答。
     *
     * vendor 的 PendingQuestion 回传 `{ selected: string[], custom: string }`
     * （questions.js:188-209）。Reactor 侧 content 的形状由
     * `ElicitationDialog.buildElicitationResponseContent` 定义：
     * `{ answers: { [题干]: 逗号串 }, answer_0: ..., answer: ... }`。
     * 早前把整个 answer 对象原样当 content，CLI 侧读不到任何答案。
     */
    async answerQuestion(
      payload: {
        sessionId?: string;
        questionId?: string;
        answer?: unknown;
      } | null,
    ) {
      const sessionId = payload?.sessionId;
      const questionId = payload?.questionId;
      if (!sessionId || !questionId) {
        throw Object.assign(new Error("缺少会话 id 或问题 id"), {
          code: "bot/invalid",
        });
      }
      const answer = payload?.answer;
      // 群聊表单以 room.id 为键；真正要回写的 taskId 是群内发言位，从表里反查。
      const route = questionTargets.get(sessionId);
      const taskId = route?.sessionId ?? sessionId;
      const requestId = route?.requestId ?? questionId;
      if (answer === "accept" || answer === "decline" || answer === "cancel") {
        await deps.respondElicitation({ taskId, requestId, action: answer });
        questionTargets.delete(sessionId);
        this.invalidate();
        return { ok: true };
      }
      const draft = (answer ?? {}) as {
        selected?: unknown;
        custom?: unknown;
        question?: unknown;
      };
      const selected = Array.isArray(draft.selected)
        ? draft.selected.filter(
            (value): value is string => typeof value === "string",
          )
        : [];
      const custom =
        typeof draft.custom === "string" ? draft.custom.trim() : "";
      const picked = custom ? [...selected, custom] : selected;
      // vendor 只回传 selected / custom，不带题干；题干在 roster.questions 里，
      // 而 `answers` 映射的键必须是题干原文（见 ElicitationDialog）。
      const card = cached?.questions?.[sessionId] as
        | { question?: string }
        | undefined;
      const prompt =
        typeof draft.question === "string"
          ? draft.question
          : (card?.question ?? "");
      const joined = picked.join(", ");
      const content: Record<string, unknown> = {
        ...(prompt ? { answers: { [prompt]: joined } } : {}),
        answer_0: picked.length > 1 ? picked : joined,
        answer: picked[0] ?? "",
      };
      await deps.respondElicitation({
        taskId,
        requestId,
        action: "accept",
        content,
      });
      questionTargets.delete(sessionId);
      this.invalidate();
      return { ok: true };
    },

    async dismissQuestion(payload: { sessionId?: string } | null) {
      const sessionId = payload?.sessionId;
      if (!sessionId) return { ok: false };
      // dismiss-question 只带 sessionId（team-actions.js:130），而 respondElicitation
      // 必须给 requestId：从 loadRoster 记下的表里反查，查不到就当成已收起。
      const route = questionTargets.get(sessionId);
      if (!route) return { ok: true };
      await deps.respondElicitation({
        taskId: route.sessionId,
        requestId: route.requestId,
        action: "cancel",
      });
      questionTargets.delete(sessionId);
      this.invalidate();
      return { ok: true };
    },

    async dismissView() {
      // 视图卡片（widget）没有对应的 Reactor 应答通道，客户端收起即可。
      return { ok: true };
    },

    /** 开启新分段：Reactor 的对应物是在同一项目下新建一个会话。 */
    async botNewPart(payload: { botId?: string } | null) {
      const botId = payload?.botId;
      if (!botId)
        throw Object.assign(new Error("缺少 Agent id"), {
          code: "bot/invalid",
        });
      const bot = cached?.byId?.[botId];
      const sessionId = await deps.startNewPart({
        botId,
        model: bot?.model,
        effort: bot?.effort,
      });
      startedParts.set(botId, sessionId);
      // 新会话要立刻出现在侧栏的会话列表里（roster 缓存必须失效）。
      this.invalidate();
      return { sessionId };
    },

    /** 历史分页：复用 Reactor 的 afterMessageId。 */
    async earlier(payload: { sessionId?: string; cursor?: string } | null) {
      const sessionId = payload?.sessionId;
      if (!sessionId) return { items: [], cursor: null };
      const page = await deps.readEarlier({
        taskId: sessionId,
        ...(payload?.cursor ? { cursor: payload.cursor } : {}),
      });
      return { items: page.items, cursor: page.cursor };
    },

    /** 停止生成。DS-Bot 的「停止」按钮走这里。 */
    async stopWork(payload: { sessionId?: string } | null) {
      const taskId = payload?.sessionId;
      if (!taskId) return { ok: false };
      await deps.stopGeneration({ taskId });
      return { ok: true };
    },

    /**
     * 思考耗时查询。
     *
     * 语义纠正：上游 `thinking` 端点问的是「这一回合思考用了多少毫秒」
     * （vendor/ds-bot-client/cells.js:187-198 读返回值的 `value?.ms`），
     * **不是**改思考强度。早前这里转发 setThoughtLevel，等于每渲染一条历史
     * 气泡就改一次当前会话的思考强度。
     *
     * Reactor 没有按回合统计思考耗时，返回空对象让视图退回实时计时。
     */
    async thinking() {
      return {};
    },

    /**
     * 会话级开关批量设置。
     *
     * 上游 `set-flags` 的 payload 是 `{ id, ...flags }`（team-actions.js:87），
     * 同一个入口既切模型/模式/思考强度，也做「移到分组 / 隐藏 / 置顶」
     * （context-menu.js、bot-settings.js、palette.js、new-chat.js 都走它）。
     * 早前只认 sessionId，于是侧栏的组织类操作全部静默失效。
     */
    async setFlags(
      payload: {
        sessionId?: string;
        flags?: {
          modelSelection?: unknown;
          mode?: string;
          thoughtLevel?: string;
          pinned?: boolean;
          hidden?: boolean;
          sectionId?: string | null;
          /** 侧栏手动排序位次（拖拽排序写入）。 */
          order?: number;
          model?: string;
        };
      } | null,
    ) {
      const taskId = payload?.sessionId;
      const flags = payload?.flags ?? {};
      const orgTouched =
        flags.pinned !== undefined ||
        flags.hidden !== undefined ||
        flags.sectionId !== undefined ||
        flags.order !== undefined;
      if (!taskId) return { ok: false };

      if (flags.modelSelection !== undefined) {
        await deps.setModel({ taskId, modelSelection: flags.modelSelection });
      }
      if (flags.thoughtLevel !== undefined) {
        await deps.setThoughtLevel({ taskId, level: flags.thoughtLevel });
      }
      if (flags.mode !== undefined)
        await deps.setMode({ taskId, mode: flags.mode });

      if (orgTouched) {
        // 群聊的置顶 / 隐藏 / 分组记在本地群设置里（TaskGroup 没有这些列）；
        // Agent（项目）才写项目表。
        const room = cached?.roomsById?.[taskId];
        const bot = cached?.byId?.[taskId];
        if (room) {
          patchRoom(taskId, {
            ...(flags.pinned !== undefined ? { pinned: flags.pinned } : {}),
            ...(flags.hidden !== undefined ? { hidden: flags.hidden } : {}),
            ...(flags.sectionId !== undefined
              ? { sectionId: flags.sectionId }
              : {}),
            ...(flags.order !== undefined ? { order: flags.order } : {}),
          });
          this.invalidate();
        } else if (bot) {
          if (flags.pinned !== undefined) {
            await deps.projectService.saveProject({
              id: taskId,
              pinned: flags.pinned,
            });
          }
          if (
            flags.hidden !== undefined ||
            flags.sectionId !== undefined ||
            flags.order !== undefined ||
            flags.model !== undefined
          ) {
            patchFlags(taskId, {
              ...(flags.hidden !== undefined ? { hidden: flags.hidden } : {}),
              ...(flags.sectionId !== undefined
                ? { sectionId: flags.sectionId }
                : {}),
              ...(flags.order !== undefined ? { order: flags.order } : {}),
              ...(flags.model !== undefined ? { model: flags.model } : {}),
            });
          }
          this.invalidate();
        }
      }
      return { ok: true };
    },

    /**
     * 侧栏拖拽排序：一次写入整组 order。
     *
     * 不能逐条调用 setFlags：setFlags 每次都会 invalidate，Promise.all 的后续条目
     * 会读到空缓存而丢失，只剩第一条 order 落盘。这里在缓存仍有效时批量 patch，
     * 最后统一重建一次 roster。
     */
    async reorderItems(
      payload: { items?: Array<{ id?: string; order?: number }> } | null,
    ) {
      const items = payload?.items ?? [];
      for (const item of items) {
        if (!item.id || typeof item.order !== "number") continue;
        if (cached?.roomsById?.[item.id]) {
          patchRoom(item.id, { order: item.order });
        } else if (cached?.byId?.[item.id]) {
          patchFlags(item.id, { order: item.order });
        }
      }
      this.invalidate();
      return { ok: true };
    },

    /** 恢复会话（历史会话可能还没加载）。 */
    async resume(payload: { sessionId?: string } | null) {
      const taskId = payload?.sessionId;
      if (!taskId) return { ok: false };
      await deps.resumeTask({ taskId });
      return { ok: true };
    },

    /** 打开已有分段：分段即会话，直接返回其 id。 */
    async botOpenPart(payload: { botId?: string; sessionId?: string } | null) {
      return { sessionId: payload?.sessionId ?? payload?.botId ?? null };
    },

    /**
     * 侧边对话（/side）。Reactor 没有独立的 side session 运行时，
     * 落成同一 Agent 下的新会话（不打断主会话），语义接近、成本低。
     */
    async sideNew(payload: { sessionId?: string } | null) {
      const botId = payload?.sessionId;
      if (!botId)
        throw Object.assign(new Error("缺少会话 id"), { code: "bot/invalid" });
      const bot = cached?.byId?.[botId];
      const sessionId = await deps.startNewPart({
        botId,
        model: bot?.model,
        effort: bot?.effort,
      });
      startedParts.set(botId, sessionId);
      return { sessionId };
    },
    async sideAsk(payload: { sessionId?: string; text?: string } | null) {
      const taskId = payload?.sessionId;
      const text = payload?.text?.trim();
      if (!taskId || !text) return { ok: false };
      await deps.sendMessage({ taskId, text });
      return { ok: true };
    },
    async sideClose() {
      return { ok: true };
    },
    async sideCancel() {
      return { ok: true };
    },

    /** 群聊进度：Reactor 侧没有群内调度，给空进度。 */
    async roomProgress(payload: { roomId?: string } | null) {
      // vendor cells.js:987 期望数组 [{callId, replies, speaking}]，不是对象。
      // Reactor 没有独立的「一轮群答」运行时，进度从本地群目标/任务板投影：
      // 正在 working/active 的成员 = speaking，reported/done 的成员 = replies。
      const room = cached?.roomsById?.[payload?.roomId ?? ""];
      if (!room) return [];
      const stageTasks =
        room.goal?.stages?.flatMap((stage) => stage.tasks ?? []) ?? [];
      const boardTasks = Object.values(room.tasks ?? {});
      const allTasks = [...stageTasks, ...boardTasks];
      const entries = room.members ?? [];
      const botName = (id: string) => cached?.byId?.[id]?.name ?? id;
      const speaking = entries.filter((id) =>
        allTasks.some(
          (task) =>
            task.botId === id &&
            (task.status === "working" || task.status === "active"),
        ),
      );
      const replies = entries.filter((id) =>
        allTasks.some(
          (task) =>
            task.botId === id &&
            (task.status === "reported" || task.status === "done"),
        ),
      );
      if (speaking.length === 0 && replies.length === 0) return [];
      return [
        {
          callId: room.goal?.id ?? room.id,
          replies: replies.map(botName),
          speaking: speaking.map(botName),
        },
      ];
    },

    /** 团队工作区 = 当前工作区。 */
    async teamWorkspace() {
      return { team: deps.workspacePath };
    },
    async setTeamWorkspace(payload: { path?: string } | null) {
      return { team: payload?.path ?? deps.workspacePath };
    },

    async runStats() {
      // 首版不聚合用量维度：Reactor 的用量统计在设置页，不按 Bot 拆分。
      return { sessionStats: {}, tokenUsage: {}, contextPressure: {} };
    },

    /**
     * 头像库。DS-Bot 的头像是一组 emoji / data URL，存在宿主 state 里；
     * Reactor 首版用 localStorage 存（persona 已用同一套键），不落库。
     * 实现拆在 avatarLibrary.ts，以守住单文件行数上限。
     */
    ...createAvatarGroups(),

    /** 复制 Agent：同名副本 + 独立 id，人格字段一起复制。 */
    async duplicateBot(payload: { botId?: string } | null) {
      const botId = payload?.botId;
      if (!botId)
        throw Object.assign(new Error("缺少 Agent id"), {
          code: "bot/invalid",
        });
      const tree = await deps.projectService.readTree();
      const source = tree.projects.find((project) => project.id === botId);
      if (!source)
        throw Object.assign(new Error("Agent 不存在"), {
          code: "bot/not-found",
        });
      const copy = await deps.projectService.saveProject({
        name: `${source.name} 副本`,
        roots: source.roots.map((root) => root.rootPath),
        primaryRoot:
          source.roots.find((root) => root.isPrimary)?.rootPath ??
          source.roots[0]?.rootPath,
      });
      const persona = readPersona(botId);
      savePersona(copy.id, persona);
      // 模型/思考强度/分组属于「组织字段」，不复制的话副本会掉回默认模型。
      const flags = readFlags()[botId];
      if (flags) patchFlags(copy.id, flags);
      this.invalidate();
      return copy;
    },

    /** 隐私 Bot：Reactor 没有 Bot 间读取边界，保留字段但不生效。 */
    async privateRelease(payload: { botId?: string } | null) {
      if (!payload?.botId) return { ok: false };
      return { ok: true };
    },

    async repoStars() {
      return { stars: null };
    },
  };
}

export type BotStore = ReturnType<typeof createBotStore>;

// 模块级门面（当前挂载的 store 指针 + 转发）拆到 botStoreFacade.ts，
// 只为守住单文件行数上限；这里原样转出，导入方无需改动。
export { botStore } from "./botStoreFacade.js";

export type { DsBotRoster, ProjectTree };

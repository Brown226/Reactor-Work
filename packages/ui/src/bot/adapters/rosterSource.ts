/**
 * [本地定制] Agents 集群的宿主数据层 —— DS-Bot 视图数据源，接 Reactor 的服务。
 *
 * 设计要点（为什么长这样）：
 *
 * 1. **单一事实源是 Reactor 的 ProjectService + ZCodeTaskService**，不是新表。
 *    Agent = 一个 VirtualProject（有名字、roots、置顶），话题 = 该项目下的一个 task。
 *    这样「创建 Agent」就是建项目，「和 Agent 对话」就是选中它名下的会话——
 *    全部复用已有能力，不引入第二份组织状态（AGENTS.md：避免重复状态与多条写入路径）。
 *
 * 2. **人格字段（头像 / 底色 / 角色名）放 localStorage**，因为它们目前不属于
 *    Host 事实，也不需要跨设备同步。等产品形态确认后再考虑升级成 Host 表。
 *
 * 3. **对外形状严格照抄 DS-Bot 的 `state` 端点**（`EMPTY_ROSTER` 的形状），
 *    这样 96 个视图文件一行都不用改。映射发生在本文件，视图只认 DS-Bot 的形状。
 */
import type { VirtualProject } from "@/project-sidebar/contract.js";

/** DS-Bot 的 roster 形状（见 vendor/ds-bot-client/sources.js 的 EMPTY_ROSTER）。 */
export interface DsBotRoster {
  revision: number;
  mainBotId: string | null;
  mainBotIds: string[];
  bots: DsBot[];
  rooms: DsBotRoom[];
  agents: unknown[];
  sections: unknown[];
  exchangeTurns: Record<string, unknown>;
  questions: Record<string, unknown>;
  btwCards: Record<string, unknown>;
  sideChats: Record<string, unknown>;
  learning: Record<string, unknown>;
  secrets: unknown[];
  capabilities: unknown[];
  capabilityStatuses: Record<string, unknown>;
  secretRequests: Record<string, unknown>;
  models: DsBotModel[];
  defaultModel: string | null;
  modelsKey: string | null;
  prefs: Record<string, unknown>;
  byId: Record<string, DsBot>;
  roomsById: Record<string, DsBotRoom>;
  agentsById: Record<string, unknown>;
  agentOf: Record<string, string>;
  ready: boolean;
  /**
   * 审批与成员工作状态（DS-Bot `state` 端点里的 work）。
   *
   * 为什么挂在 roster 上：vendor 的 ApprovalCard / 侧栏等待标记 / approval-notices
   * 都从 `work.approvals` 取数据，而 work 与 state 是同一次读取的两个字段。
   * 早前 botStore 收集完 approvals 却没返回，审批卡片永远不出现。
   */
  work?: {
    bots?: Record<string, unknown>;
    rooms?: Record<string, unknown>;
    approvals?: Array<Record<string, unknown>>;
  };
}

/** DS-Bot 的 Bot 形状里视图真正会读的字段（其余按需补）。 */
export interface DsBotAvatar {
  shape?: string;
  image?: string;
}

export interface DsBot {
  id: string;
  name: string;
  /** 侧栏副标题用的固定描述；和 instructions（给模型的指令）分开。 */
  description?: string;
  role?: string;
  sessionId: string;
  parts: string[];
  createdAt: number;
  pinned?: boolean;
  hidden?: boolean;
  /** 侧栏分组 id；null / 缺省表示不分组。 */
  sectionId?: string | null;
  /** 侧栏手动排序位次（越小越靠前）；缺省按最近活跃时间排序。 */
  order?: number;
  model?: string;
  /** 思考强度（DS-Bot 的 ModelMenu 读它显示当前档位）。 */
  effort?: string | null;
  /** 头像：DS-Bot 的 mark.js 读 `{ shape, image }`，两者都没有时按 id 生成默认角色。 */
  avatar?: DsBotAvatar;
  color?: string;
  instructions?: string;
  /** [本地定制] 自己的工作目录（Bot 设置里的「工作文件夹」）；缺省跟随工作区根。 */
  workDir?: string;
  /** [本地定制] 只在自己的目录工作（仓库不可见）。 */
  isolated?: boolean;
  /**
   * 后台任务（上游 0.3.9 #783 的 `bot.tasks[]`）。
   * Reactor 里一条任务本来就是独立会话，这里由 adapters/botTasks.ts 在读取时投影，
   * 不做第二份存储。没有运行中任务时为空数组。
   */
  tasks?: Array<{
    id: string;
    title: string;
    status: string;
    startedAt?: number;
    updatedAt?: number;
    roomId?: string;
  }>;
}

/**
 * 群待办（DS-Bot 的 GroupTodos / `room.todos`）。
 * Reactor 没有独立的群待办实体，按本地群设置持久化。
 */
export interface DsBotTodo {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
}

/** 群任务板的一条任务（`room.tasks[id]`）。 */
export interface DsBotTask {
  id: string;
  botId: string;
  status: "active" | "review" | "blocked" | "done" | "cancelled";
  goal?: string;
  progress?: number;
  result?: string;
  reason?: string;
  startedAt?: number;
  notes?: Array<{ text: string }>;
}

/** 群协作目标的一个阶段。 */
export interface DsBotGoalStage {
  title?: string;
  acceptance?: string;
  status?: string;
  tasks?: Array<{ botId?: string; task?: string; status?: string }>;
  evidence?: string;
  reworks?: number;
  feedback?: string;
}

/**
 * 群协作目标（`room.goal`，DS-Bot 的 `GoalIsland` 读它）。
 * 真正「多 Agent 调度执行」在 Reactor 侧没有运行时；这里给可用的状态/阶段视图，
 * 写入落到本地群设置，让它能在 UI 上草稿 / 暂停 / 恢复 / 停止。
 */
export interface DsBotGoal {
  id: string;
  status: "drafting" | "active" | "paused" | "complete" | "stopped";
  title?: string;
  brief?: string;
  objective?: string;
  acceptance?: string;
  constraints?: string;
  stages?: DsBotGoalStage[];
  /** 当前阶段索引（goal.js 按数字取 stages[current]）；历史写成了标题字符串，兼容两者。 */
  current?: number | string;
  summary?: string;
  reason?: string;
  idle?: boolean;
  botId?: string;
  bot?: string;
  task?: string;
  tasks?: Array<{ botId?: string; task?: string; status?: string }>;
  size?: string;
}

export interface DsBotRoom {
  id: string;
  name: string;
  sessionId: string;
  ownParts: string[];
  parts: string[];
  createdAt: number;
  pinned?: boolean;
  hidden?: boolean;
  preview?: string;
  /** 群成员（Agent id）。 */
  members?: string[];
  /** 群内发言位 taskId → Agent id，聚合群消息时用来标发言人。 */
  memberSessions?: Record<string, string>;
  /** 群待办（本地持久化）。 */
  todos?: DsBotTodo[];
  /** 群任务板（本地持久化）。 */
  tasks?: Record<string, DsBotTask>;
  /** 群协作目标（本地持久化）。 */
  goal?: DsBotGoal | null;
  /** 群公告（DS-Bot 群设置页会读）。 */
  notice?: string;
  /** 是否已命名（未命名的群显示成员名拼接）。 */
  named?: boolean;
  /** 群主（Agent id）：只有它能在 admin 模式下代表全群发言。 */
  admin?: string | null;
  /** 发言模式：`admin` 只有群主答，`everyone` 成员轮流答。 */
  mode?: string;
  /** 群工作目录（群设置页的文件夹选择）。 */
  workDir?: string;
  /** 群权限预设。 */
  permission?: unknown;
  /** 侧栏分组 id。 */
  sectionId?: string | null;
  /** 侧栏手动排序位次（越小越靠前）；缺省按最近活跃时间排序。 */
  order?: number;
}

export interface DsBotModel {
  ref: string;
  /** 展示名（模型菜单/按钮文案读它）。 */
  name?: string;
  label?: string;
  provider?: string;
  providerName?: string;
  needsKey?: boolean;
  /** 模型类型：text=对话模型；embedding/rerank 等非对话模型不能给专家用。 */
  kind?: string;
}

/** 本地的人格缓存：projectId → 头像/底色/角色名。 */
const PERSONA_KEY = "reactor-bot-persona-v1";

interface Persona {
  avatar?: DsBotAvatar | null;
  color?: string;
  role?: string;
  description?: string;
  instructions?: string;
}

function readPersonas(): Record<string, Persona> {
  if (typeof localStorage === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem(PERSONA_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

function writePersonas(value: Record<string, Persona>): void {
  try {
    localStorage?.setItem(PERSONA_KEY, JSON.stringify(value));
  } catch {
    // 配额满 / 隐私模式：人格退回默认，不影响会话本身。
  }
}

/**
 * 侧栏分组：`[{ id, name }]`。
 *
 * 为什么放本地：Reactor 没有「分组」这个持久化实体（项目树只有 project / task 两层），
 * 而 DS-Bot 的侧栏分组是纯展示组织，不参与任何协议。等产品形态确定再升级成 Host 表，
 * 与 persona 走同一套策略，避免为纯展示引入迁移。
 */
const SECTIONS_KEY = "reactor-bot-sections-v1";

/** Agent 的组织/展示覆盖字段：Reactor 项目本身没有这些列，只能本地叠加。 */
const FLAGS_KEY = "reactor-bot-flags-v1";

export interface BotSection {
  id: string;
  name: string;
}

/** 本地叠加在项目之上的展示字段（不改项目事实）。 */
export interface BotFlags {
  hidden?: boolean;
  sectionId?: string | null;
  /** 侧栏手动排序位次。 */
  order?: number;
  model?: string;
  effort?: string | null;
  /** [本地定制] Bot 自己的工作文件夹；缺省跟随工作区根。 */
  workDir?: string | null;
  /** [本地定制] 只在自己的目录工作：开启后项目 root 收到 workDir，仓库对它不可见。 */
  isolated?: boolean;
}

/**
 * 群的组织/展示覆盖字段。
 *
 * Reactor 的 TaskGroup 只有标题和成员，群公告 / 发言模式 / 群主 / 权限预设
 * 在 DS-Bot 的群设置页里可编辑但没有 Host 列，只能像 persona 一样本地叠加。
 */
export interface RoomFlags {
  notice?: string;
  mode?: string;
  admin?: string | null;
  workDir?: string;
  permission?: unknown;
  sectionId?: string | null;
  /** 侧栏手动排序位次。 */
  order?: number;
  pinned?: boolean;
  hidden?: boolean;
  /**
   * 群成员（Agent id）与群内发言位（taskId → Agent id）。
   *
   * 为什么存在本地：Reactor 的 TaskGroup 只提供「群」这一层组织关系，群的成员
   * 表要求 task 已进入 project tree；而新建 Agent 的空会话要等首条消息才会被
   * CLI 事实收录，建群时 admit 必然报 task-group.created-task-unavailable。
   * 群成员本来就是 DS-Bot 的视图概念，这里按本地群设置持久化，发送时再按成员
   * 的真实会话投递。
   */
  members?: string[];
  memberSessions?: Record<string, string>;
  /** 群待办 / 任务板 / 协作目标，按本地群设置持久化（见 DsBotTodo/DsBotTask/DsBotGoal）。 */
  todos?: DsBotTodo[];
  tasks?: Record<string, DsBotTask>;
  goal?: DsBotGoal | null;
}

const ROOMS_KEY = "reactor-bot-rooms-v1";

function readJson<T>(key: string, fallback: T): T {
  if (typeof localStorage === "undefined") return fallback;
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    /* 配额满 / 隐私模式：组织字段退回默认，不影响会话本身。 */
  }
}

export function readSections(): BotSection[] {
  const rows = readJson<BotSection[]>(SECTIONS_KEY, []);
  return Array.isArray(rows)
    ? rows.filter((row) => row && typeof row.id === "string")
    : [];
}

export function writeSections(sections: BotSection[]): void {
  writeJson(SECTIONS_KEY, sections);
}

export function readFlags(): Record<string, BotFlags> {
  return readJson<Record<string, BotFlags>>(FLAGS_KEY, {});
}

export function writeFlags(value: Record<string, BotFlags>): void {
  writeJson(FLAGS_KEY, value);
}

/** 写单个 Agent 的组织字段（合并，不覆盖其它 Agent）。 */
export function patchFlags(projectId: string, patch: BotFlags): void {
  const all = readFlags();
  writeFlags({ ...all, [projectId]: { ...all[projectId], ...patch } });
}

export function readRooms(): Record<string, RoomFlags> {
  return readJson<Record<string, RoomFlags>>(ROOMS_KEY, {});
}

/** 写单个群的组织字段（合并，不覆盖其它群）。 */
export function patchRoom(roomId: string, patch: RoomFlags): void {
  const all = readRooms();
  writeJson(ROOMS_KEY, { ...all, [roomId]: { ...all[roomId], ...patch } });
}

/** 未设人格时的默认底色（必须是 vendor/characters.js 的 CHARACTER_COLORS 里的值）。 */
const DEFAULT_COLORS = [
  "blue",
  "green",
  "orange",
  "violet",
  "cyan",
  "red",
  "magenta",
  "yellow",
];

function hashOf(id: string): number {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) | 0;
  }
  return Math.abs(hash);
}

/** ProjectTree.tasks 的元素形状（= ZCodeTaskMeta + 组织字段）。 */
export interface RosterTask {
  taskId: string;
  projectId: string | null;
  updatedAt: number;
  pinned: boolean;
  archived: boolean;
  /** 会话标题（后台任务岛显示用）。 */
  title?: string;
  /** 会话创建时间（后台任务岛计时用）。 */
  createdAt?: number;
  /** 最近一次运行的终态；缺省表示未失败。 */
  status?: string;
}

/**
 * 把 Reactor 的项目树 + 任务列表映射成 DS-Bot 的 roster。
 *
 * @param projects 该工作区的虚拟项目（= Agent 花名册）
 * @param tasks    该项目树下的任务（= 话题）
 */
export function buildRoster(params: {
  projects: VirtualProject[];
  tasks: RosterTask[];
  models: DsBotModel[];
  defaultModel: string | null;
  prefs: Record<string, unknown>;
}): DsBotRoster {
  const personas = readPersonas();
  const flagsById = readFlags();
  const sections = readSections();
  const tasksByProject = new Map<string, RosterTask[]>();
  for (const task of params.tasks) {
    const projectId = task.projectId;
    if (!projectId) continue;
    const list = tasksByProject.get(projectId) ?? [];
    list.push(task);
    tasksByProject.set(projectId, list);
  }

  const bots: DsBot[] = params.projects
    .filter((project) => !project.deleted)
    .map((project) => {
      const persona = personas[project.id] ?? {};
      const flags = flagsById[project.id] ?? {};
      const bucket = hashOf(project.id);
      // DS-Bot 的 Bot id 同时是「第一段会话 id」；Reactor 里我们没有这条链，
      // 用项目 id 代替，视图只拿它做索引和选择，不发协议。
      const projectTasks = (tasksByProject.get(project.id) ?? [])
        .slice()
        .sort((left, right) => left.updatedAt - right.updatedAt);
      const parts = projectTasks.map((task) => task.taskId);
      return {
        id: project.id,
        name: project.name,
        description: persona.description ?? "",
        role: persona.role ?? "",
        sessionId: parts.at(-1) ?? project.id,
        parts,
        createdAt: project.createdAt,
        pinned: project.pinned,
        // 模型：用户在 Agent 详情里显式选过就用自己的，否则跟随默认模型。
        model: flags.model ?? params.defaultModel ?? undefined,
        effort: flags.effort ?? null,
        hidden: flags.hidden === true,
        sectionId: flags.sectionId ?? null,
        ...(flags.order !== undefined ? { order: flags.order } : {}),
        // mark.js 读 `{ shape, image }`；空对象时它按 id 生成稳定的默认角色，
        // 不能塞 emoji 字符串（那会被当成没有 shape/image 而静默丢头像）。
        avatar: persona.avatar ?? {},
        color: persona.color ?? DEFAULT_COLORS[bucket % DEFAULT_COLORS.length],
        instructions: persona.instructions ?? "",
        // [本地定制] 每个 Agent 自己的工作目录（Bot 设置里的「工作文件夹」）。
        // 早先这个字段只写不读，选完文件夹等于没生效；现在跟着 roster 出去，
        // 派工时作为 <your_workspace> 下发。
        ...(flags.workDir ? { workDir: flags.workDir } : {}),
        ...(flags.isolated === true ? { isolated: true } : {}),
        // [本地定制] 后台任务投影（上游 0.3.9 #783）：除当前会话外的其它会话。
        // 状态由 roster 的会话状态补齐（见 botStore 的 readState 刷新），
        // 这里只给「有哪些」，不猜「在不在跑」。
        tasks: projectTasks
          .filter((task) => task.taskId !== (parts.at(-1) ?? project.id))
          .map((task) => ({
            id: task.taskId,
            title: task.title?.trim() || task.taskId,
            status: task.status === "failed" ? "failed" : "completed",
            ...(task.updatedAt !== undefined ? { startedAt: task.createdAt ?? task.updatedAt } : {}),
            ...(task.updatedAt !== undefined ? { updatedAt: task.updatedAt } : {}),
          })),
      };
    });

  const byId = Object.fromEntries(bots.map((bot) => [bot.id, bot]));
  // 主 Agent 用用户显式设定，缺失时才退回第一个（上游的 mainBotId 决定「首页」）。
  const preferredMain =
    typeof params.prefs.mainBotId === "string" ? params.prefs.mainBotId : null;
  const mainBotId =
    preferredMain && byId[preferredMain]
      ? preferredMain
      : (bots[0]?.id ?? null);

  return {
    revision: Date.now(),
    mainBotId,
    mainBotIds: mainBotId ? [mainBotId] : [],
    bots,
    rooms: [],
    agents: [],
    sections,
    exchangeTurns: {},
    questions: {},
    btwCards: {},
    sideChats: {},
    learning: {},
    secrets: [],
    capabilities: [],
    capabilityStatuses: {},
    secretRequests: {},
    models: params.models,
    defaultModel: params.defaultModel,
    modelsKey: params.models.map((model) => model.ref).join(","),
    prefs: params.prefs,
    byId,
    roomsById: {},
    agentsById: {},
    agentOf: {},
    ready: true,
  };
}

/** 读取人格缓存（供「编辑 Agent」表单回填）。 */
export function readPersona(projectId: string): Persona {
  return readPersonas()[projectId] ?? {};
}

/** 写回人格缓存（不改项目本身）。 */
export function savePersona(projectId: string, patch: Persona): void {
  const all = readPersonas();
  writePersonas({ ...all, [projectId]: { ...all[projectId], ...patch } });
}

export type { Persona };

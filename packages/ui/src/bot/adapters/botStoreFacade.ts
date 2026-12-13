/**
 * [本地定制] Agents 集群的模块级 store 门面。
 *
 * 为什么单独一个文件：视图层（BotClusterView）在挂载时 register 一份按工作区构造的
 * store，桥接层（botBridge）通过这个门面调用；门面本身不持有业务状态，只是
 * 「当前挂载的 store」这一根指针 + 转发。从 botStore.ts 拆出以守住单文件行数上限。
 */
import type { BotStore } from "./botStore.js";

type FeedListener = (event: string, data: unknown) => void;

/** 供 botBridge 使用的当前 store；由视图在挂载时登记。 */
let current: BotStore | null = null;

function requireStore(): BotStore {
  if (!current) {
    throw Object.assign(new Error("Agents 集群尚未就绪"), {
      code: "bot/not-found",
    });
  }
  return current;
}

export const botStore = {
  register(store: BotStore | null) {
    current = store;
  },
  /** 只释放自己登记的那份，避免旧实例的清理把新实例顶掉（React 严格模式下会重挂）。 */
  release(store: BotStore) {
    if (current === store) current = null;
  },
  readState: (payload?: { models?: string } | null) =>
    requireStore().readState(payload),
  /** 丢掉 roster 缓存，下一次 state 轮询会重读（侧栏的刷新按钮）。 */
  refresh: () => requireStore().invalidate("manual"),
  readChat: (payload: Parameters<BotStore["readChat"]>[0]) =>
    requireStore().readChat(payload),
  send: (payload: Parameters<BotStore["send"]>[0]) =>
    requireStore().send(payload),
  createBot: (payload: Parameters<BotStore["createBot"]>[0]) =>
    requireStore().createBot(payload),
  updateBot: (payload: Parameters<BotStore["updateBot"]>[0]) =>
    requireStore().updateBot(payload),
  deleteBot: (payload: Parameters<BotStore["deleteBot"]>[0]) =>
    requireStore().deleteBot(payload),
  setMain: (payload: Parameters<BotStore["setMain"]>[0]) =>
    requireStore().setMain(payload),
  setPrefs: (payload: Parameters<BotStore["setPrefs"]>[0]) =>
    requireStore().setPrefs(payload),
  createRoom: (
    payload?: { members?: string[]; admin?: string; name?: string } | null,
  ) => requireStore().createRoom(payload ?? null),
  updateRoom: (
    payload?: {
      id?: string;
      patch?: { name?: string; pinned?: boolean };
    } | null,
  ) => requireStore().updateRoom(payload ?? null),
  deleteRoom: (payload?: { id?: string } | null) =>
    requireStore().deleteRoom(payload ?? null),
  saveSection: (payload?: { id?: string; name?: string } | null) =>
    requireStore().saveSection(payload ?? null),
  orderSections: (payload?: { ids?: string[] } | null) =>
    requireStore().orderSections(payload ?? null),
  deleteSection: (payload?: { id?: string } | null) =>
    requireStore().deleteSection(payload ?? null),
  models: () => requireStore().models(),
  providers: () => requireStore().providers(),
  efforts: (payload?: { ref?: string } | null) =>
    requireStore().efforts(payload ?? null),
  folders: () => requireStore().folders(),
  folderList: () => requireStore().folderList(),
  folderPick: () => requireStore().folderPick(),
  schedules: () => requireStore().schedules(),
  scheduleCreate: (payload?: unknown) =>
    requireStore().scheduleCreate((payload ?? null) as never),
  scheduleDelete: (payload?: { id?: string; sessionId?: string } | null) =>
    requireStore().scheduleDelete(payload ?? null),
  memoryView: (payload?: unknown) =>
    requireStore().memoryView((payload ?? null) as { id?: string } | null),
  memoryAsk: (payload?: unknown) =>
    requireStore().memoryAsk((payload ?? null) as { id?: string; text?: string } | null),
  memoryHistory: () => requireStore().memoryHistory(),
  memoryLayer: (payload?: unknown) =>
    requireStore().memoryLayer((payload ?? null) as never),
  memoryMove: (payload?: unknown) =>
    requireStore().memoryMove((payload ?? null) as never),
  memoryPin: (payload?: unknown) =>
    requireStore().memoryPin((payload ?? null) as never),
  memoryForget: (payload?: unknown) =>
    requireStore().memoryForget((payload ?? null) as never),
  memoryRestore: () => requireStore().memoryRestore(),
  memoryTidyUndo: () => requireStore().memoryTidyUndo(),
  // 群协作 / 改动 / 群搜索（spec 第 7 节全量补齐）。
  goalDraft: (payload?: unknown) =>
    requireStore().goalDraft((payload ?? null) as never),
  goalControl: (payload?: unknown) =>
    requireStore().goalControl((payload ?? null) as never),
  taskNote: (payload?: unknown) =>
    requireStore().taskNote((payload ?? null) as never),
  taskCancel: (payload?: unknown) =>
    requireStore().taskCancel((payload ?? null) as never),
  roomTodo: (payload?: unknown) =>
    requireStore().roomTodo((payload ?? null) as never),
  groupSearch: (payload?: unknown) =>
    requireStore().groupSearch((payload ?? null) as never),
  changesCheck: (payload?: unknown) =>
    requireStore().changesCheck((payload ?? null) as never),
  changesSummary: (payload?: unknown) =>
    requireStore().changesSummary((payload ?? null) as never),
  changesDiff: (payload?: unknown) =>
    requireStore().changesDiff((payload ?? null) as never),
  fileText: (payload?: unknown) =>
    requireStore().fileText((payload ?? null) as never),
  exchange: (payload?: unknown) =>
    requireStore().exchange((payload ?? null) as never),
  exchangeText: (payload?: unknown) =>
    requireStore().exchangeText((payload ?? null) as never),
  viewReply: (payload?: unknown) =>
    requireStore().viewReply((payload ?? null) as never),
  learningAnswer: (payload?: unknown) =>
    requireStore().learningAnswer((payload ?? null) as never),
  abandonWork: (payload?: unknown) =>
    requireStore().abandonWork((payload ?? null) as never),
  btwDelete: (payload?: unknown) =>
    requireStore().btwDelete((payload ?? null) as never),
  stopWork: (payload?: { sessionId?: string } | null) =>
    requireStore().stopWork(payload ?? null),
  thinking: () => requireStore().thinking(),
  setFlags: (
    payload?: {
      sessionId?: string;
      flags?: Record<string, unknown>;
    } | null,
  ) => requireStore().setFlags(payload as never),
  reorderItems: (
    payload?: {
      items?: Array<{ id?: string; order?: number }>;
    } | null,
  ) => requireStore().reorderItems(payload ?? null),
  resume: (payload?: { sessionId?: string } | null) =>
    requireStore().resume(payload ?? null),
  botOpenPart: (payload?: { botId?: string; sessionId?: string } | null) =>
    requireStore().botOpenPart(payload ?? null),
  sideNew: (payload?: { sessionId?: string } | null) =>
    requireStore().sideNew(payload ?? null),
  sideAsk: (payload?: { sessionId?: string; text?: string } | null) =>
    requireStore().sideAsk(payload ?? null),
  sideClose: () => requireStore().sideClose(),
  sideCancel: () => requireStore().sideCancel(),
  roomProgress: (payload?: { roomId?: string } | null) =>
    requireStore().roomProgress(payload ?? null),
  teamWorkspace: () => requireStore().teamWorkspace(),
  setTeamWorkspace: (payload?: { path?: string } | null) =>
    requireStore().setTeamWorkspace(payload ?? null),
  approvalAnswer: (payload: Parameters<BotStore["approvalAnswer"]>[0]) =>
    requireStore().approvalAnswer(payload),
  answerQuestion: (payload: Parameters<BotStore["answerQuestion"]>[0]) =>
    requireStore().answerQuestion(payload),
  dismissQuestion: (payload?: { sessionId?: string } | null) =>
    requireStore().dismissQuestion(payload ?? null),
  dismissView: () => requireStore().dismissView(),
  botNewPart: (payload?: { botId?: string } | null) =>
    requireStore().botNewPart(payload ?? null),
  earlier: (payload: Parameters<BotStore["earlier"]>[0]) =>
    requireStore().earlier(payload),
  // [本地定制] 后台任务（上游 0.3.9 #783）
  readTask: (payload?: { botId?: string; taskId?: string; cursor?: string } | null) =>
    requireStore().readTask(payload ?? null),
  sendTask: (payload?: { botId?: string; taskId?: string; text?: string } | null) =>
    requireStore().sendTask(payload ?? null),
  stopTask: (payload?: { botId?: string; taskId?: string } | null) =>
    requireStore().stopTask(payload ?? null),
  avatarLibrary: (payload?: { offset?: number; limit?: number } | null) =>
    requireStore().avatarLibrary(payload ?? null),
  avatarImport: (
    payload?: {
      items?: Array<{ name?: string; image?: string }>;
      dataUrl?: string;
      name?: string;
    } | null,
  ) => requireStore().avatarImport(payload ?? null),
  avatarDelete: (payload?: { id?: string } | null) =>
    requireStore().avatarDelete(payload ?? null),
  duplicateBot: (payload: Parameters<BotStore["duplicateBot"]>[0]) =>
    requireStore().duplicateBot(payload),
  privateRelease: (payload: Parameters<BotStore["privateRelease"]>[0]) =>
    requireStore().privateRelease(payload),
  diagnostics: (payload?: { client?: Record<string, unknown> } | null) =>
    requireStore().diagnostics(payload ?? null),
  diagnosticsLog: () => requireStore().diagnosticsLog(),
  diagnosticsClear: () => requireStore().diagnosticsClear(),
  repoStars: () => requireStore().repoStars(),
  // 这两个端点上游带 payload（botId / 时间范围），Reactor 首版不区分维度，
  // 收下参数但不使用，避免 Parameters<无参方法> 退化成空元组。
  runStats: (_payload?: unknown) => requireStore().runStats(),
  usage: (_payload?: unknown) => requireStore().usage(),
  subscribe(listener: FeedListener) {
    return requireStore().subscribe(listener);
  },
};

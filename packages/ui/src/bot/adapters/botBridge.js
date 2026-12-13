/**
 * [本地定制] DS-Bot 视图 ↔ 睿核智伴的桥接层。
 *
 * 上游 DS-Bot 是 dsh 插件：视图通过 `POST api/bot { endpoint, payload }` 调插件，
 * 通过 `GET api/bot/feed`（SSE）拿实时事件。睿核智伴没有这条 HTTP 路由，也不需要
 * 造一条——视图和宿主都在同一个浏览器进程里，直接派发到本地处理器即可。
 *
 * 这个文件就是上游 `ds-bot/src/client/api.js` 的睿核智伴版本：
 * - `call(endpoint, payload)` → 查表派发，抛错形状与上游一致（带 `code`）。
 * - `openFeed(onEvent)` → 订阅睿核智伴的广播，形状与 SSE 的 (event, data) 一致。
 *
 * 端点覆盖进度记录在 `ENDPOINTS` 的 `implemented` 标记上：未实现的端点返回
 * `bot/unsupported`，视图会把它当可读的拒绝消息展示，不会白屏。
 */
import { botStore } from "./botStore.js";

const REFUSALS = new Set([
  "bot/refused",
  "bot/invalid",
  "bot/read-only",
  "bot/not-found",
]);

export class BotCallError extends Error {
  constructor(message, code = "bot/error") {
    super(message);
    this.name = "BotCallError";
    this.code = code;
  }
  /** 上游用这个判断「消息可以直接给用户看」。 */
  get isRefusal() {
    return REFUSALS.has(this.code);
  }
}

const unsupported = (endpoint) =>
  new BotCallError(`睿核智伴暂未实现 ${endpoint}`, "bot/unsupported");

const refuseLocalAgent = () => {
  throw new BotCallError(
    "睿核智伴暂不支持接入本地命令行 Agent。",
    "bot/refused",
  );
};

/* ------------------------------------------------------------------ *
 * 参数规范化层
 *
 * 为什么需要这一层：`vendor/ds-bot-client/` 是上游视图的原样拷贝，它的
 * `team-actions.js` 按上游 host 的契约发 payload（`{ id, ...patch }`、
 * `{ sessionId, text }`、`{ id, choice }`……）；而 `botStore` 是按睿核智伴的
 * 领域模型写的（`{ botId, patch }`、`{ botId, text }`、`{ id, optionId }`……）。
 * 两者键名不一致时，store 会读到 undefined 并**静默返回 `{ ok: false }`**，
 * 表现为「点了没反应」——发消息、置顶、改名、删 Agent、改设置全部失效。
 *
 * 修在桥接层而不是改 96 个 vendor 文件：上游升级时整目录覆盖即可，适配不会丢。
 * 每个规范化函数都**同时接受两种形状**，所以调用方无论是旧壳还是新视图都不会坏。
 * ------------------------------------------------------------------ */

/** 上游把 bot 的 id 平铺在 `id`；睿核智伴侧统一叫 `botId`。 */
const pickBotId = (payload) => payload?.botId ?? payload?.id;

/** 上游 `set-flags` / `update-bot` / `update-room` 把补丁字段平铺在 payload 顶层。 */
function pickPatch(payload, keys) {
  if (payload?.patch && typeof payload.patch === "object") return payload.patch;
  const patch = {};
  for (const key of keys) {
    if (payload?.[key] !== undefined) patch[key] = payload[key];
  }
  return patch;
}

// 上游 update-bot 同时承载「改名/头像/颜色/角色/说明」和组织字段，
// 模型菜单（model-menu.js:356/360）也走它发平铺的 { id, model } / { id, effort }。
const BOT_PATCH_KEYS = [
  "name",
  "avatar",
  "color",
  "role",
  "instructions",
  "pinned",
  "hidden",
  "sectionId",
  "model",
  "effort",
];
const ROOM_PATCH_KEYS = [
  "name",
  "pinned",
  "notice",
  "mode",
  "admin",
  "members",
  "workDir",
  "permission",
  "sectionId",
  "add",
  "remove",
];
const FLAG_KEYS = [
  "modelSelection",
  "mode",
  "thoughtLevel",
  "pinned",
  "hidden",
  "sectionId",
  "order",
];

/**
 * 上游 `create-bot` / `update-bot` 的 avatar 是 `{ shape, image }`，DS-Bot 的
 * `mark.js:lookOf` 也正好读这两个字段。这里原样保留对象形状，只挑已知键；
 * 早前把它压成字符串，导致 `bot.avatar?.shape` 永远是 undefined——头像静默退回默认角色，
 * 设置页的「Remove photo」也判断不出当前是形状还是照片。
 */
function pickAvatar(avatar) {
  if (avatar === null) return null;
  if (typeof avatar === "string") return avatar ? { image: avatar } : undefined;
  if (avatar && typeof avatar === "object") {
    const next = {};
    if (typeof avatar.shape === "string" && avatar.shape)
      next.shape = avatar.shape;
    if (typeof avatar.image === "string" && avatar.image)
      next.image = avatar.image;
    return next;
  }
  return undefined;
}

const NORMALIZE = {
  send: (payload) => ({
    // 上游 team-actions.js:132 发的是 `{ sessionId: partFor(botId), text }`，
    // 而 store.send 的入参叫 botId（它内部按会话 id 处理）。三种键都认。
    botId: payload?.botId ?? payload?.sessionId ?? payload?.id,
    text: payload?.text,
  }),

  "set-flags": (payload) => ({
    sessionId: payload?.sessionId ?? payload?.botId ?? payload?.id,
    flags: pickPatch(payload, FLAG_KEYS),
  }),

  "reorder-items": (payload) => ({ items: payload?.items ?? [] }),

  "update-bot": (payload) => {
    const patch = pickPatch(payload, BOT_PATCH_KEYS);
    if (patch.avatar !== undefined) patch.avatar = pickAvatar(patch.avatar);
    return { botId: pickBotId(payload), patch };
  },

  "delete-bot": (payload) => ({ botId: pickBotId(payload) }),
  "duplicate-bot": (payload) => ({ botId: pickBotId(payload) }),
  "private-release": (payload) => ({ botId: pickBotId(payload) }),
  "set-main": (payload) => ({
    botId: pickBotId(payload),
    main: payload?.main !== false,
  }),

  "create-bot": (payload) => ({
    name: payload?.name,
    // 上游把角色说明叫 brief，睿核智伴的 create-bot 读 instructions。
    instructions: payload?.instructions ?? payload?.brief,
    role: payload?.role,
    color: payload?.color,
    avatar: pickAvatar(payload?.avatar),
    model: payload?.model,
    effort: payload?.effort,
    sectionId: payload?.sectionId,
  }),

  "create-room": (payload) => ({
    members: payload?.members,
    admin: payload?.admin,
    name: payload?.name,
    // greet 在上游是「建群后自动打个招呼」，睿核智伴没有群内调度，显式丢弃。
    sectionId: payload?.sectionId,
  }),

  "update-room": (payload) => ({
    id: payload?.id,
    patch: pickPatch(payload, ROOM_PATCH_KEYS),
  }),

  "approval-answer": (payload) => ({
    id: payload?.id,
    // 上游成员状态卡片只发 'allow' / 'reject' 两个字面量。
    optionId: payload?.optionId ?? payload?.choice,
  }),

  "set-prefs": (payload) => ({
    // 上游把 prefs 字段平铺在 payload 顶层，睿核智伴侧读 payload.prefs。
    prefs: payload?.prefs ?? payload ?? {},
  }),

  "avatar-import": (payload) => ({
    // 上游一次传一批 `{ name, image }`，睿核智伴的头像库是逐张写入。
    items: payload?.items,
    dataUrl: payload?.dataUrl,
    name: payload?.name,
  }),

  "avatar-library": (payload) => ({
    offset: payload?.offset ?? 0,
    limit: payload?.limit,
  }),

  resume: (payload) => ({ sessionId: payload?.sessionId ?? payload?.botId }),

  "answer-question": (payload) => ({
    sessionId: payload?.sessionId,
    questionId: payload?.questionId,
    answer: payload?.answer,
  }),

  "dismiss-question": (payload) => ({ sessionId: payload?.sessionId }),
  "dismiss-view": (payload) => ({ sessionId: payload?.sessionId }),

  "stop-member-work": (payload) => ({
    sessionId: payload?.sessionId ?? payload?.botId,
    roomId: payload?.roomId,
  }),
  "stop-room-work": (payload) => ({
    sessionId: payload?.sessionId,
    roomId: payload?.roomId,
  }),

  // 上游 `thinking` 问的是「这一回合的思考耗时（ms）」，不是「改思考强度档位」。
  // 语义必须分开：cells.js 每次渲染已结束的气泡都会调它，误写成 setThoughtLevel
  // 会让渲染顺手改掉会话的思考强度。
  thinking: (payload) => ({
    sessionId: payload?.sessionId,
    turn: payload?.turn,
  }),

  "section-save": (payload) => ({
    id: payload?.id,
    name: payload?.name ?? payload?.title,
  }),
  "section-order": (payload) => ({ ids: payload?.ids }),
  "section-delete": (payload) => ({ id: payload?.id }),

  earlier: (payload) => ({
    sessionId: payload?.sessionId,
    cursor: payload?.cursor,
  }),
  chat: (payload) => ({
    botId: payload?.botId ?? payload?.sessionId,
    cursor: payload?.cursor,
  }),

  // 记忆端点：上游 memoryOf(id) 发 { botId } / { roomId }，其余字段（text/scope/
  // topic/pin/to）平铺在 payload 顶层，全部透传给 feature adapter（见 botFeatureGroups）。
  ...Object.fromEntries(
    [
      "memory-view",
      "memory-ask",
      "memory-history",
      "memory-layer",
      "memory-move",
      "memory-pin",
      "memory-forget",
      "memory-restore",
      "memory-tidy-undo",
    ].map((endpoint) => [
      endpoint,
      (payload) => ({
        ...payload,
        id: payload?.botId ?? payload?.roomId ?? payload?.id,
      }),
    ]),
  ),

  "group-search": (payload) => ({
    roomId: payload?.roomId,
    query: payload?.query,
    before: payload?.before,
    offset: payload?.offset,
  }),
  "task-note": (payload) => ({
    roomId: payload?.roomId,
    id: payload?.id,
    text: payload?.text,
  }),
  "task-cancel": (payload) => ({ roomId: payload?.roomId, id: payload?.id }),
  "room-todo": (payload) => ({ ...payload }),
  "changes-diff": (payload) => ({ ...payload }),

  "run-stats": (payload) => ({ botId: pickBotId(payload) }),
  "room-progress": (payload) => ({ roomId: payload?.roomId }),
  "team-workspace": (payload) => ({ path: payload?.path }),
  "file-text": (payload) => ({ file: payload?.file }),
  "btw-delete": (payload) => ({
    sessionId: payload?.sessionId,
    cardId: payload?.cardId,
  }),
  "abandon-work": (payload) => ({ id: payload?.id ?? pickBotId(payload) }),
};

/* ------------------------------------------------------------------ *
 * 端点表
 * ------------------------------------------------------------------ */

const ENDPOINTS = {
  state: () => botStore.readState(),
  chat: (payload) => botStore.readChat(payload),
  send: (payload) => botStore.send(payload),
  "create-bot": (payload) => botStore.createBot(payload),
  "update-bot": (payload) => botStore.updateBot(payload),
  "delete-bot": (payload) => botStore.deleteBot(payload),
  "set-main": (payload) => botStore.setMain(payload),
  "set-prefs": (payload) => botStore.setPrefs(payload),
  "create-room": (payload) => botStore.createRoom(payload),
  "update-room": (payload) => botStore.updateRoom(payload),
  "delete-room": (payload) => botStore.deleteRoom(payload),
  "section-save": (payload) => botStore.saveSection(payload),
  "section-order": (payload) => botStore.orderSections(payload),
  "section-delete": (payload) => botStore.deleteSection(payload),
  models: () => botStore.models(),
  providers: () => botStore.providers(),
  efforts: () => botStore.efforts(),
  "run-stats": (payload) => botStore.runStats(payload),
  usage: (payload) => botStore.usage(payload),
  folders: () => botStore.folders(),
  "folder-list": () => botStore.folderList(),
  "folder-pick": (payload) => botStore.folderPick(payload),
  schedules: () => botStore.schedules(),
  "schedule-create": (payload) => botStore.scheduleCreate(payload),
  "schedule-delete": (payload) => botStore.scheduleDelete(payload),
  diagnostics: (payload) => botStore.diagnostics(payload),
  "diagnostics-log": () => botStore.diagnosticsLog(),
  "diagnostics-clear": () => botStore.diagnosticsClear(),
  "repo-stars": () => botStore.repoStars(),
  // 模型供应商：桌面端经 providerSettingsService 真实读写，Web 降级为可读提示。
  "provider-key": (payload) => botStore.providerKey(payload),
  "provider-add": (payload) => botStore.providerAdd(payload),
  "provider-models": (payload) => botStore.providerModels(payload),
  "provider-remove": (payload) => botStore.providerRemove(payload),
  // Agent（DSH Agent）相关：睿核智伴没有 DSH Agent 概念，只有 Bot。
  "add-agent": () => {
    throw new BotCallError(
      "睿核智伴没有 DSH Agent，请用「新建 Agent」。",
      "bot/refused",
    );
  },
  "remove-agent": () => {
    throw new BotCallError("睿核智伴没有 DSH Agent。", "bot/refused");
  },
  "agent-adopt": () => {
    throw new BotCallError("睿核智伴没有 DSH Agent。", "bot/refused");
  },
  "agent-archive": () => {
    throw new BotCallError("睿核智伴没有 DSH Agent。", "bot/refused");
  },
  "agent-rename": () => {
    throw new BotCallError("睿核智伴没有 DSH Agent。", "bot/refused");
  },
  "agent-session": () => {
    throw new BotCallError("睿核智伴没有 DSH Agent。", "bot/refused");
  },
  // 浏览器控制台（Bot 内嵌浏览器）：桌面端走 platform 的浏览器能力，Web 降级提示。
  "browser-give-back": (payload) => botStore.browserGiveBack(payload),
  "browser-stop": (payload) => botStore.browserStop(payload),
  "browser-takeover": (payload) => botStore.browserTakeover(payload),
  // 宿主更新：桌面端走 IPlatformService，Web 返回可读空态（见 botPlatformGroups.ts）。
  "update-check": (payload) => botStore.updateCheck(payload),
  "update-install": (payload) => botStore.updateInstall(payload),
  // Computer Use 权限 / 截图：桌面端走 CUA 服务 + platform 截图。
  "computer-system-status": (payload) => botStore.computerSystemStatus(payload),
  "computer-permission": (payload) => botStore.computerPermission(payload),
  "computer-shot": (payload) => botStore.computerShot(payload),
  // IM 机器人：桌面端走 botsService（无底层者仍可读降级）。
  "im-add": (payload) => botStore.imAdd(payload),
  "im-update": (payload) => botStore.imUpdate(payload),
  "im-remove": (payload) => botStore.imRemove(payload),
  "im-login-start": (payload) => botStore.imLoginStart(payload),
  "im-login-wait": (payload) => botStore.imLoginWait(payload),
  // 群 Goal：本地群设置持久化（见 botFeatureGroups.ts），不再是 web 拒绝。
  "goal-draft": (payload) => botStore.goalDraft(payload),
  "goal-control": (payload) => botStore.goalControl(payload),
  "bot-capability": () => ({ ok: true }),
  // 群协作 / 改动 / 群搜索（spec 第 7 节全量补齐）。
  "group-search": (payload) => botStore.groupSearch(payload),
  "task-note": (payload) => botStore.taskNote(payload),
  "task-cancel": (payload) => botStore.taskCancel(payload),
  "room-todo": (payload) => botStore.roomTodo(payload),
  "changes-check": (payload) => botStore.changesCheck(payload),
  "changes-summary": (payload) => botStore.changesSummary(payload),
  "changes-diff": (payload) => botStore.changesDiff(payload),
  "memory-view": (payload) => botStore.memoryView(payload),
  "memory-ask": (payload) => botStore.memoryAsk(payload),
  "memory-history": (payload) => botStore.memoryHistory(payload),
  "memory-layer": (payload) => botStore.memoryLayer(payload),
  "memory-move": (payload) => botStore.memoryMove(payload),
  "memory-pin": (payload) => botStore.memoryPin(payload),
  "memory-forget": (payload) => botStore.memoryForget(payload),
  "memory-restore": (payload) => botStore.memoryRestore(payload),
  "memory-tidy-undo": (payload) => botStore.memoryTidyUndo(payload),
  "file-text": (payload) => botStore.fileText(payload),
  exchange: (payload) => botStore.exchange(payload),
  "exchange-text": (payload) => botStore.exchangeText(payload),
  "view-reply": (payload) => botStore.viewReply(payload),
  "learning-answer": (payload) => botStore.learningAnswer(payload),
  "abandon-work": (payload) => botStore.abandonWork(payload),
  "btw-delete": (payload) => botStore.btwDelete(payload),
  "stop-member-work": (payload) => botStore.stopWork(payload),
  "stop-room-work": (payload) => botStore.stopWork(payload),
  thinking: (payload) => botStore.thinking(payload),
  "set-flags": (payload) => botStore.setFlags(payload),
  "reorder-items": (payload) => botStore.reorderItems(payload),
  resume: (payload) => botStore.resume(payload),
  "bot-open-part": (payload) => botStore.botOpenPart(payload),
  "side-new": (payload) => botStore.sideNew(payload),
  "side-ask": (payload) => botStore.sideAsk(payload),
  "side-close": () => botStore.sideClose(),
  "side-cancel": () => botStore.sideCancel(),
  "room-progress": (payload) => botStore.roomProgress(payload),
  "team-workspace": () => botStore.teamWorkspace(),
  "set-flags-team": (payload) => botStore.setTeamWorkspace(payload),
  "approval-answer": (payload) => botStore.approvalAnswer(payload),
  "answer-question": (payload) => botStore.answerQuestion(payload),
  "dismiss-question": (payload) => botStore.dismissQuestion(payload),
  "dismiss-view": (payload) => botStore.dismissView(payload),
  "bot-new-part": (payload) => botStore.botNewPart(payload),
  earlier: (payload) => botStore.earlier(payload),
  "avatar-library": (payload) => botStore.avatarLibrary(payload),
  "avatar-import": (payload) => botStore.avatarImport(payload),
  "avatar-delete": (payload) => botStore.avatarDelete(payload),
  "duplicate-bot": (payload) => botStore.duplicateBot(payload),
  "private-release": (payload) => botStore.privateRelease(payload),
  // [本地定制] 后台任务（上游 0.3.9 #783）：读历史 / 追加消息 / 停止。
  // 三个端点都转发到睿核智伴既有的任务能力，不新建任务存储（见 botTasks.ts）。
  "bot-task-read": (payload) => botStore.readTask(payload),
  "bot-task-send": (payload) => botStore.sendTask(payload),
  "bot-stop-task": (payload) => botStore.stopTask(payload),
  // 本地命令行 Agent（Claude Code 等）：睿核智伴的 Bot 不跑在外部 CLI 上，没有这层宿主。
  // 读给「不可用」的空结果（新建 Bot 表单据此不列本机 CLI），写给明确的拒绝。
  "local-agents": () => ({ available: false, detected: [], custom: [] }),
  "local-agent-refresh": () => ({ available: false, detected: [], custom: [] }),
  "local-agent-add": refuseLocalAgent,
  "local-agent-update": refuseLocalAgent,
  "local-agent-remove": refuseLocalAgent,
  "local-agent-models": refuseLocalAgent,
};

/**
 * 桌面版专属端点：睿核智伴是 Web 宿主，这些能力天然不存在。
 *
 * 为什么要显式列出而不是让它落到 `unsupported`：这些端点里有相当一部分在上游
 * 是被「点击即调」的（停止 Computer use、断开连接器、删除密钥……）。统一抛
 * `bot/unsupported` 的后果是 `undefined is not a function` 之外的另一种崩法——
 * 页面红字。这里给「可读的拒绝」，用户看到的是「该功能在 Web 版不可用」。
 *
 * 分成三组：
 * - 桌面能力（computer / connector / im / mail / local-agent / secret / capability）
 * - 宿主更新（update / dsh-update）
 * - 未接入的次要功能（exchange-text / file-text / view-reply / learning / goal / memory
 *   的写操作）
 */
const WEB_UNAVAILABLE = new Set([
  // Computer use
  "computer-set-enabled",
  "computer-set-level",
  "computer-revoke-app",
  "computer-provider-retry",
  "computer-system-status",
  "computer-permission",
  "computer-stop",
  "computer-takeover",
  "computer-handback",
  "computer-allow-foreground",
  "computer-app-answer",
  "computer-hold-answer",
  "computer-shot",
  "computer-user-active",
  "computer-cursor-wait",
  // Connectors / IM / Mail / Local agents / Secrets / Capabilities
  "connector-add",
  "connector-cancel",
  "connector-client",
  "connector-connect",
  "connector-disconnect",
  "connector-import",
  "connector-import-scan",
  "connector-remove",
  "connector-request-cancel",
  "connector-retry",
  "connector-set",
  "connector-sign-in-code",
  "im-add",
  "im-chat",
  "im-login-start",
  "im-login-wait",
  "im-pair",
  "im-remove",
  "im-retry",
  "im-unpair",
  "im-update",
  "mail-account-add",
  "mail-account-remove",
  "mail-rule-set",
  "mail-send-answer",
  "mail-sign-in-code",
  "secret-allow",
  "secret-cancel",
  "secret-delete",
  "secret-set",
  "secret-update",
  "capability-approve",
  "capability-delete",
  "capability-save",
  "bot-capability",
  // 宿主更新
  "update-check",
  "update-install",
  "dsh-update-install",
  // 尚未接入的次要功能
  "exchange",
  "exchange-text",
  "file-text",
  "view-reply",
  "learning-answer",
  "goal-control",
  "goal-draft",
  "memory-ask",
  "memory-forget",
  "memory-history",
  "memory-layer",
  "memory-move",
  "memory-pin",
  "memory-restore",
  "memory-tidy-undo",
  "memory-view",
  "add-agent",
  "remove-agent",
  "agent-adopt",
  "agent-archive",
  "agent-rename",
  "agent-session",
  "provider-add",
  "provider-key",
  "provider-models",
  "provider-remove",
  "browser-give-back",
  "browser-stop",
  "browser-takeover",
  "btw-delete",
  "abandon-work",
  "goal-draft",
  "room-progress",
]);

/** 友好的不可用提示（上游会把它当 refusals 展示给用户）。 */
const WEB_UNAVAILABLE_MESSAGE = "该功能只在桌面版提供，Web 版暂不可用。";

/** 上游的 call 契约：成功返回值本身，失败抛带 code 的 Error。 */
export async function call(endpoint, payload, signal) {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const handler = ENDPOINTS[endpoint];
  if (!handler) {
    if (WEB_UNAVAILABLE.has(endpoint)) {
      throw new BotCallError(WEB_UNAVAILABLE_MESSAGE, "bot/refused");
    }
    throw unsupported(endpoint);
  }
  try {
    // 先按睿核智伴侧的形状规范化一次：vendor 的 payload 用上游键名，
    // store 用睿核智伴键名，两边不一致会让动作静默失效（见 NORMALIZE 的说明）。
    const normalize = NORMALIZE[endpoint];
    return await handler(
      normalize ? normalize(payload ?? null) : (payload ?? null),
    );
  } catch (error) {
    if (error instanceof BotCallError) throw error;
    throw new BotCallError(
      error instanceof Error ? error.message : String(error),
      error?.code ?? "bot/internal",
    );
  }
}

/* ------------------------------------------------------------------ *
 * 实时事件
 * ------------------------------------------------------------------ */

/**
 * 订阅实时事件。上游的 `openFeed(onEvent)` 返回取消函数，事件名有：
 * `hello`（重连后让视图重新拉取）、`message`（新消息）、`stream`（回复流式片段）、
 * `lost`（断线）。这里把睿核智伴的 store 变更映射成同样的形状。
 */
export function openFeed(onEvent) {
  // 首帧：告诉视图可以按 `hello` 处理，与上游 SSE 的第一条事件一致。
  queueMicrotask(() => onEvent("hello", {}));
  const unsubscribe = botStore.subscribe((event, data) => onEvent(event, data));
  return () => unsubscribe();
}

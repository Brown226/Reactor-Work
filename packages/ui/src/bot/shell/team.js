// The team as the window keeps it: the Bot views' own sources and actions, fed by the
// engine's `state` endpoint and live feed. The views also read a few Session facts that
// DSH keeps for them in the plugin; here the window keeps those as well.
import { useRef, useSyncExternalStore } from "react";
import { call } from "./hostApi.js";
import { workPhrase } from "@/bot/vendor/ds-bot-client/cells.js";
import { language } from "@/bot/vendor/ds-bot-client/i18n.js";
import { toolState } from "@/bot/vendor/ds-bot-client/mark.js";
import {
  noteLeft,
  setUnread,
  sharedMap,
  toggleReaction,
} from "@/bot/vendor/ds-bot-client/shared-map.js";
import { createSource, EMPTY_ROSTER, indexRoster } from "@/bot/vendor/ds-bot-client/sources.js";
import { STORAGE, migrateStorage } from "@/bot/vendor/ds-bot-client/storage.js";
import { teamActions } from "@/bot/vendor/ds-bot-client/team-actions.js";
import { currentPart } from "@/bot/vendor/ds-bot-client/text.js";
import {
  DSH_NARROW,
  readSidebar,
  writeSidebar,
} from "@/bot/vendor/ds-bot-client/frame-layout.js";
// [Reactor 本地定制] 外壳几何观察器（上游在孤儿 index.js 里装，见下方 frame 源的注释）。
import { installFrameWatch } from "@/bot/vendor/ds-bot-client/frame-watch.js";
import { registry } from "@/bot/vendor/ds-bot-client/themes.js";
// [Reactor 本地定制] 空闲轮询节流（上游 0.3.8 #1462）。上游在
// `vendor/ds-bot-client/index.js` 的 `apply(ctx)` 里用它给 roster 轮询退避，
// 但那是 DSH 插件入口、Reactor 零引用，所以必须在这里真正接上。
import { pollDelay } from "@/bot/vendor/ds-bot-client/polling.js";
import { openFeed } from "./hostApi.js";

// Memory news and connector states change without a notice on the feed.
const CATCH_UP_MS = 15_000;
// [Reactor 本地定制] roster 轮询基准间隔：有变化时按它问，连续无变化时由
// `pollDelay` 退避到 `POLL_MAX_MS`（5s）。取 1.5s 与上游一致——同一份轮询还
// 捎带卡片与审批，太长会让它们迟到，太短则空闲窗口一直在序列化 IPC。
const STATE_POLL_MS = 1_500;
const READ_AGAIN = new Set(["hello", "revision", "live"]);
const NO_WORK = { bots: {}, rooms: {}, approvals: [] };

// A selection from a source. The value is kept per snapshot and selector, so React reads
// one value until the source changes.
function useSelect(source, selector) {
  const kept = useRef(null);
  const read = () => {
    const snapshot = source.getSnapshot();
    const last = kept.current;
    if (last?.snapshot === snapshot && last.selector === selector) return last.value;
    const value = selector(snapshot);
    kept.current = {
      snapshot,
      selector,
      value: last && Object.is(last.value, value) ? last.value : value,
    };
    return kept.current.value;
  };
  return useSyncExternalStore(source.subscribe, read);
}

function createBus() {
  const listeners = new Set();
  return {
    on(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(event, data) {
      for (const listener of listeners) listener(event, data);
    },
  };
}

const setChanged = (source, value) => {
  if (JSON.stringify(source.getSnapshot()) !== JSON.stringify(value)) source.set(value);
};

export function createTeam() {
  migrateStorage();
  const unreadStore = sharedMap(STORAGE.unread);
  const reactionStore = sharedMap(STORAGE.reactions);
  // When each conversation was last left; a visit compares new entries against it.
  const seenStore = sharedMap(STORAGE.seen);
  let seenAt = seenStore.read();
  const roster = createSource(EMPTY_ROSTER);
  const ui = createSource({
    details: null,
    view: "details",
    renaming: false,
    tab: null,
    newChat: null,
    exchange: null,
    menu: null,
    voice: null,
    palette: null,
    quote: null,
    settings: null,
    memory: null,
    toast: null,
    signIn: null,
    renameAgent: null,
    unread: unreadStore.read(),
    reactions: reactionStore.read(),
    visits: {},
  });
  const activity = createSource({});
  const work = createSource(NO_WORK);
  const memoryNews = createSource({});
  const live = createSource({});
  const cards = createSource({});
  const turnClock = createSource({});
  const update = createSource({ available: false, phase: "idle" });
  const browserPages = createSource({});
  const browserTabs = createSource({});
  // [Reactor 本地定制] 上游窗口默认宽栏（桌面 Electron）；Reactor 的 Web 主视图
  // 在手机上只有 393px 左右，宽栏会把对话区挤没。按视口初值，并在窗口尺寸变化时
  // 跟随 DSH 自己的窄屏阈值（frame-layout.js 的 DSH_NARROW = 1024）。
  const wideAt = () => (typeof window === "undefined" ? true : window.innerWidth >= DSH_NARROW);
  const layout = createSource({ wide: wideAt() });
  // [Reactor 本地定制] 外壳几何源。
  //
  // 上游在 `vendor/ds-bot-client/index.js` 里 `createSource(frame)` + `installFrameWatch(frame)`
  // 并把它当 `useFrame` 传给侧栏与浮层。那个文件是 DSH 插件入口，Reactor 从不执行，
  // 于是 `useFrame` 缺失、`installFrameWatch` 从未跑过：侧栏拿到的 fallback 里
  // `collapsedWidth` 恒为 0，`chatRoom.setLeft(pushed - 0)` 就把整条侧栏宽度又当额外
  // 位移推一次（`.dsb-frame` 的栅格已经给它留了一列），会话区被二次右推。
  //
  // 这里按上游同样的形状建源并装观察器；`sidebarWidth` 取用户上次拖出的宽度。
  let sidebarSaved = readSidebar();
  const frame = createSource({
    viewport: typeof window === "undefined" ? 0 : window.innerWidth,
    sidebarWidth: sidebarSaved.width,
    collapsedWidth: 0,
    collapsed: false,
  });
  // 侧栏的三档偏好（open / rail / hidden），与 `frame` 一起由侧栏读写。
  const sidebarPref = createSource(sidebarSaved.pref);
  // The Session facts: the list (each one's latest entry and change, and which one fills
  // the main view), the status (running, a reply not yet seen) and what was just sent.
  const sessions = createSource({ ids: [], byId: {} });
  const status = createSource(new Map());
  const sent = createSource({});
  const shown = createSource(null);
  const chat = createBus();

  const editRow = (id, edit) =>
    sessions.set((list) => {
      const row = list.byId[id] ?? { id };
      return {
        ids: list.ids.includes(id) ? list.ids : [...list.ids, id],
        byId: { ...list.byId, [id]: edit(row) },
      };
    });
  const setStatus = (id, patch) =>
    status.set((map) => {
      const entry = map.get(id) ?? {};
      if (Object.entries(patch).every(([key, value]) => (entry[key] ?? false) === value))
        return map;
      return new Map(map).set(id, { ...entry, ...patch });
    });
  const show = (id) => {
    if (shown.getSnapshot() === id) return;
    const before = shown.getSnapshot();
    shown.set(id);
    if (before) editRow(before, (row) => ({ ...row, retainedBy: { mainView: 0 } }));
    editRow(id, (row) => ({ ...row, retainedBy: { mainView: 1 } }));
    setStatus(id, { completionUnread: false });
  };

  let newsKey;
  const noteNews = (next) => {
    const key = JSON.stringify(next);
    if (key === newsKey) return;
    const opening = newsKey === undefined;
    newsKey = key;
    memoryNews.set((state) =>
      Object.fromEntries(
        Object.entries(next).map(([id, entry]) => [
          id,
          state[id]?.at === entry.at ? state[id] : { ...entry, seen: opening ? 0 : Date.now() },
        ]),
      ),
    );
  };
  const seenKey = (id) => roster.getSnapshot().byId?.[id]?.id ?? id;
  const leaveVisits = (ids) => {
    seenAt = seenStore.update((seen) => noteLeft(seen, ids.map(seenKey), Date.now()), seenAt);
  };
  const writeUnread = (id, value) => {
    const unread = unreadStore.update(
      (marks) => setUnread(marks, id, value),
      ui.getSnapshot().unread,
    );
    ui.set((state) =>
      JSON.stringify(state.unread) === JSON.stringify(unread) ? state : { ...state, unread },
    );
  };

  // Reads can overlap (the feed and a finished action); an older answer never wins.
  let pulls = 0;
  let applied = 0;
  const pull = async () => {
    const order = ++pulls;
    const known = roster.getSnapshot();
    const value = await call("state", {
      since: known.revision,
      models: known.modelsKey ?? "",
      locale: language(),
    });
    if (order < applied) return;
    applied = order;
    setChanged(activity, value.activity ?? {});
    setChanged(work, value.work ?? NO_WORK);
    noteNews(value.memoryNews ?? {});
    const current = roster.getSnapshot();
    const changed = {};
    if (
      value.connectors !== undefined &&
      JSON.stringify(value.connectors) !== JSON.stringify(current.connectors ?? [])
    )
      changed.connectors = value.connectors;
    if (
      value.capabilityStatuses !== undefined &&
      JSON.stringify(value.capabilityStatuses) !== JSON.stringify(current.capabilityStatuses ?? {})
    )
      changed.capabilityStatuses = value.capabilityStatuses;
    if (Object.keys(changed).length > 0 && current.ready) roster.set({ ...current, ...changed });
    if (
      value.unchanged ||
      (value.revision === current.revision && value.modelsKey === current.modelsKey)
    )
      return;
    // In a window with no visit record yet, everything already there counts as seen.
    if (Object.keys(seenAt).length === 0)
      leaveVisits([...value.bots, ...value.rooms].map((entry) => entry.id));
    roster.set(indexRoster(value));
  };
  const after = (promise) =>
    promise.then(async (value) => {
      await pull().catch(() => {});
      return value;
    });
  const partFor = (id) => {
    const bot = roster.getSnapshot().byId[id];
    return bot ? currentPart(bot) : id;
  };

  const actions = {
    ...teamActions({
      call,
      after,
      partFor,
      roster,
      ui,
      live,
      cards,
      turnClock,
    }),
    // [Reactor 本地定制] 侧栏的刷新按钮：丢掉 roster 缓存，下一轮 state 轮询重读。
    refreshRoster: async () => {
      await call("refresh");
    },
    // [Reactor 本地定制] 上游 About 页的「应用更新 / DSH 更新 / 检查更新」一组动作。
    // Reactor 是 Web 宿主：没有 Electron 自动更新，也没有「DSH」这个宿主概念
    // （Reactor 自己就是宿主）。所以这里全部给诚实空实现——页面能打开、状态显示
    // 「不可用」，而不是点了没反应或抛 undefined is not a function。
    checkOwnApp: async () => ({ available: false, reason: "web" }),
    installOwnApp: async () => ({ ok: false, reason: "web" }),
    openOwnApp: () => {},
    checkUpdate: async () => ({ available: false }),
    installUpdate: async () => ({ ok: false, reason: "web" }),
    installDshUpdate: async () => ({ ok: false, reason: "web" }),
    openAppUpdates: () => {},
    // [Reactor 本地定制] 记忆面板的一组动作。Reactor 的记忆体系（mnemon）由
    // Harness 统一管理，不在 Bot 视图里提供「按 Bot 增删改」的入口，所以这里给
    // 只读空实现：面板能打开、列表为空、写操作明确拒绝，不会抛 undefined。
    memoryView: async () => ({ entries: [] }),
    memoryAsk: async () => ({ answer: null }),
    memoryHistory: async () => ({ entries: [] }),
    memoryPin: async () => ({ ok: false, reason: "web" }),
    memoryForget: async () => ({ ok: false, reason: "web" }),
    memoryMove: async () => ({ ok: false, reason: "web" }),
    memoryLayer: async () => ({ ok: false, reason: "web" }),
    memoryRestore: async () => ({ ok: false, reason: "web" }),
    memoryTidyUndo: async () => ({ ok: false, reason: "web" }),
    // [Reactor 本地定制] 群聊 Goal。Reactor 侧还没有「多 Agent 一个会话」的运行时，
    // 目标拆解/阶段验收整组不可用；同样给只读空实现，保证面板可开。
    goalDraft: () => {},
    goalControl: async () => ({ ok: false, reason: "web" }),
    composeGoal: () => {},
    closeGoalCompose: () => {},
    toggleGoal: () => {},
    closeGoal: () => {},
    // The full-pane overlays sit above the conversation, so opening one dismisses them.
    openSession: (id) => {
      ui.set((state) =>
        state.newChat || state.exchange || state.menu || state.palette
          ? {
              ...state,
              newChat: null,
              exchange: null,
              menu: null,
              palette: null,
            }
          : state,
      );
      show(partFor(id));
    },
    landOn: (id) => show(partFor(id)),
    // [Reactor 本地定制] 侧栏偏好与几何。上游这几个动作定义在孤儿
    // `vendor/ds-bot-client/index.js` 里，Reactor 从不执行它，于是：
    // - 侧栏顶部的「收起侧边栏」按钮调 `toggleLeftHidden?.()` → 可选链直接跳过，点了没反应；
    // - `useSidebarPref` 缺失，`TeamSidebar` 的 `pref` 恒为 "open"，`frameLayout` 永远算不出 hidden。
    // 这几个动作必须在这里真实现，并且要写回 localStorage（与上游同一份 `STORAGE.sidebar`）。
    toggleSidebar: () => layout.set((state) => ({ ...state, wide: !state.wide })),
    setSidebarPref: (pref) => {
      const next = pref === "rail" || pref === "hidden" ? pref : "open";
      sidebarSaved = {
        ...sidebarSaved,
        pref: next,
        // `shown` 的语义是「处于 hidden 时，把侧栏叫回来该回到哪一档」，只记展开档。
        //
        // Bugfix：早前写成 `next === "hidden" ? {} : { shown: next }`，切到 rail 也会把
        // `shown` 覆盖成 "rail"。于是 rail → 展开时读 `shown` 拿到 "rail"、`pref` 被写回
        // "rail"，界面纹丝不动 —— 表现就是「能收起、再点展不开」（用户实测）。
        // 现在只在切到 open 时更新，rail / hidden 都保留上一次的展开档。
        ...(next === "open" ? { shown: "open" } : {}),
      };
      writeSidebar(sidebarSaved);
      sidebarPref.set(next);
    },
    // 顶部那个按钮：把整列收起，再点时回到收起前的那一档（open / rail）。
    // [Reactor 本地定制] 顶部那个方形图标：在「展开的宽栏」和「图标栏 rail」之间切换。
    //
    // 上游是 open ↔ hidden（hidden 时 `LeftColumn` 整个不渲染，只剩一个游离的
    // `.bt-title-toggle` 做回路）。Reactor 里要的是收成 88px 图标栏——品牌头像、
    // 各个 Agent 的图标、底部 +/设置都还在，随时能点回去，也不会出现「整块消失、
    // 找不到入口」的观感。
    //
    // `hidden` 仍然保留：它是用户拖到最左或显式收起时的结果，frameLayout 会自己算，
    // 只是这个按钮不再主动进那一档。
    toggleLeftHidden: () => {
      ui.set((state) =>
        state.leftDrawer || state.panelYield
          ? { ...state, leftDrawer: false, panelYield: false }
          : state,
      );
      // open（含 drawer）→ rail；rail → 回到上次的展开档。
      const current = sidebarPref.getSnapshot();
      actions.setSidebarPref(current === "rail" ? sidebarSaved.shown : "rail");
    },
    setSidebarWidth: (width) => {
      sidebarSaved = { ...sidebarSaved, width };
      writeSidebar(sidebarSaved);
      frame.set((state) => (state.sidebarWidth === width ? state : { ...state, sidebarWidth: width }));
    },
    setLeftDrawer: (on) =>
      ui.set((state) => (state.leftDrawer === on ? state : { ...state, leftDrawer: on })),
    setPanelYield: (on) =>
      ui.set((state) => (state.panelYield === on ? state : { ...state, panelYield: on })),
    markUnread: (id) => writeUnread(id, true),
    clearUnread: (id) => writeUnread(id, false),
    beginVisit: (id) => {
      // A conversation a Bot started, never opened here, is unread from its start.
      const made = roster.getSnapshot().byId[id] ?? roster.getSnapshot().roomsById[id];
      const seen =
        seenAt[seenKey(id)] ??
        (made?.createdBy && Number.isFinite(made.createdAt) ? made.createdAt : null);
      ui.set((state) => ({
        ...state,
        visits: { ...state.visits, [id]: { seen, entered: Date.now() } },
      }));
    },
    endVisit: (id) => {
      leaveVisits([id]);
      ui.set((state) => {
        if (!(id in (state.visits ?? {}))) return state;
        const visits = { ...state.visits };
        delete visits[id];
        return { ...state, visits };
      });
    },
    toggleReaction: (key, index, emoji) => {
      const reactions = reactionStore.update(
        (saved) => toggleReaction(saved, key, index, emoji),
        ui.getSnapshot().reactions,
      );
      ui.set((state) => ({ ...state, reactions }));
    },
    // The window has no DSH status bar, so the Bot's details show its figures.
    runStats: (botId) => call("run-stats", { botId }),
    // [Reactor 本地定制] 模型 provider 与 API key 由 Reactor 自己的设置页管理，
    // 这里不提供 providers 端点，DS-Bot 的 Models 页会自动隐藏；否则页面会拿到
    // 空 view（available 缺失）并渲染出一排没有文字的模型标签。
    // Nor DSH's settings: model providers and their keys have a Models page here, and a
    // first model choice takes a missing API key itself.
    setProviderKey: (provider, value) => after(call("provider-key", { provider, value })),
    addProvider: (body) => after(call("provider-add", body)),
    providerModels: (body) => call("provider-models", body),
    removeProvider: (provider) => after(call("provider-remove", { provider })),
    // [Reactor 本地定制] 侧栏账号菜单的「Models and API keys」在 Web 宿主没有对应设置页，
    // 模型与 API Key 由 Reactor 自己的「设置 → 模型」管理。保留入口并明确提示，
    // 比隐藏入口更不容易让用户以为模型不可配置。
    openModels: () => {
      actions.reportError(new Error("请在侧栏「设置 → 模型」里管理模型和 API Key。"), "models");
    },
    // [Reactor 本地定制] 侧栏账号菜单的「Automation tasks」调的是 layout.selectPanel，
    // 而 Web 壳的 layout 只有宽窄状态、没有面板选择，点击会抛
    // `ctx.layout.selectPanel is not a function`。映射到设置页的 schedules。
    selectPanel: (id) => actions.openSettings(id),
    // Nothing else draws in the window: no shell panels, right sidebar, "@" menu or voice plugin.
    hasRightSidebar: () => false,
    canReferenceChat: () => false,
    speech: () => undefined,
    voiceSetup: () => null,
    // [Reactor 本地定制] 语音模式（VoiceMode）与「旁问」卡片在上游由 DSH 的
    // 回合事件驱动：closingReply / watchTurns / turnFacts 都读宿主自己的 turn 流。
    // Reactor 没有这条流，给诚实空实现，保证打开语音面板不会崩（面板显示不可用）。
    closingReply: () => undefined,
    watchTurns: () => () => {},
    turnFacts: () => ({ turns: 0, openTurn: null }),
    steerQueued: async () => "noop",
    noteSent: (sessionId) => {
      sent.set((state) => ({
        ...state,
        [sessionId]: [...(state[sessionId] ?? []), { placement: "direct", time: Date.now() }],
      }));
    },
  };

  // Running and the tool at work come with the team's state; the plugin reads them from
  // DSH's Session status and its own tool cells.
  const followWork = () => {
    const bots = work.getSnapshot().bots ?? {};
    for (const bot of roster.getSnapshot().bots) {
      const part = currentPart(bot);
      const doing = bots[bot.id]?.roomId === undefined ? bots[bot.id] : undefined;
      setStatus(part, { running: doing !== undefined });
      actions.noteLive(
        part,
        "tool",
        doing?.tool ? { label: workPhrase(doing), state: toolState(doing.tool) } : null,
      );
    }
  };
  roster.subscribe(followWork);
  work.subscribe(followWork);

  const onFeed = (event, data) => {
    if (event === "message" && data?.sessionId && data.item) {
      const { sessionId, item } = data;
      const text = item.kind === "bot" || item.kind === "user" ? item.text : "";
      editRow(sessionId, (row) => ({
        ...row,
        updatedAt: Math.max(row.updatedAt ?? 0, item.time ?? 0),
        // The sidebar's preview line; turn -1 is never a hidden exchange turn.
        projectionValues: text
          ? {
              turnOutline: [
                {
                  turn: -1,
                  [item.kind === "bot" ? "response" : "prompt"]: text,
                },
              ],
            }
          : row.projectionValues,
      }));
      if (item.kind === "bot" && shown.getSnapshot() !== sessionId)
        setStatus(sessionId, { completionUnread: true });
      if (item.kind === "user")
        sent.set((state) =>
          state[sessionId]?.length ? { ...state, [sessionId]: state[sessionId].slice(1) } : state,
        );
    }
    // While a reply streams in, it stands in for the activity row.
    if (event === "stream" && data?.sessionId)
      actions.noteLive(
        data.sessionId,
        "reply",
        data.phase === undefined && data.text ? { text: true } : null,
      );
    chat.emit(event, data);
  };

  const start = () => {
    let stopped = false;
    // [Reactor 本地定制] roster 轮询 + 空闲退避（上游 0.3.8 #1462）。
    // 为什么需要这个循环：Reactor 的 feed 是本地广播（见 botBridge 的 openFeed），
    // 只有本窗口自己改过东西才会收到 revision/hello。别的窗口或 Agent 侧产生的
    // 审批、卡片、运行状态，没有任何东西会通知这里。上游用 1.5s 轮询兜住这件事，
    // 并在连续无变化时由 pollDelay 退避到 5s，避免空闲窗口一直序列化 IPC。
    let stateTimer = 0;
    let unchanged = 0;
    let signature = null;
    let running = false;
    // 读取进行中又来了 feed 事件时不能丢：置位后在 finally 里立刻补跑一轮。
    let again = false;
    const loop = async () => {
      clearTimeout(stateTimer);
      if (stopped) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        await pull();
        // 变化签名只看 roster 的两张主表：轮询还捎带卡片与审批，
        // 但那些有自己的 source，不该让这里一直按 1.5s 问。
        const snap = roster.getSnapshot();
        const next = snap.ready
          ? JSON.stringify(snap.byId ?? {}) + JSON.stringify(snap.roomsById ?? {})
          : null;
        unchanged = next !== null && next === signature ? unchanged + 1 : 0;
        signature = next;
      } catch (error) {
        if (!stopped) {
          console.warn("[ds-bot] state", error);
          if (!roster.getSnapshot().ready) actions.reportError(error, "state");
        }
      } finally {
        running = false;
      }
      if (stopped) return;
      if (again) {
        again = false;
        void loop();
        return;
      }
      stateTimer = setTimeout(
        loop,
        pollDelay(document.hidden ? 10000 : STATE_POLL_MS, unchanged),
      );
    };
    // feed 上出现需要重读的事件时立刻问一次，不必等下一轮计时器。
    const read = () => void loop();
    void loop();
    const closeFeed = openFeed((event, data) => {
      if (READ_AGAIN.has(event)) read();
      onFeed(event, data);
    });
    // [Reactor 本地定制] 额外轮询当前会话的消息增量。
    // 上游的 feed 是 SSE 推送（message/stream），Reactor 没有把 v4 流式传输接到
    // botBridge，所以回复不会主动到达。这里对 shown 的会话周期性调 chat 端点，
    // 由 botStore 做增量去重后以 message/stream 事件广播（见 readChat 的注释）。
    // 间隔取 CATCH_UP_MS 的一半：流式场景下 15s 太钝，7.5s 接近可用。
    const chatTimer = setInterval(
      () => {
        const id = shown.getSnapshot();
        if (!id) return;
        void call("chat", { botId: id }).catch(() => {});
      },
      Math.max(1000, Math.floor(CATCH_UP_MS / 2)),
    );
    const onPageHide = () => leaveVisits(Object.keys(ui.getSnapshot().visits ?? {}));
    window.addEventListener("pagehide", onPageHide);
    // [Reactor 本地定制] 外壳几何：视口、Reactor 侧栏收起后的轨道宽度、收起标志。
    // 不装这个，侧栏的 `frameSnap.collapsedWidth` 恒为 0，`chatRoom.setLeft()` 会
    // 把整条侧栏宽度当额外位移再推一次（见 frame 源的注释）。
    const stopFrameWatch = installFrameWatch(frame);
    return () => {
      stopped = true;
      closeFeed();
      clearTimeout(stateTimer);
      // [Reactor 本地定制] 上游这里还写了一句 clearInterval(timer)，但本作用域没有
      // 名为 timer 的变量（轮询计时器叫 chatTimer），执行到就会抛 ReferenceError，
      // 后面的 removeEventListener 永远不执行。删掉死代码，只清真实存在的计时器。
      clearInterval(chatTimer);
      window.removeEventListener("pagehide", onPageHide);
      stopFrameWatch();
    };
  };

  const use = (source) => (selector) => useSelect(source, selector);
  const hooks = {
    useRoster: use(roster),
    useUi: use(ui),
    useActivity: use(activity),
    useWork: use(work),
    useMemoryNews: use(memoryNews),
    useLive: use(live),
    useCards: use(cards),
    useTurnClock: use(turnClock),
    useUpdate: use(update),
    useRegistry: use(registry),
    useBrowserPages: use(browserPages),
    useBrowserTabs: use(browserTabs),
    useSessions: use(sessions),
    useSessionStatus: use(status),
    useSessionRetainInfo: (id, selector) => useSelect(sessions, (list) => selector(list.byId[id])),
    useLayout: use(layout),
    // [Reactor 本地定制] 外壳几何（视口 / Reactor 侧栏轨道宽度 / 收起标志）。
    // 上游从孤儿 index.js 传进来，Reactor 侧必须自己提供，否则侧栏与浮层都退回
    // `collapsedWidth: 0` 的 fallback。
    useFrame: use(frame),
    // [Reactor 本地定制] 侧栏三档偏好（open / rail / hidden）。
    // 上游从孤儿 index.js 传入；缺它时 TeamSidebar 的 pref 恒为 "open"，
    // 侧栏上的「收起侧边栏」按钮点了不会算成 hidden。
    useSidebarPref: use(sidebarPref),
    useShown: use(shown),
  };
  // The Session one view shows, as DSH hands it to a view: what was just sent there.
  const sessionHook = (sessionId) => (selector) =>
    useSelect(sent, (state) => selector({ pendingSubmissions: state[sessionId] ?? [] }));
  // [本地定制] E2E 探针：只读暴露 ui / roster 快照，供真实 Electron 的 UI E2E
  // 断言浮层状态（设置台是否打开、任务岛展开的是谁）。只读，不参与业务。
  if (typeof window !== "undefined") {
    window.__zcodeBotTeamE2E = {
      ui: () => ui.getSnapshot(),
      roster: () => roster.getSnapshot(),
      actions,
    };
  }
  return { actions, hooks, sessionHook, chat, start };
}

import { Component, createElement as h, Fragment, useEffect, useMemo, useState } from "react";
import { ErrorToast } from "@/bot/vendor/ds-bot-client/feedback.js";
import { HeaderPill } from "@/bot/vendor/ds-bot-client/header.js";
import { t } from "@/bot/vendor/ds-bot-client/i18n.js";
import { Overlays } from "@/bot/vendor/ds-bot-client/overlays.js";
import { BrandMark, TeamSidebar } from "@/bot/vendor/ds-bot-client/sidebar.js";
import { Chat } from "./chat.js";
import { createTeam } from "./team.js";

// [Reactor 本地定制] 外层的「查看对话详情」按钮通过这个事件直接打开当前会话/群的
// 详情面板。不复用 HeaderPill 的点击：它在「记忆已更新 / away」时会走其它分支。
export const REACTOR_BOT_TOGGLE_DETAILS_EVENT = "reactor-bot-toggle-details";

// [Reactor 本地定制] 不再维护 Bot 自己的一套主题与强调色：直接把 `--bt-*`
// 映射到主程序的 design token（`--color-*`）。主程序切浅色/深色时这些变量
// 自己会变，Bot 视图只负责引用，不会出现「面板一套色、聊天区另一套色」的割裂。
const HOST_THEME_CSS = `html body{
  --bt-ink:var(--color-foreground,#141414);
  --bt-ink-2:color-mix(in srgb,var(--color-foreground,#141414) 62%,transparent);
  --bt-ink-3:color-mix(in srgb,var(--color-foreground,#141414) 38%,transparent);
  --bt-bubble:var(--color-muted,#eeeeee);
  --bt-sidebar:var(--color-background-alt,var(--color-background,#f7f7f7));
  --bt-main:var(--color-background,#fcfcfc);
  --bt-card:var(--color-card,#ffffff);
  --bt-line:color-mix(in srgb,var(--color-foreground,#141414) 9%,transparent);
  --bt-line-2:color-mix(in srgb,var(--color-foreground,#141414) 16%,transparent);
  --bt-hover:color-mix(in srgb,var(--color-foreground,#141414) 8%,transparent);
  --bt-active:color-mix(in srgb,var(--color-foreground,#141414) 13%,transparent);
  --bt-accent:var(--color-primary,#4d6bfe);
  --bt-accent-ink:var(--color-primary-foreground,#ffffff);
  --bt-user:var(--color-primary,#0d0d0d);
  --bt-user-ink:var(--color-primary-foreground,#ffffff);
  --bt-tag-bg:color-mix(in srgb,var(--color-foreground,#141414) 7%,transparent);
  --bt-tag-ink:color-mix(in srgb,var(--color-foreground,#141414) 58%,transparent);
  --bt-glass-bg:color-mix(in srgb,var(--color-card,#ffffff) 82%,transparent);
  --bt-glass-rim:color-mix(in srgb,var(--color-foreground,#141414) 14%,transparent);
  --bt-glass-shadow:0 8px 24px rgba(0,0,0,.14);
  --bt-font:var(--font-sans,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);
  --bt-mono:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
}`;

// The team's theme, as the plugin paints it.
function useTheme(prefs) {
  useEffect(() => {
    const style = document.createElement("style");
    style.dataset.reactorHostTheme = "";
    style.textContent = HOST_THEME_CSS;
    document.head.append(style);
    if (prefs?.motion) document.body.dataset.btMotion = prefs.motion;
    else delete document.body.dataset.btMotion;
    return () => {
      style.remove();
    };
  }, [prefs?.motion]);
}

/**
 * [Reactor 本地定制] 侧栏一级分类：专家 / 团队。
 *
 * 上游 DS-Bot 把 Agent 和群聊混在同一张列表里，用户得先理解「群」是什么；
 * 这里按 Reactor 的产品分层拆成两段——专家只列 Agent，团队只列群。
 * 只在宽侧栏显示：折叠成 rail 时空间装不下页签，列表回到不分类的原样。
 */
const LIST_TABS = [
  { id: "experts", fallback: "Experts" },
  { id: "teams", fallback: "Teams" },
];

function ListTabs({ value, labels, onChange }) {
  return h(
    "div",
    {
      role: "group",
      "aria-label": "Agents",
      style: {
        display: "flex",
        gap: "2px",
        margin: "4px 2px 6px",
        padding: "2px",
        borderRadius: "10px",
        background: "var(--bt-tag-bg)",
        flex: "none",
      },
    },
    LIST_TABS.map((tab) =>
      h(
        "button",
        {
          key: tab.id,
          type: "button",
          "aria-pressed": value === tab.id,
          "data-testid": `agents-tab-${tab.id}`,
          onClick: () => onChange(tab.id),
          style: {
            flex: "1 1 0",
            minWidth: "0",
            height: "28px",
            padding: "0 10px",
            border: "0",
            borderRadius: "8px",
            background: value === tab.id ? "var(--bt-main)" : "transparent",
            boxShadow: value === tab.id ? "inset 0 0 0 1px var(--bt-line)" : "none",
            color: value === tab.id ? "var(--bt-ink)" : "var(--bt-ink-2)",
            font: "inherit",
            fontSize: "12px",
            fontWeight: value === tab.id ? "600" : "500",
            cursor: "pointer",
            transition: "background-color .12s ease, color .12s ease",
          },
        },
        labels?.[tab.id] ?? t(tab.fallback),
      ),
    ),
  );
}

/**
 * [Reactor 本地定制] 侧栏页签下的工具条：创建按钮 + 刷新 + 显示顺序切换。
 *
 * 对齐参考产品：`+ 创建专家` 占满剩余宽度，右边两个 40×40 的方形小按钮。
 * 顺序按钮点开是一个三项菜单：最近对话 / 最近创建 / 最早创建（见 sidebar 的排序）。
 */
function RefreshGlyph() {
  return h(
    "svg",
    {
      width: 16,
      height: 16,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.8,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
    },
    h("path", { d: "M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }),
    h("path", { d: "M3 3v5h5" }),
    h("path", { d: "M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" }),
    h("path", { d: "M16 16h5v5" }),
  );
}

function OrderGlyph() {
  return h(
    "svg",
    {
      width: 16,
      height: 16,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.8,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
    },
    h("path", { d: "m21 16-4 4-4-4" }),
    h("path", { d: "M17 20V4" }),
    h("path", { d: "m3 8 4-4 4 4" }),
    h("path", { d: "M7 4v16" }),
  );
}

function ListToolbar({ testId, label, onCreate, onRefresh, order, onOrder, labels }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (event.target instanceof Element && event.target.closest(".agents-order-wrap")) return;
      setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  const option = (id, fallback) =>
    h(
      "button",
      {
        key: id,
        type: "button",
        className: "agents-order-item",
        "data-active": order === id ? "" : undefined,
        onClick: () => {
          onOrder(id);
          setOpen(false);
        },
      },
      labels?.[fallback] ?? t(fallback),
    );
  return h(
    "div",
    { className: "agents-list-toolbar" },
    h(
      "button",
      { type: "button", className: "agents-create", "data-testid": testId, onClick: onCreate },
      h("span", { "aria-hidden": "true", className: "agents-create-plus" }, "+"),
      label,
    ),
    h(
      "button",
      {
        type: "button",
        className: "agents-tool",
        "aria-label": labels?.refresh ?? t("Refresh"),
        title: labels?.refresh ?? t("Refresh"),
        onClick: onRefresh,
      },
      h(RefreshGlyph),
    ),
    h(
      "div",
      { className: "agents-order-wrap" },
      h(
        "button",
        {
          type: "button",
          className: "agents-tool",
          "aria-label": labels?.order ?? t("Order"),
          title: labels?.order ?? t("Order"),
          "aria-expanded": open,
          onClick: () => setOpen((value) => !value),
        },
        h(OrderGlyph),
      ),
      open
        ? h(
            "div",
            { className: "agents-order-menu", role: "menu" },
            option("recent", "orderRecent"),
            option("created", "orderCreated"),
            option("earliest", "orderEarliest"),
          )
        : null,
    ),
  );
}

/**
 * 团队页签的空态：说明团队是什么、并给一个「创建第一个团队」的直接入口。
 * 文案与 Octop 的团队空态对齐，避免只留一片空白让人以为没加载出来。
 */
function TeamsEmpty({ labels, onClick }) {
  return h(
    "div",
    { style: { padding: "10px 8px 4px", display: "flex", flexDirection: "column", gap: "8px" } },
    h(
      "p",
      { style: { margin: 0, fontSize: "13px", fontWeight: "600", color: "var(--bt-ink)" } },
      labels?.teamsEmptyTitle ?? t("No teams yet"),
    ),
    h(
      "p",
      {
        style: {
          margin: 0,
          fontSize: "12px",
          lineHeight: "1.7",
          color: "var(--bt-ink-3)",
        },
      },
      labels?.teamsEmptyBody ??
        t("Put a few experts in a team so they can work on one thing together."),
    ),
    h(
      "button",
      {
        type: "button",
        "data-testid": "agents-create-first-team",
        onClick,
        style: {
          alignSelf: "flex-start",
          padding: 0,
          border: 0,
          background: "transparent",
          color: "var(--bt-accent)",
          font: "inherit",
          fontSize: "12px",
          fontWeight: "500",
          cursor: "pointer",
        },
      },
      labels?.teamsCreateFirst ?? t("Create the first team"),
    ),
  );
}

// A dialog or panel that fails closes, and the failure shows as a toast; the window stays.
// One that fails again at once stays closed.
class Contain extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
    this.failedAt = 0;
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    this.props.onError(error);
    if (Date.now() - this.failedAt > 1000) this.setState({ failed: false });
    this.failedAt = Date.now();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function App({ labels } = {}) {
  const team = useMemo(createTeam, []);
  useEffect(() => team.start(), [team]);
  const { hooks, actions } = team;
  // 稳定引用：views 每次渲染都新建对象会让下面的侧栏选择器每帧重建，列表跟着抖。
  const views = useMemo(() => ({ ...hooks, actions }), [hooks, actions]);
  const wide = hooks.useLayout((state) => state.wide);
  const shown = hooks.useShown((id) => id);
  const [listTab, setListTab] = useState("experts");
  // 侧栏列表的显示顺序（最近对话 / 最近创建 / 最早创建），由工具条的排序菜单切换。
  const [listOrder, setListOrder] = useState("recent");
  // 侧栏自己的展开档位（open / rail / hidden）。窗口宽不宽不代表侧栏宽不宽：
  // 窄窗口里左栏仍可以是展开的，页签要跟着左栏走，而不是跟着窗口走。
  const sidebarPref = hooks.useSidebarPref((value) => value);
  const listTabsVisible = sidebarPref !== "rail";
  // 团队页签的空态提示要用完整 roster 的群数，不能用过滤后的列表。
  const roomCount = hooks.useRoster((roster) => (roster.rooms ?? []).length);
  // 侧栏列表只拿「当前页签那一类」；其余消费方（会话、详情、浮层）继续用完整 roster。
  // 选择器必须按快照缓存，否则 useSyncExternalStore 每帧拿到新对象会来回重渲染。
  const sidebarViews = useMemo(() => {
    let lastSource = null;
    let lastValue = null;
    const select = (roster) => {
      // rail 模式不改列表：否则团队页签下只剩一条空轨道。
      if (!listTabsVisible) return roster;
      if (lastSource === roster) return lastValue;
      lastSource = roster;
      const base = { ...roster };
      if (listTab === "teams") {
        base.bots = [];
        base.agents = [];
        base.mainBotId = null;
        base.mainBotIds = [];
        // 分组是给 Agent 建的；团队页签只保留被群引用到的分组，避免空分组标题。
        const used = new Set(
          (roster.rooms ?? []).map((room) => room.sectionId).filter(Boolean),
        );
        base.sections = (roster.sections ?? []).filter((section) => used.has(section.id));
      } else {
        base.rooms = [];
      }
      lastValue = base;
      return base;
    };
    // 团队页签的「+」直接进建群流程，不必再在弹层里二选一。
    const sidebarActions =
      listTab === "teams"
        ? {
            ...actions,
            openNewChat: (mode, sectionId) =>
              actions.openNewChat(mode === "new" ? "group" : mode, sectionId),
          }
        : actions;
    return { ...views, actions: sidebarActions, useRoster: () => hooks.useRoster(select) };
  }, [views, hooks, actions, listTab, listTabsVisible]);
  useTheme(hooks.useRoster((value) => value.prefs));
  // [Reactor 本地定制] 外层右上角按钮的详情面板入口。
  useEffect(() => {
    const toggleDetails = () => {
      if (shown) actions.toggleDetails(shown);
    };
    window.addEventListener(REACTOR_BOT_TOGGLE_DETAILS_EVENT, toggleDetails);
    return () =>
      window.removeEventListener(REACTOR_BOT_TOGGLE_DETAILS_EVENT, toggleDetails);
  }, [actions, shown]);
  const closeOverlays = (error) => {
    actions.closeSettings();
    actions.closeMemory();
    actions.closeMenu();
    actions.closePanel();
    actions.closePalette();
    actions.closeVoice();
    actions.closeOverlay();
    actions.reportError(error, "overlay");
  };
  return h(
    "div",
    { className: "dsb-frame", "data-rail": wide ? undefined : "" },
    h(
      "aside",
      { className: "dsb-side" },
      h("div", { className: "dsb-band" }),
      h(
        "div",
        { className: "dsb-side-list" },
        wide
          ? null
          : h(
              "button",
              {
                type: "button",
                className: "dsb-expand",
                "aria-label": t("Expand sidebar"),
                title: t("Expand sidebar"),
                onClick: () => actions.toggleSidebar(),
              },
              h(BrandMark, { size: 22 }),
            ),
        h(TeamSidebar, {
          ...sidebarViews,
          wide,
          listOrder,
          listTabs: listTabsVisible
            ? h(
                Fragment,
                null,
                h(ListTabs, { value: listTab, labels, onChange: setListTab }),
                h(ListToolbar, {
                  testId: `agents-create-${listTab}`,
                  label:
                    listTab === "teams"
                      ? (labels?.createTeam ?? t("Create team"))
                      : (labels?.createExpert ?? t("Create expert")),
                  onCreate: () =>
                    actions.openNewChat(listTab === "teams" ? "group" : "create"),
                  onRefresh: () => actions.refreshRoster?.(),
                  order: listOrder,
                  onOrder: setListOrder,
                  labels,
                }),
                listTab === "teams" && roomCount === 0
                  ? h(TeamsEmpty, {
                      labels,
                      onClick: () => actions.openNewChat("group"),
                    })
                  : null,
              )
            : null,
        }),
      ),
    ),
    // [本地定制] 这里原本有一个 `.dsb-settings` 按钮（头像），但 DS-Bot 侧栏自己的
    // `.bt-leftcol-foot` 已经占了同一位置，两者重叠导致点击实际落在账号菜单上，
    // 设置永远打不开（UI E2E 实测 `ui.settings` 被设置而 DOM 里没有对话框）。
    // DS-Bot 的账号菜单里已有 Settings 入口（sidebar.js 的 AccountLauncher），
    // 删掉这个多余按钮即可。
    // The details panel makes room by giving the shell's `_centerCol` column a right margin.
    h(
      "main",
      { className: "dsb-main dsb_centerCol" },
      h("div", { className: "dsb-band" }),
      shown
        ? h(
            Fragment,
            { key: shown },
            h(
              "div",
              { className: "dsb-head" },
              h(HeaderPill, { ...views, sessionId: shown, useSession: team.sessionHook(shown) }),
            ),
            h(Chat, { sessionId: shown, team }),
          )
        : null,
    ),
    // [本地定制] 不再用 `Contain` 包住 Overlays。原因：`Contain` 一旦捕获到
    // Overlays 内部的任何渲染错误，就会调 `closeOverlays()` 把所有浮层状态清空，
    // 于是「刚打开就被关掉」——设置台永远打不开（UI E2E 实测：`ui.settings` 被
    // 设置、DOM 里却从没有对话框）。
    // 逐浮层的隔离已由 `OverlayBoundary` 承担（overlays.js），它只关掉出错的那一个，
    // 并把错误交给 `actions.reportError` 显示 toast。外层再包一层只会放大伤害。
    h(Overlays, views),
    h(ErrorToast, views),
  );
}

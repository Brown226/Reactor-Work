import { Component, createElement as h, Fragment, useEffect, useMemo } from "react";
import { ErrorToast } from "@/bot/vendor/ds-bot-client/feedback.js";
import { HeaderPill } from "@/bot/vendor/ds-bot-client/header.js";
import { t } from "@/bot/vendor/ds-bot-client/i18n.js";
import { Overlays } from "@/bot/vendor/ds-bot-client/overlays.js";
import { BrandMark, TeamSidebar } from "@/bot/vendor/ds-bot-client/sidebar.js";
import { allThemes, themeCss } from "@/bot/vendor/ds-bot-client/themes.js";
import { Chat } from "./chat.js";
import { createTeam } from "./team.js";

// [Reactor 本地定制] 外层的「查看对话详情」按钮通过这个事件直接打开当前会话/群的
// 详情面板。不复用 HeaderPill 的点击：它在「记忆已更新 / away」时会走其它分支。
export const REACTOR_BOT_TOGGLE_DETAILS_EVENT = "reactor-bot-toggle-details";

// The team's theme and accent, as the plugin paints them.
function useTheme(prefs) {
  useEffect(() => {
    const theme = allThemes()[prefs?.theme] ?? allThemes().deepseek;
    const style = document.createElement("style");
    style.textContent = themeCss(theme, prefs?.accent);
    document.head.append(style);
    if (prefs?.motion) document.body.dataset.btMotion = prefs.motion;
    else delete document.body.dataset.btMotion;
    return () => {
      style.remove();
    };
  }, [prefs?.theme, prefs?.accent, prefs?.motion]);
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

export function App() {
  const team = useMemo(createTeam, []);
  useEffect(() => team.start(), [team]);
  const { hooks, actions } = team;
  const views = { ...hooks, actions };
  const wide = hooks.useLayout((state) => state.wide);
  const shown = hooks.useShown((id) => id);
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
        h(TeamSidebar, { ...views, wide }),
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

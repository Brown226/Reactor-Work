/**
 * [本地定制] 设置台改造 —— 移植自上游 DS-Bot v0.3.10 `src/client/settings-overview.js`
 * + `settings-palette.js` + `settings.js` 的 `NAV_GROUPS`（#2006 / #2028）。
 *
 * 上游把扁平 15 页导航改成 9 个分组（Overview / General / Appearance / Models / Team /
 * Connect / Tools / Usage / About），加 Overview 首页与 ⌘K 搜索面板。
 *
 * Reactor 的差异（见 docs/specs/bot-upstream-absorption.md §3）：
 * - 分组按「本宿主真实可用」裁剪：Connect 只留 MCP 之外的组聊天，Tools 只留
 *   Browser / Computer 中真实可用的项。上游的 Phone / MCP access / DeepSeek services
 *   在 Reactor 没有宿主，不建页（不给用户点进去只能看拒绝的入口）。
 * - Overview 只汇总真实存在的数字（Bot 数、群数、定时任务数、7 日用量），
 *   不伪造「API key 缺失」这类上游专属提示。
 * - ⌘K 搜索覆盖设置页、Bot、群与模型，与上游一致。
 */
import { createElement as h, useEffect, useMemo, useRef, useState } from "react";
// Bugfix：本文件在 adapters/ 下，vendor 模块必须走 ../vendor/ds-bot-client/。
// 早期写成 `./mark.js` 时 tsc 因 ambient 声明通过，但 vite/rolldown 构建会
// UNRESOLVED_IMPORT —— 静态检查发现不了，只有真实构建才暴露。
import { BotAvatar, RoomAvatar } from "../vendor/ds-bot-client/mark.js";
import {
  ChevronRightIcon,
  ClockIcon,
  SearchIcon,
  SlidersIcon,
} from "../vendor/ds-bot-client/icons.js";
import { isLocalRoute } from "../vendor/ds-bot-client/agent-routes.js";
import { t } from "../vendor/ds-bot-client/i18n.js";

/* ------------------------------------------------------------------ *
 * 1. 分组导航
 * ------------------------------------------------------------------ */

/**
 * 分组导航。`pages` 是每组的页 id 与显示名；`hidden` 里的页在 Reactor 不可用，
 * 由调用方传入（settings.js 的 REACTOR_HIDDEN_PAGES）。
 */
export function navGroups(hidden = new Set()) {
  const keep = (id) => !hidden.has(id);
  return (
    [
      { id: "overview", label: "Overview", icon: "overview", pages: [["overview", "Overview"]].filter(([id]) => keep(id)) },
      { id: "general", label: "General", icon: "general", pages: [["general", "General"]].filter(([id]) => keep(id)) },
      {
        id: "appearance",
        label: "Appearance",
        icon: "appearance",
        pages: [["appearance", "Appearance"]].filter(([id]) => keep(id)),
      },
      {
        id: "models",
        label: "Models",
        icon: "models",
        pages: [
          ["models", "Providers"],
          ["bot-models", "Bot models"],
        ].filter(([id]) => keep(id)),
      },
      {
        id: "team",
        label: "Team",
        icon: "bots",
        pages: [
          ["bots", "Bots"],
          ["groups", "Group chats"],
          ["schedules", "Scheduled tasks"],
        ].filter(([id]) => keep(id)),
      },
      {
        id: "connect",
        label: "Connect",
        icon: "connectors",
        pages: [
          ["im", "IM"],
          ["connectors", "Connectors"],
        ].filter(([id]) => keep(id)),
      },
      {
        id: "tools",
        label: "Tools",
        icon: "capabilities",
        pages: [
          ["computer", "Computer use"],
          ["browser", "Browser"],
          ["capabilities", "Capabilities"],
          ["secrets", "Secrets"],
        ].filter(([id]) => keep(id)),
      },
      { id: "usage", label: "Usage", icon: "usage", pages: [["usage", "Usage"]].filter(([id]) => keep(id)) },
      // [本地定制] 不设「关于 Reactor Bot」分组。
      //
      // 上游这个分组装的是 DS-Bot 自身的版本更新、GitHub Star、报 Bug 链接——
      // 那是第三方产品的元信息。Reactor 的 Bot 视图是内置能力，用户在这里看到
      // 「检查更新」「在 GitHub 上点 Star」既无意义也会把人带到别的项目去。
      // Reactor 自己的关于/更新在应用级「设置 → 关于」里。
    ]
      // 一组里一页都没有就不显示：空分组只是噪音。
      .filter((group) => group.pages.length > 0)
  );
}

/** 旧页 id 到新分组的别名，保证深链接不失效（上游 GROUP_ALIASES）。 */
export const GROUP_ALIASES = {
  team: "bots",
  connect: "im",
  tools: "computer",
  guide: "overview",
};

/** 某页属于哪个分组。 */
export function groupOf(groups, page) {
  return groups.find((group) => group.pages.some(([id]) => id === page)) ?? groups[0];
}

/* ------------------------------------------------------------------ *
 * 2. ⌘K 搜索
 * ------------------------------------------------------------------ */

/** 一个设置页是否匹配查询。 */
function pageMatches(page, label, query) {
  return page.toLowerCase().includes(query) || t(label).toLowerCase().includes(query);
}

/**
 * 搜索面板的候选：设置页、Bot、群、模型。
 * 返回 `{ kind, id, label, hint, run }` 的列表，由面板渲染。
 */
export function paletteEntries({ groups, roster, query, actions }) {
  const q = query.trim().toLowerCase();
  const out = [];
  if (q === "") {
    // 空查询给出最常去的几页，而不是一片空白。
    for (const page of ["general", "bots", "groups", "schedules", "usage"]) {
      const group = groups.find((entry) => entry.pages.some(([id]) => id === page));
      const label = group?.pages.find(([id]) => id === page)?.[1];
      if (label) {
        out.push({
          kind: "page",
          id: page,
          label: t(label),
          hint: t(group.label),
          run: () => actions.openSettings(page),
        });
      }
    }
    return out;
  }
  for (const group of groups) {
    for (const [id, label] of group.pages) {
      if (!pageMatches(id, label, q)) continue;
      out.push({
        kind: "page",
        id,
        label: t(label),
        hint: t(group.label),
        run: () => actions.openSettings(id),
      });
    }
  }
  for (const bot of roster.bots ?? []) {
    if (!bot.name?.toLowerCase().includes(q)) continue;
    out.push({
      kind: "bot",
      id: bot.id,
      label: bot.name,
      hint: t("Bot settings"),
      run: () => actions.openSettings("bots", bot.id),
    });
  }
  for (const room of roster.rooms ?? []) {
    if (!room.name?.toLowerCase().includes(q)) continue;
    out.push({
      kind: "room",
      id: room.id,
      label: room.name,
      hint: t("Group settings"),
      run: () => actions.openSettings("groups", room.id),
    });
  }
  for (const model of roster.models ?? []) {
    const name = model.name ?? model.label ?? model.ref;
    if (!name.toLowerCase().includes(q) && !model.ref.toLowerCase().includes(q)) continue;
    out.push({
      kind: "model",
      id: model.ref,
      label: name,
      hint: isLocalRoute(model.ref) ? t("Local agent") : t("Model"),
      run: () => actions.openSettings("models"),
    });
  }
  return out.slice(0, 40);
}

/** 搜索面板。打开时聚焦输入框，Esc 关闭，上下键移动，Enter 执行。 */
export function SettingsPalette({ groups, roster, actions, onClose }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const field = useRef(null);
  const list = useMemo(
    () => paletteEntries({ groups, roster, query, actions }),
    [groups, roster, query, actions],
  );
  useEffect(() => {
    field.current?.focus();
  }, []);
  useEffect(() => {
    setActive(0);
  }, [query]);
  useEffect(() => {
    if (!list[active]) return;
    // 键盘移动时把高亮项滚进视口。
    document
      .querySelector(`[data-palette-index="${active}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active, list]);
  const run = (entry) => {
    if (!entry) return;
    onClose();
    entry.run();
  };
  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => (list.length === 0 ? 0 : (index + 1) % list.length));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => (list.length === 0 ? 0 : (index - 1 + list.length) % list.length));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      run(list[active]);
    }
  };
  return h(
    "div",
    { className: "bt-settings-layer", "data-palette": "" },
    h("div", { className: "bt-scrim", onMouseDown: onClose }),
    h(
      "div",
      {
        className: "bt-palette bt-settings-palette",
        role: "dialog",
        "aria-modal": true,
        "aria-label": t("Search settings"),
        onKeyDown,
      },
      h(
        "div",
        { className: "bt-palette-field" },
        h(SearchIcon),
        h("input", {
          ref: field,
          value: query,
          placeholder: t("Search settings, Bots, groups and models"),
          "aria-label": t("Search settings"),
          onChange: (event) => setQuery(event.target.value),
        }),
      ),
      h(
        "div",
        { className: "bt-palette-list", role: "listbox" },
        list.length === 0
          ? h("div", { className: "bt-palette-empty" }, t("Nothing matched."))
          : list.map((entry, index) =>
              h(
                "button",
                {
                  key: `${entry.kind}:${entry.id}`,
                  type: "button",
                  role: "option",
                  "aria-selected": index === active || undefined,
                  "data-palette-index": index,
                  className: "bt-palette-row",
                  onMouseEnter: () => setActive(index),
                  onMouseDown: (event) => {
                    event.preventDefault();
                    run(entry);
                  },
                },
                entry.kind === "bot"
                  ? h(BotAvatar, { bot: roster.byId?.[entry.id], size: 20 })
                  : entry.kind === "room"
                    ? h(RoomAvatar, { room: roster.roomsById?.[entry.id], size: 20 })
                    : entry.kind === "model"
                      ? h(SlidersIcon)
                      : h(ClockIcon),
                h("span", { className: "bt-palette-label" }, entry.label),
                h("span", { className: "bt-palette-hint" }, entry.hint),
                h(ChevronRightIcon),
              ),
            ),
      ),
    ),
  );
}

/* ------------------------------------------------------------------ *
 * 3. Overview 首页
 * ------------------------------------------------------------------ */

/** 一张概览卡片：标题、一个数字或一行说明、点进去。 */
function OverviewCard({ icon, title, value, hint, onClick }) {
  return h(
    "button",
    { type: "button", className: "bt-ov-card", onClick },
    h("span", { className: "bt-ov-icon", "aria-hidden": true }, icon),
    h("span", { className: "bt-ov-title" }, title),
    h("span", { className: "bt-ov-value" }, value),
    hint ? h("span", { className: "bt-ov-hint" }, hint) : null,
  );
}

/**
 * Overview：团队现状 + 六个分区入口。
 * 数字只取 roster 里真实存在的字段，缺什么就显示「—」而不是编一个。
 */
export function SettingsOverview({ roster, actions }) {
  const bots = roster.bots ?? [];
  const rooms = roster.rooms ?? [];
  const models = roster.models ?? [];
  const scheduled = bots.reduce((sum, bot) => sum + (bot.schedules?.length ?? 0), 0);
  const main = bots.find((bot) => bot.id === roster.mainBotId);
  return h(
    "div",
    { className: "bt-settings-page", "data-page": "overview" },
    h(
      "section",
      { className: "bt-set-section" },
      h("h3", null, t("Team")),
      h(
        "div",
        { className: "bt-ov-grid" },
        h(OverviewCard, {
          icon: h(BotAvatar, { bot: main, size: 22 }),
          title: t("Bots"),
          value: String(bots.length),
          hint: main ? t("Main: {name}", { name: main.name }) : null,
          onClick: () => actions.openSettings("bots"),
        }),
        h(OverviewCard, {
          icon: h(RoomAvatar, { size: 22 }),
          title: t("Group chats"),
          value: String(rooms.length),
          onClick: () => actions.openSettings("groups"),
        }),
        h(OverviewCard, {
          icon: h(ClockIcon),
          title: t("Scheduled tasks"),
          value: String(scheduled),
          onClick: () => actions.openSettings("schedules"),
        }),
        h(OverviewCard, {
          icon: h(SlidersIcon),
          title: t("Models"),
          value: String(models.length),
          hint: roster.defaultModel ?? null,
          onClick: () => actions.openSettings("models"),
        }),
        h(OverviewCard, {
          icon: h(SlidersIcon),
          title: t("Appearance"),
          value: t(roster.prefs?.theme ?? "deepseek"),
          onClick: () => actions.openSettings("general"),
        }),
        h(OverviewCard, {
          icon: h(SearchIcon),
          title: t("Usage"),
          value: t("Open"),
          onClick: () => actions.openSettings("usage"),
        }),
      ),
    ),
    h(
      "section",
      { className: "bt-set-section" },
      h("h3", null, t("Shortcuts")),
      h(
        "div",
        { className: "bt-set-card" },
        h(
          "div",
          { className: "bt-set-row" },
          h(
            "div",
            { className: "bt-set-copy" },
            h("span", null, t("Search settings")),
            h("span", { className: "bt-set-hint" }, t("Find a page, Bot, group or model")),
          ),
          h(
            "button",
            {
              type: "button",
              className: "bt-soft",
              onClick: () => actions.openSettings("search"),
            },
            h("kbd", null, isMac() ? "⌘K" : "Ctrl+K"),
          ),
        ),
      ),
    ),
  );
}

/** 当前平台是否为 macOS（用于显示 ⌘ 还是 Ctrl）。 */
export function isMac() {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
}

/** 页面级的 ⌘K / Ctrl+K 监听；返回注销函数。 */
export function installPaletteShortcut(onOpen) {
  const onKey = (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
    event.preventDefault();
    event.stopPropagation();
    onOpen();
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}

/**
 * [本地定制] `/` 菜单自有命令 —— 移植自上游 DS-Bot v0.3.8 `src/client/command-actions.js`
 * （#810 / #1541）。
 *
 * 上游把 DS Bot 自己的动作注册进 DSH 的 `commandUi`（contributions / decorations），
 * 因为 DSH 的 `/` 源注册表是全局的、无法按 Session 过滤，只能用「追加行 + 装饰」的
 * 方式把 DSH 自己的命令挡掉。Reactor 没有 DSH 的命令注册表，聊天框是纯 textarea，
 * 所以这里直接实现「输入 `/` 弹出本产品自己的命令补全」：
 *
 * - 命令表与 IM 侧 `commandParser` 的词汇一致（`/status` `/new` `/model` `/stop` `/help`
 *   `/workspace` `/mode` `/reply`），避免同一产品两套命令词；
 * - 选中后插入命令模板，用户再补参数；
 * - 纯本地补全，不发端点。
 *
 * 之所以不在 Reactor 侧另造一套「命令执行」：Bot 聊天的命令语义（新建会话、切模型、
 * 停止）都已有对应动作，由 composer 自己的按钮承担；`/` 只是给键盘用户的快捷入口。
 */
import { createElement as h } from "react";
import { t } from "./i18nText.js";
// [本地定制] 上游 0.4.3 的触发器解析（纯函数，见 vendor 里同名的模块头注释）。
import { activeComposerTrigger } from "@/bot/vendor/ds-bot-client/composer-trigger.js";

/**
 * 命令表。`arg` 是插入后的参数占位提示（null 表示无参数）。
 * 顺序与 `commandOrder.ts` 的 `BOT_MENU_COMMAND_ORDER` 对齐：help 在最前，bind 在最后。
 */
export interface SlashCommand {
  name: string;
  arg: string | null;
  label: string;
}

export const BOT_SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "help", arg: null, label: "Show available commands" },
  { name: "status", arg: null, label: "Show this chat's status" },
  { name: "new", arg: null, label: "Start a new session" },
  { name: "workspace", arg: "<path>", label: "Set the working folder" },
  { name: "model", arg: "<model>", label: "Switch the model" },
  { name: "mode", arg: "<mode>", label: "Set the run mode" },
  { name: "thoughtLevel", arg: "<level>", label: "Set the reasoning effort" },
  { name: "reply", arg: "<mode>", label: "Set how replies are delivered" },
  { name: "stop", arg: null, label: "Stop the running work" },
];

/**
 * 当前输入是否处于「刚打出一个 `/` 词」的状态；是则返回前缀。
 *
 * [本地定制] 改用上游 0.4.3 的 `activeComposerTrigger`（见
 * `vendor/ds-bot-client/composer-trigger.js`）。早前这里是自己写的
 * `^\/([a-zA-Z]*)$`，只认纯字母——`/bot-models`、`/v2` 这类带连字符或数字的
 * 命令打一半就掉补全。上游的实现用 `[A-Za-z0-9_-]` 取 token，语义更完整。
 *
 * 保留本函数签名（返回 `string | null`）是为了不动调用方：`matchCommands`
 * 只关心前缀本身。
 */
export function slashPrefix(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const trigger = activeComposerTrigger(text, text.length);
  return trigger?.kind === "command" ? trigger.query.toLowerCase() : null;
}

/** 按前缀过滤命令表。大小写不敏感。 */
export function matchCommands(prefix: string | null): readonly SlashCommand[] {
  if (prefix === null) return [];
  // Bugfix：`slashPrefix` 已转小写，但本函数是导出的；直接传 "STO" 时
  // 早期实现返回空表，补全列表会突然空掉。
  const needle = prefix.toLowerCase();
  if (needle === "") return BOT_SLASH_COMMANDS;
  return BOT_SLASH_COMMANDS.filter((entry) => entry.name.toLowerCase().startsWith(needle));
}

/** 选中一条命令后应插入的文本。 */
export function commandText(entry: SlashCommand): string {
  return entry.arg === null ? `/${entry.name}` : `/${entry.name} `;
}

/** 一条命令的展示名（`/` + 名称，带参数占位）。 */
export function commandLabel(entry: SlashCommand): string {
  return entry.arg === null ? `/${entry.name}` : `/${entry.name} ${entry.arg}`;
}

/** 命令说明的本地化文本。 */
export function commandHint(entry: SlashCommand): string {
  return t(entry.label);
}

/**
 * `/` 命令补全列表。`active` 是当前高亮项下标；键盘上/下由 composer 维护，
 * 这里只负责画。
 */
export function SlashMenu({
  entries,
  active,
  onPick,
  onHover,
}: {
  entries: readonly SlashCommand[];
  active: number;
  onPick: (entry: SlashCommand) => void;
  onHover: (index: number) => void;
}) {
  if (entries.length === 0) return null;
  return h(
    "div",
    {
      className: "dsb-slash-menu",
      role: "listbox",
      "aria-label": t("Commands"),
    },
    entries.map((entry: SlashCommand, index: number) =>
      h(
        "button",
        {
          key: entry.name,
          type: "button",
          role: "option",
          "aria-selected": index === active || undefined,
          className: "dsb-slash-row",
          onMouseEnter: () => onHover(index),
          // mousedown 而不是 click：click 会先让 textarea 失焦、把补全关掉。
          onMouseDown: (event) => {
            event.preventDefault();
            onPick(entry);
          },
        },
        h("span", { className: "dsb-slash-name" }, commandLabel(entry)),
        h("span", { className: "dsb-slash-hint" }, commandHint(entry)),
      ),
    ),
  );
}

/**
 * [本地定制] vendor/ds-bot-client 与 shell 的 ambient 类型声明。
 *
 * DS-Bot 的视图是纯 JS（用 h() 而非 JSX），没有 .d.ts；tsc 不开 allowJs，
 * 否则 composite 项目的 declaration emit 会把 vendor JS 里的全局引用
 * （如 window.SpeechRecognition）泄成 private name 错误（TS9006）。
 *
 * 用 ambient module 声明把它们被 Reactor 消费的具名导出放宽成 any：
 * 真正的形状校验在 adapters/botStore.ts 的 roster 类型上。
 * 上游未来若自带类型，删掉本文件即可。
 */

declare module "@/bot/shell/app.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const App: any;
}

declare module "@/bot/shell/locale.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const createLocale: any;
  // [本地定制] 语言标签归一化（多语言包，上游 0.3.5 #1315）
  export function normalizeLocale(tag: unknown): string;
}

declare module "@/bot/vendor/ds-bot-client/i18n.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const installLocale: any;
}

// [本地定制] 长回复阅读胶囊（上游 0.3.8 #1562）。
// 注意：`ReplyGuide` 组件本身经 `cells.js` 引入，这里的 CSS 由 `BotClusterView` 注册
// （上游写在孤儿 index.js 的 apply(ctx) 里，Reactor 不执行）。
declare module "@/bot/vendor/ds-bot-client/reading.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const READING_CSS: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const ReplyGuide: any;
}

// [本地定制] 离屏 / 空闲动画停帧（上游 0.3.8 #1462）。
// 返回撤销函数；注入参数 `{ doc, win, restMs, now }` 是上游公开的入口，
// E2E 用它把策略挂到夹具文档与假时钟上。
declare module "@/bot/vendor/ds-bot-client/motion-rest.js" {
  export const REST_MS: number;
  export function installMotionRest(options?: {
    doc?: Document;
    win?: Window;
    restMs?: number;
    now?: () => number;
  }): () => void;
}

// [本地定制] 空闲轮询节流（上游 0.3.8 #1462）。
declare module "@/bot/vendor/ds-bot-client/polling.js" {
  export const POLL_MAX_MS: number;
  export function pollDelay(base: number, unchanged: number): number;
  export function needsIdleSample(
    computer: unknown,
    settings: unknown,
  ): boolean;
}

declare module "@/bot/vendor/ds-bot-client/styles.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const installStyles: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const CONVERSATION_CSS: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const SHELL_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/about.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const ABOUT_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/bot-settings.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const BOT_SETTINGS_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/feedback.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const FEEDBACK_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/folder-menu.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const FOLDER_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/group-settings.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const GROUP_SETTINGS_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/member-status.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const MEMBER_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/model-menu.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const MODEL_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/providers-page.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const PROVIDERS_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/schedules.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const SCHEDULE_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/secret-card.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const SECRET_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/sidebar.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const SIDEBAR_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/usage-page.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const USAGE_CSS: any;
}

// [本地定制] 批量改模型页（上游 0.3.9 #1029）
declare module "@/bot/vendor/ds-bot-client/bot-models-page.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const BOT_MODELS_CSS: any;
}

// [本地定制] 后台任务岛（上游 0.3.9 #783）
declare module "@/bot/vendor/ds-bot-client/bot-tasks.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const TASKS_CSS: any;
}

// [本地定制] 新 adapter 用 TS 写，需要 i18n 的 t() 类型
declare module "@/bot/vendor/ds-bot-client/i18n.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const t: any;
}

/**
 * [本地定制] 上游 `index.js` 的 SHELL_SHEETS 在 Reactor 侧整份没有执行过，
 * 这些样式表由 `BotClusterView` 的 `SHEETS` 接手注册。声明放一起，
 * 新增时只改这里。
 */
declare module "@/bot/vendor/ds-bot-client/im-page.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const IM_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/goal.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const GOAL_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/user-message.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const USER_MESSAGE_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/queue-dock.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const QUEUE_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/widget-cell.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const WIDGET_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/changes-card.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const CHANGES_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/task-board.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const TASK_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/handoff-card.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const HANDOFF_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/learning-card.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const LEARNING_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/side-chat.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const SIDE_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/browser-pane.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const BROWSER_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/connectors.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const CONNECTOR_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/connectors-page.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const CONNECTORS_PAGE_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/agent-cards.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const AGENT_CARDS_CSS: any;
}

declare module "@/bot/vendor/ds-bot-client/avatar-library.js" {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const AVATAR_LIBRARY_CSS: any;
}

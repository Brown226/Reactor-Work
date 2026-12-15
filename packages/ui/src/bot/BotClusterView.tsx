/* eslint-disable max-lines -- Bot 集群需要集中编排侧栏/会话/宿主端口与协议事件，后续拆分时再收敛。 */
/**
 * [本地定制] Agents 集群主视图 —— DS-Bot 完整前端的 Reactor 挂载点。
 *
 * 上游 `app/ui/src/main.js` 做四件事；这里在 React 里等价重做：
 * 1. 装载 DS-Bot 自己的 12 份样式表（`installStyles`）
 * 2. 装语言包（`installLocale`）
 * 3. 应用团队的配色与主题（`themeCss` + `body[data-ds-dark-theme]`）
 * 4. 渲染它的 `<App/>`（内含侧栏、聊天、覆盖层）
 *
 * 与上游唯一的差别：它挂到 `#root` 上接管整个窗口，这里挂在 Reactor 主区里，
 * 所以不接管 body 背景、不接管 `#root` 尺寸（那些由 Reactor 的壳决定）。
 */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_LOCALE,
  generateTraceId,
} from "@zcode/shared";
import { useServices } from "@/hooks/useServices.js";
// [本地定制] 消息投影与 per-turn 改动读取（从本文件拆出，见对应 adapter）。
import { toDsBotChatItems } from "@/bot/adapters/botChatItems.js";
import {
  readTurnChanges,
  readTurnFileChangesFromSnapshot,
  type TurnChanges,
  type TurnFileChange,
} from "@/bot/adapters/botTurnChanges.js";
import { createBotWorkspaceRouting } from "@/bot/adapters/botWorkspaceRouting.js";
import { createBotClusterLabels } from "@/bot/adapters/botClusterLabels.js";
import { applyBotModelSelection } from "@/bot/adapters/botModelSelection.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import {
  useOptionalZCodeIntl,
  useZCodeIntl,
  ZCodeIntlProvider,
} from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import {
  App as DsBotApp,
  REACTOR_BOT_TOGGLE_DETAILS_EVENT,
} from "@/bot/shell/app.js";
import { createLocale } from "@/bot/shell/locale.js";
import {
  createBotStore,
  botStore,
  type BotStoreDeps,
} from "@/bot/adapters/botStore.js";
import { bindNotifyPlatform } from "@/bot/adapters/notifyBridge.js";
// 草稿按「工作区 + 会话」存 localStorage（见 adapters/draftKeep.js）
import { registerWorkspaceScope } from "@/bot/adapters/workspaceScope.js";
// [本地定制] 宿主上下文：给 vendor 子树的消息/工具渲染内核注入 workspace 与主题。
import { BotHostProvider } from "@/bot/adapters/botHostContext.js";
import { installLocale } from "@/bot/vendor/ds-bot-client/i18n.js";
// [Reactor 本地定制] 离屏 / 空闲动画停帧（上游 0.3.8 #1462）。
// 为什么必须在这里装：上游把它挂在 `vendor/ds-bot-client/index.js` 的 `apply(ctx)` 里，
// 而那是 DSH 插件入口——Reactor 从不调用该文件（整个 index.js 在 Reactor 侧零引用）。
// 只拷模块不接线等于功能从未生效，这正是 E2E §6.7 抓到的缺陷。
import { installMotionRest } from "@/bot/vendor/ds-bot-client/motion-rest.js";
// [本地定制] 文件引用 chip 的「打开文件」端口（见下方 1b-2 effect）。
import { registerBotFilePort } from "@/bot/adapters/markdownText.js";
import { installStyles } from "@/bot/vendor/ds-bot-client/styles.js";
import { ABOUT_CSS } from "@/bot/vendor/ds-bot-client/about.js";
import { BOT_SETTINGS_CSS } from "@/bot/vendor/ds-bot-client/bot-settings.js";
import { FEEDBACK_CSS } from "@/bot/vendor/ds-bot-client/feedback.js";
import { FOLDER_CSS } from "@/bot/vendor/ds-bot-client/folder-menu.js";
import { GROUP_SETTINGS_CSS } from "@/bot/vendor/ds-bot-client/group-settings.js";
// [Reactor 本地定制] 长回复阅读胶囊的样式（上游 0.3.8 #1562）。上游在孤儿 index.js 里注册。
import { READING_CSS } from "@/bot/vendor/ds-bot-client/reading.js";
// [Reactor 本地定制] 上游 `index.js` 的 SHELL_SHEETS 在 Reactor 侧整份没有执行过，
// 下面这批样式表因此从未注册。它们的组件都被 Reactor 渲染树里的文件引用
// （`cells.js` / `settings.js` / `composer.js` / `header.js` / `overlays.js`），
// 不补就是「组件在、样式全无」——§7.6 第 10 条同一根因。
import { IM_CSS } from "@/bot/vendor/ds-bot-client/im-page.js";
import { GOAL_CSS } from "@/bot/vendor/ds-bot-client/goal.js";
import { USER_MESSAGE_CSS } from "@/bot/vendor/ds-bot-client/user-message.js";
import { QUEUE_CSS } from "@/bot/vendor/ds-bot-client/queue-dock.js";
import { WIDGET_CSS } from "@/bot/vendor/ds-bot-client/widget-cell.js";
import {
  CHANGES_CSS,
} from "@/bot/vendor/ds-bot-client/changes-card.js";
import { TASK_CSS } from "@/bot/vendor/ds-bot-client/task-board.js";
import { HANDOFF_CSS } from "@/bot/vendor/ds-bot-client/handoff-card.js";
import { LEARNING_CSS } from "@/bot/vendor/ds-bot-client/learning-card.js";
import { SIDE_CSS } from "@/bot/vendor/ds-bot-client/side-chat.js";
import { BROWSER_CSS } from "@/bot/vendor/ds-bot-client/browser-pane.js";
import {
  CONNECTOR_CSS,
} from "@/bot/vendor/ds-bot-client/connectors.js";
import {
  CONNECTORS_PAGE_CSS,
} from "@/bot/vendor/ds-bot-client/connectors-page.js";
import { AGENT_CARDS_CSS } from "@/bot/vendor/ds-bot-client/agent-cards.js";
import { AVATAR_LIBRARY_CSS } from "@/bot/vendor/ds-bot-client/avatar-library.js";
// [Reactor 本地定制] 后台任务岛样式（上游 0.3.9 #783）
import { TASKS_CSS } from "@/bot/vendor/ds-bot-client/bot-tasks.js";
import { MEMBER_CSS } from "@/bot/vendor/ds-bot-client/member-status.js";
import { MODEL_CSS } from "@/bot/vendor/ds-bot-client/model-menu.js";
import { SCHEDULE_CSS } from "@/bot/vendor/ds-bot-client/schedules.js";
import { SECRET_CSS } from "@/bot/vendor/ds-bot-client/secret-card.js";
import { SIDEBAR_CSS } from "@/bot/vendor/ds-bot-client/sidebar.js";
import {
  CONVERSATION_CSS,
  SHELL_CSS,
} from "@/bot/vendor/ds-bot-client/styles.js";
import "@/bot/vendor/ds-bot-app.css";

/** 上游 main.js 的样式清单，顺序保持一致（后装的覆盖先装的）。 */
/**
 * 样式清单，**顺序与上游 `index.js` 的 `SHELL_SHEETS` / 会话组一致**（后装的覆盖先装的）。
 *
 * 为什么必须在这里抄一份：上游把这份清单放在 `vendor/ds-bot-client/index.js` 的
 * `apply(ctx)` 里，而那是 DSH 插件入口、Reactor 从不执行它。漏注册的样式表会让
 * 对应组件「渲染出来但没有样式」——静态检查、类型检查、纯函数 E2E 都发现不了。
 * 新增任何 vendor 组件时，先来这里补它的 `*_CSS`。
 */
const SHEETS = [
  ["shell", SHELL_CSS],
  ["sidebar", SIDEBAR_CSS],
  ["secrets", SECRET_CSS + CONNECTOR_CSS + CONNECTORS_PAGE_CSS],
  ["learning", LEARNING_CSS],
  // [Reactor 本地定制] 批量改模型页已移除，只保留模型菜单/文件夹等通用样式。
  [
    "models",
    MODEL_CSS +
      FOLDER_CSS +
      BOT_SETTINGS_CSS +
      AGENT_CARDS_CSS +
      GROUP_SETTINGS_CSS +
      AVATAR_LIBRARY_CSS,
  ],
  ["schedules", SCHEDULE_CSS],
  ["feedback", FEEDBACK_CSS],
  ["about", ABOUT_CSS],
  ["members", MEMBER_CSS],
  ["im", IM_CSS],
  ["goal", GOAL_CSS],
  ["user-messages", USER_MESSAGE_CSS],
  ["widgets", WIDGET_CSS],
  // [Reactor 本地定制] 长回复阅读胶囊（上游 0.3.8 #1562）
  ["reading", READING_CSS],
  ["changes", CHANGES_CSS],
  ["tasks", TASK_CSS],
  ["handoff", HANDOFF_CSS],
  ["side", SIDE_CSS],
  ["browser", BROWSER_CSS],
  // [Reactor 本地定制] 后台任务岛（上游 0.3.9 #783）
  ["bot-tasks", TASKS_CSS],
  // 会话本身与输入框排队条：上游把它们归在「会话组」，在所有 shell 表之后装。
  ["conversation", CONVERSATION_CSS],
  ["queue", QUEUE_CSS],
];

/**
 * 已注入到 `document.head` 的样式表 tag。
 *
 * 为什么放在模块作用域而不是组件里：集群视图每次进出都会重新挂载，组件内的
 * `useRef` 随之重置，于是每进一次就再叠一份全部样式表。样式是纯文本、与实例
 * 无关，按 tag 记一次即可；这里也不做卸载——样式表在整窗口生命周期内都有效。
 */
const installedSheets = new Set<string>();

/**
 * 主 Bot 管 Agent 的请求只在这个窗口内还值得执行。
 *
 * 与工具侧的超时同源（`BOT_ADMIN_TIMEOUT_MS = 60_000`，见 core/tool/handlers/bot-admin.ts）：
 * 超过它，请求对应的工具早已按失败收尾，再建一个 Agent 就纯属多余产物。
 */
const BOT_ADMIN_FRESH_MS = 60_000;

/**
 * Agents 集群的挂载边界。
 *
 * 为什么这里要自带一层 `ZCodeIntlProvider`：集群是整棵第三方前端子树，它的
 * 侧栏、覆盖层、对话框会把 DOM portal 到 `document.body`。主视图在
 * `workspaceMainView === "bot"` 分支里会被反复卸载/重挂，而父层 Provider 在同一
 * commit 里可能尚未就位（桌面端入口会在同一个 root 上先后渲染两次不同 Provider
 * 实例，见 `packages/desktop/src/renderer/src/main.tsx` 的 initializeBusinessRoot）。
 * 一旦本组件读不到 IntlContext，`useZCodeIntl` 会抛错把整页打成根级错误边界 ——
 * 表现为「进过集群、返回、再进必崩」。这里做两件事兜住：
 *   1. 父层有上下文就沿用（不重建 Provider，避免语言状态分裂）；
 *   2. 父层没有就自带一份 Provider，保证子树永远能拿到 locale。
 */
function BotClusterViewImpl(props: {
  workspacePath: string;
  workspaceIdentity?: string;
  /**
   * 是否运行在桌面端。平台判断的唯一来源：IPlatformService 无 isDesktop 字段，
   * Web 桩也实现 executeDesktopCommand（no-op），只能靠注入的 prop 分流。
   */
  isDesktop?: boolean;
  /**
   * 打开文件（消息里 `dsb-file://` 引用 chip 的点击端口）。
   * 由外层注入 Reactor 的代码查看器；不传时 chip 仍渲染但不响应点击。
   */
  onOpenFile?: (target: { path: string; line?: number; isDir?: boolean }) => void;
}) {
  const parentIntl = useOptionalZCodeIntl();
  // 父层缺上下文时，用宿主 locale 偏好兜底；缺失时退回默认语言，而不是抛错。
  const fallbackLocale =
    parentIntl?.locale ?? parentIntl?.localePreference ?? DEFAULT_LOCALE;
  if (parentIntl) return <BotClusterMain {...props} />;
  return (
    <ZCodeIntlProvider
      initialLocale={
        fallbackLocale === "system" ? DEFAULT_LOCALE : fallbackLocale
      }
    >
      <BotClusterMain {...props} />
    </ZCodeIntlProvider>
  );
}

// Reactor 侧栏开合会重渲染 WorkspaceShellLayout；BotClusterView 的 props 没变时
// 不应重建整棵 DS-Bot 树（聊天、侧栏、消息 DOM）。memo 掉它，配合外层稳定的
// onOpenFile，切换侧栏只跑侧栏自己的 transform 动画。
export const BotClusterView = memo(BotClusterViewImpl);

function BotClusterMain({
  workspacePath,
  workspaceIdentity,
  isDesktop = false,
  onOpenFile,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 是否运行在桌面端（见 BotClusterView 的说明）。 */
  isDesktop?: boolean;
  /** 打开文件（见 BotClusterView 的说明）。 */
  onOpenFile?: (target: { path: string; line?: number; isDir?: boolean }) => void;
}) {
  const services = useServices();
  // [本地定制] 桌面端才能调用的原生能力（更新/CUA/截图/浏览器/供应商/IM）。
  // 用 useOptionalPlatform 而非 usePlatform：集群可能挂在还没装 Provider 的 root 上，
  // 拿不到平台时按 Web 降级，不能让整页崩。
  const platform = useOptionalPlatform();
  // [Reactor 本地定制] 把当前平台注入通知桥：vendor 的 NotificationWatcher 在子组件
  // effect 里就会读桥，渲染期同步绑定，保证首帧的通知点击订阅指向正确平台。
  bindNotifyPlatform(platform);
  const { locale } = useZCodeIntl();
  const [isDark, setIsDark] = useState(false);
  // 宿主 Registry 的首选模型（`provider/model`）。由 listProviders 读取时写入，
  // 供同步端口 defaultModel() 使用；不放进 store 状态，避免多一份事实源。
  const preferredModel = useRef<string | null>(null);
  // [本地定制] per-turn 改动摘要缓存。`readChat` 每 7.5s 轮询一次，不能每次拉完整快照；
  // 用「消息数 + 最后一条 messageId + 完成时间」做签名，没变就复用。按 taskId 分开存。
  const turnChangesCache = useRef(
    new Map<string, { signature: string; data: TurnChanges | undefined }>(),
  );
  // [本地定制] 按轮次读文件快照的缓存（改动审查端点用）。
  // key = `${taskId}:${turnIndex}`；一轮的文件快照不会随着后续轮次变化，
  // 所以可以永久缓存到集群视图卸载。避免用户每次点卡片都重新拉完整 snapshot。
  const turnFileCache = useRef(
    new Map<string, { files: TurnFileChange[] }>(),
  );
  // 模型 → 思考档位。Host 的 createTask 要求「需要思考档位的模型」必须显式带档位，
  // 否则首条消息会报 `Reasoning level is required`；DS-Bot 的模型菜单只保存
  // provider/model（effort 单独存），所以这里保留一份 Registry 声明用于补默认档。
  const modelReasoning = useRef(
    new Map<
      string,
      { efforts: Array<{ id: string; name: string }>; defaultEffort?: string }
    >(),
  );

  /** 记住 Registry 每个模型声明的思考档位，供创建会话时补默认 reasoningLevel。 */
  const rememberModelReasoning = (
    providers: ReadonlyArray<{
      providerId: string;
      models: ReadonlyArray<{ modelId: string; config?: unknown }>;
    }>,
  ) => {
    const next = new Map<
      string,
      { efforts: Array<{ id: string; name: string }>; defaultEffort?: string }
    >();
    for (const provider of providers) {
      for (const model of provider.models) {
        const reasoning = reasoningOf(model);
        if (reasoning)
          next.set(`${provider.providerId}/${model.modelId}`, reasoning);
      }
    }
    modelReasoning.current = next;
  };

  /** 把 DS-Bot 的 model ref（+ 可选 effort）解析成带 reasoningLevel 的 ModelSelection。 */
  const resolveModelSelection = (
    model: string | null | undefined,
    effort?: string | null,
  ) => {
    const parsed = parseModelSelection(model);
    if (!parsed) return undefined;
    const key = `${parsed.providerId}/${parsed.modelId}`;
    const level =
      (effort ?? "").trim() ||
      modelReasoning.current.get(key)?.defaultEffort ||
      undefined;
    return level ? { ...parsed, options: { reasoningLevel: level } } : parsed;
  };

  // 1) 样式 + 语言：全局只装一次，重复安装会堆叠 <style>。
  //    守卫必须放在**模块作用域**：集群视图每次进出都会重新挂载，组件内的 useRef
  //    会随之重置，于是每进一次就再叠 24 份样式表（进出十次就是 240 个 <style>，
  //    每次样式重算都要过一遍）。样式本身是纯文本、与实例无关，按 tag 记住即可。
  useEffect(() => {
    installLocale(createLocale(locale));
    document.documentElement.lang = locale;
    for (const [tag, text] of SHEETS) {
      if (installedSheets.has(tag)) continue;
      installedSheets.add(tag);
      installStyles(text, tag);
    }
  }, [locale]);

  // 1b) 离屏 / 空闲动画停帧。与上面的样式不同，这里必须**可撤销**：
  //     停帧是文档级行为（全局 IntersectionObserver + 输入监听），离开集群视图后
  //     要把它摘掉，否则 Reactor 主界面自己的动画也会被它按住。
  //     放在本视图而不是 shell：它只该管 DS-Bot 渲染出来的那些无限循环动画。
  useEffect(() => installMotionRest(), []);

  // 1b-2) 文件引用端口。消息里的 `src/foo.ts:12` 由 `remarkFileReferences` 转成
  //       `dsb-file://` 链接、渲染成可点击 chip；点击落到 Reactor 右侧的代码查看器。
  //       用模块级注册表而不是 React context：`MarkdownText` 在 vendor 的渲染树深处，
  //       穿过整棵 DS-Bot 组件传 prop 会把第三方代码全污染一遍。
  useEffect(() => {
    if (!onOpenFile) return undefined;
    return registerBotFilePort({ openFile: onOpenFile });
  }, [onOpenFile]);

  // 1c) 把侧栏与集群盒子的几何同步给样式层。
  //
  // 两个值，各修一个真实缺陷：
  // - `--reactor-bot-side-w`：`.dsb-frame` 的栅格第一列宽度。侧栏可拖（264–420 / rail 88），
  //   栅格写死任何一个值都会在侧栏边缘留出空带。
  // - `--reactor-bot-box-*`：`.bt-leftcol` 是 `createPortal(..., document.body)` 的，
  //   上游给它 `position:fixed`（钉窗口左上角）。放进 Reactor 主区后它会压在 Reactor
  //   自己的窗口顶栏之上。这里量出集群盒子的实际位置写进变量，让样式层把它贴回来。
  const clusterRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = clusterRef.current;
    if (!root) return;
    // 标记「当前在 Bot 视图」：`.bt-leftcol` / `.bt-title-toggle` 都 portal 到 body，
    // `.bot-cluster` 的后代选择器够不到它们，样式层只能靠 html 上的标记限定作用域。
    // 挂载期间写入，卸载时摘掉（否则会误伤 Reactor 其它视图）。
    const html = document.documentElement;
    html.setAttribute("data-reactor-bot-view", "");
    // 右上角的自绘窗口按钮会浮在集群上方；右侧详情面板 portal 到 body，必须
    // 单独向下让出这条 caption 高度，否则面板顶排按钮会和窗控叠在一起。
    // 只在 Windows/Linux 生效：macOS 的窗控在左上角，不需要这条让位。
    if (
      html.classList.contains("platform-windows-desktop") ||
      html.classList.contains("platform-linux-desktop")
    ) {
      html.setAttribute("data-reactor-window-chrome", "");
    }
    const sync = () => {
      // 侧栏 portal 到 body，所以从 document 里找，不在 root 子树内。
      const side = document.querySelector<HTMLElement>(".bt-leftcol");
      // Bugfix：收起时上游不是隐藏节点，而是**整个不渲染** `LeftColumn`
      // （sidebar.js: `shown === "hidden" ? null : h(LeftColumn, ...)`），节点直接消失。
      // 早前这里写成 `if (side) { ... }`，节点不在时整段跳过，`--reactor-bot-side-w`
      // 就停在收起前的 420px，`.dsb-frame` 的栅格第一列照样占着 420px ——
      // 会话区被推到 x=427，左边留一条 420px 的空白死带。
      // 节点不存在 = 侧栏可见宽度为 0，必须显式写 0。
      const hidden =
        !side || side.getAttribute("data-left") === "hidden";
      const width = hidden ? 0 : Math.round(side.getBoundingClientRect().width);
      root.style.setProperty("--reactor-bot-side-w", `${width}px`);
      const box = root.getBoundingClientRect();
      root.style.setProperty("--reactor-bot-box-left", `${Math.round(box.left)}px`);
      root.style.setProperty("--reactor-bot-box-top", `${Math.round(box.top)}px`);
      root.style.setProperty("--reactor-bot-box-height", `${Math.round(box.height)}px`);
      // `.bt-leftcol` 是 `body` 的直接子节点，CSS 变量必须写在 html 上它才继承得到
      // （写在 .bot-cluster 上只有集群子树能读到）。离开集群时由 cleanup 清掉。
      html.style.setProperty("--reactor-bot-box-left", `${Math.round(box.left)}px`);
      html.style.setProperty("--reactor-bot-box-top", `${Math.round(box.top)}px`);
      html.style.setProperty("--reactor-bot-box-height", `${Math.round(box.height)}px`);
      // 顶栏浮层（DesktopTopOverlay）也挂在集群外面，它要靠这个变量把返回/前进
      // 右移到 Bot 侧栏右侧，不压在 Bot 左栏上。
      html.style.setProperty("--reactor-bot-side-w", `${width}px`);
    };
    sync();
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(sync) : null;
    observer?.observe(root);
    const observed = new Set<Element>();
    const watch = (node: Element | null) => {
      if (!node || observed.has(node)) return;
      observed.add(node);
      observer?.observe(node);
    };
    watch(document.querySelector(".bt-leftcol"));
    // 侧栏在 rail / open 之间切换时会换节点（React 重挂），重新观察一次。
    const mutations =
      typeof MutationObserver === "function"
        ? new MutationObserver(() => {
            watch(document.querySelector(".bt-leftcol"));
            sync();
          })
        : null;
    mutations?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      // 侧栏收起/展开只改这一个属性（`data-left`），不必监听全部属性变化。
      attributeFilter: ["data-left"],
    });
    // 窗口尺寸变化与集群盒子移动（Reactor 侧栏动画）都要重算。
    window.addEventListener("resize", sync);
    return () => {
      observer?.disconnect();
      mutations?.disconnect();
      window.removeEventListener("resize", sync);
      // 变量与标记都写在 html 上，离开集群必须摘掉，否则 Reactor 其它视图会继承到
      // 一组过期的盒子坐标，样式层也会继续按 Bot 视图的口径改 `.bt-title-toggle`。
      html.removeAttribute("data-reactor-bot-view");
      html.removeAttribute("data-reactor-window-chrome");
      html.style.removeProperty("--reactor-bot-box-left");
      html.style.removeProperty("--reactor-bot-box-top");
      html.style.removeProperty("--reactor-bot-box-height");
      html.style.removeProperty("--reactor-bot-side-w");
    };
  }, []);

  // 2) store：Agent = VirtualProject，话题 = 该项目下的 task（见 adapters/botStore.ts）。
  const store = useMemo(() => {
    const projectService = services.projectService;
    if (!projectService) {
      // 手机远控 / 旧 Host 可能不装配 projectService；Agents 集群完全建立在它上面，
      // 缺省时不给半成品状态，直接抛错交给上层错误边界显示。
      throw new Error("Agents 集群需要 projectService，当前宿主未装配");
    }
    const taskGroupService = services.taskGroupService;
    if (!taskGroupService) {
      // 群聊建立在 Reactor 的 TaskGroupService 上；缺它时群聊不可用，直接说清楚。
      throw new Error("Agents 集群的群聊需要 taskGroupService，当前宿主未装配");
    }
    const loadTree = () => projectService.readTree();
    const workspaceRouting = createBotWorkspaceRouting({
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    });
    const workspaceForTask = (taskId: string) =>
      workspaceRouting.forTask(taskId, loadTree);
    const workspaceForBot = (botId: string) =>
      workspaceRouting.forBot(botId, loadTree);
    // [本地定制] 主 Bot 管 Agent（CreateBot / MessageBot）的集群侧执行器。
    //
    // 为什么在 view 而不在 store：落库走 store.adminRequest，回执要走
    // `zcodeTaskService.respondElicitation`——那是 view 手里的服务，store 不持有。
    // 用 ref 而不是直接引用 instance：两者同在本次 useMemo 里，但 instance 晚一步赋值，
    // 走 ref 就不必依赖「回调执行时 TDZ 已过」这种隐式前提。
    const storeRef: { current: ReturnType<typeof createBotStore> | null } = { current: null };
    const runBotAdminStreamEvent = async (
      taskId: string,
      target: Awaited<ReturnType<typeof workspaceForTask>>,
      event: {
        interactionId?: string;
        operation?: "create" | "message";
        input?: Record<string, unknown>;
        requestedAt?: number;
      },
    ): Promise<void> => {
      const interactionId = event.interactionId;
      if (!interactionId) return;
      // 只认仍然活着的请求：replayable 订阅会把上一轮的请求重投一遍，而它对应的工具
      // 早已按 60 秒超时收尾。照做会在侧栏凭空多出一个 Agent。
      const requestedAt = event.requestedAt ?? 0;
      if (Date.now() - requestedAt > BOT_ADMIN_FRESH_MS) return;
      const api = storeRef.current;
      if (!api) return;
      let content: Record<string, unknown>;
      try {
        content = await api.adminRequest({
          interactionId,
          operation: event.operation,
          input: event.input,
        });
      } catch (error) {
        // 失败也要回执：工具侧要的是「为什么没建成」，不是等到超时。
        content = {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      try {
        // 回执复用 elicit 通道：底层就是 v4 resolveInteraction 的 action + content，
        // 运行时那边等的是这份 content（见 bootstrap/zcode-protocol/bot-admin-interaction.ts）。
        await services.zcodeTaskService.respondElicitation({
          taskId,
          ...target,
          requestId: interactionId,
          action: "accept",
          content,
        });
      } catch (error) {
        console.warn("[bot-admin] 回执失败", interactionId, error);
      }
    };
    const instance = createBotStore({
      projectService,
      taskGroupService,
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      // 会话列表直接复用项目树的组织字段，不另开查询。
      listTasks: async () => {
        const tree = await projectService.readTree();
        workspaceRouting.index(tree);
        return tree.tasks.map((task) => ({
          taskId: task.taskId,
          projectId: task.projectId,
          updatedAt: task.updatedAt,
          pinned: task.pinned,
          archived: task.archived,
          // 后台任务岛读标题与创建时间（上游 0.3.9 #783）
          ...(task.title ? { title: task.title } : {}),
          ...(task.createdAt !== undefined ? { createdAt: task.createdAt } : {}),
        }));
      },
      respondPermission: async ({ taskId, requestId, optionId, response }) => {
        const target = await workspaceForTask(taskId);
        await services.zcodeTaskService.respondPermission({
          taskId,
          ...target,
          requestId,
          optionId,
          response: response as never,
        });
        return true;
      },
      respondElicitation: async ({ taskId, requestId, action, content }) => {
        const target = await workspaceForTask(taskId);
        await services.zcodeTaskService.respondElicitation({
          taskId,
          ...target,
          requestId,
          action,
          ...(content ? { content } : {}),
        });
        return true;
      },
      startNewPart: async ({ botId, model, effort }) => {
        // 新分段 = 同一 Agent（project）下再开一个会话，与 Reactor 侧栏的任务同级。
        // 带上 Agent 配置的模型：否则新建 Agent 的首个会话会退回工作区默认模型，
        // 用户在模型菜单里的选择看起来「没生效」。
        // 注意：modelId 本身可能含斜杠（如 `new-provider/auto/hy4flash-free`
        // 的 modelId 是 `auto/hy4flash-free`），只能按**第一个**斜杠切分。
        const modelSelection = resolveModelSelection(model, effort);
        const target = await workspaceForBot(botId);
        const created = await services.zcodeTaskService.createTask({
          ...target,
          projectId: botId,
          // 空会话建完立刻 sendPrompt：必须让 V4 admission 在首发前统一持久化
          // session 主记录，否则第一条 prompt 会稳定触发 FOREIGN KEY constraint failed。
          deferPersistenceUntilFirstPrompt: true,
          ...(modelSelection ? { modelSelection } : {}),
          ...(effort ? { thoughtLevel: effort } : {}),
        });
        workspaceRouting.rememberTask(created.taskId, target);
        return created.taskId;
      },
      readEarlier: async ({ taskId, cursor }) => {
        const target = await workspaceForTask(taskId);
        const messages = await services.zcodeSessionService.readSessionMessages(
          {
            ...target,
            sessionId: taskId,
            ...(cursor ? { afterMessageId: cursor } : {}),
          },
        );
        return {
          sessionId: taskId,
          items: toDsBotChatItems(messages),
          cursor: null,
        };
      },
      readPendingInteractions: async ({ taskId }) => {
        // 审批 / 提问卡片的数据源。
        //
        // 为什么走 v4 快照的 runtime：完整选项（optionId / value）只存在于
        // snapshot.runtime.pendingPermissions / pendingElicitations 里，
        // 而 ProjectTask.pendingInteraction 只有摘要。拿摘要当数据源时卡片
        // 虽然能出现，却没有可点的选项（vendor ApprovalCard 只会回传
        // allow / reject），点了必然匹配不到真实 optionId。
        const target = await workspaceForTask(taskId);
        const snapshot = await services.zcodeTaskService.getTaskSnapshot({
          taskId,
          ...target,
          messageLimit: 0,
          toolLimit: 0,
        });
        const runtime = snapshot?.runtime;
        const pending: Awaited<
          ReturnType<BotStoreDeps["readPendingInteractions"]>
        > = [];
        for (const request of runtime?.pendingPermissions ?? []) {
          pending.push({
            interactionId: request.requestId,
            kind: "permission",
            toolCallId: request.requestId,
            toolName: request.kind,
            summary: request.title ?? request.description,
            options: request.options.map((option) => ({
              optionId: option.optionId,
              label: option.name,
              kind: option.kind,
            })),
          });
        }
        for (const request of runtime?.pendingElicitations ?? []) {
          const first = request.questions?.[0];
          const choices = first?.options ?? request.options;
          pending.push({
            interactionId: request.requestId,
            kind: "userInput",
            toolCallId: request.requestId,
            summary: request.message,
            question: first?.question ?? request.message,
            detail: first?.header ?? request.header,
            choices: choices.map((choice) => ({
              value: choice.value,
              label: choice.label,
            })),
            multiSelect: first?.multiSelect ?? request.multiSelect === true,
          });
        }
        return pending;
      },
      stopGeneration: async ({ taskId }) => {
        const target = await workspaceForTask(taskId);
        await services.zcodeTaskService.stopGeneration({
          taskId,
          ...target,
        });
      },
      setModel: async ({ taskId, modelSelection }) => {
        const target = await workspaceForTask(taskId);
        await applyBotModelSelection({
          modelSelection,
          reasoningByModel: modelReasoning.current,
          setModel: async (model) => {
            await services.zcodeSessionService.setModel({
              ...target,
              sessionId: taskId,
              // ZCodeSessionSetModelParams 的字段名是 model（ModelSelection）。
              model: model as never,
            });
          },
        });
      },
      setThoughtLevel: async ({ taskId, level }) => {
        const target = await workspaceForTask(taskId);
        await services.zcodeSessionService.setThoughtLevel({
          ...target,
          sessionId: taskId,
          ...(level ? { thoughtLevel: level } : {}),
        });
      },
      setMode: async ({ taskId, mode }) => {
        const target = await workspaceForTask(taskId);
        await services.zcodeSessionService.setMode({
          ...target,
          sessionId: taskId,
          mode: mode as never,
        });
      },
      resumeTask: async ({ taskId }) => {
        const target = await workspaceForTask(taskId);
        await services.zcodeTaskService.resumeTask({
          taskId,
          ...target,
        });
      },
      sendMessage: async ({ taskId, text, toolDenylist }) => {
        // sendPrompt 按 task 注册表使用创建时的工作区；readChat/readState 已按
        // task 归属完成冷恢复，这里不能再套当前视图的 workspace。
        await services.zcodeTaskService.sendPrompt({
          taskId,
          content: text,
          traceId: generateTraceId(taskId),
          // 群主只协调时禁掉执行类工具（见 botGroupBriefing 的 HOST_DENIED_TOOLS）。
          ...(toolDenylist && toolDenylist.length > 0 ? { toolDenylist } : {}),
        });
      },
      readChat: async ({ taskId, cursor }) => {
        // 上游 chat 端点按 cursor 向前翻页；Reactor 用 afterMessageId 表达同一件事。
        // cursor 为空 = 首页（最新一段），视图不会因为拿不到旧页而异常。
        const target = await workspaceForTask(taskId);
        const messages = await services.zcodeSessionService.readSessionMessages(
          {
            ...target,
            sessionId: taskId,
            ...(cursor ? { afterMessageId: cursor } : {}),
          },
        );
        // [本地定制] 把「这一轮改了哪些文件」挂到 assistant 消息上。
        //
        // 为什么需要它：`ChangesCard` 是改动审查的唯一入口（`cells.js` 的
        // `GroupMessage` 读 `changes` prop → `openChanges` → 浮层）。但 Reactor 侧
        // 从来没给这个 prop 赋过值，于是整个改动审查在真实路径上不可达 ——
        // `myers-diff` 的行级渲染白做。
        //
        // 数据来源：`getTaskSnapshot()` 返回的 `ZCodeTaskSnapshot`（= `ZCodeSessionFile`）
        // 同时带 `messages[].turnIndex` 与按 turn 分组的 `fileChanges`，
        // 用宿主自己的 `buildPerTurnChangeSummaries` 算每轮摘要即可，不重造 diff 逻辑。
        //
        // 失败时静默降级：拿不到快照只是不显示改动卡，不该影响聊天本身。
        //
        // 缓存签名用「消息数 + 最后一条 messageId + 完成时间」：流式过程中最后一条
        // 消息的 id 不变、completed 为空；轮次结束写入 completed 时签名变化，
        // 正好重新拉一次文件快照。避免 7.5s 轮询每次都拉完整 snapshot。
        const lastInfo = (messages.at(-1) as { info?: { messageId?: unknown; time?: { completed?: unknown } } } | undefined)?.info;
        const signature = [
          messages.length,
          typeof lastInfo?.messageId === "string" ? lastInfo.messageId : "",
          typeof lastInfo?.time?.completed === "number" ? lastInfo.time.completed : "",
        ].join(":");
        const cached = turnChangesCache.current.get(taskId);
        const turnChanges =
          cached?.signature === signature
            ? cached.data
            : await readTurnChanges(services, {
                taskId,
                ...target,
              });
        turnChangesCache.current.set(taskId, { signature, data: turnChanges });
        return {
          sessionId: taskId,
          items: toDsBotChatItems(messages, turnChanges, taskId),
          // Reactor 侧返回全部历史，没有更早一页；null 表示到底。
          cursor: null,
        };
      },
      // [本地定制] 按轮次读文件快照：改动审查卡片把 taskId + turnIndex 传下去，
      // `changes-summary` / `changes-diff` 用这个端口读同一轮的内容，不再退化成
      // 「工作区当前未暂存改动」。结果按 taskId:turnIndex 缓存，点几次卡片只拉一次。
      readTurnFileChanges: async ({ taskId, turnIndex }) => {
        const key = `${taskId}:${turnIndex}`;
        const cached = turnFileCache.current.get(key);
        if (cached) return cached;
        const target = await workspaceForTask(taskId);
        const result = await readTurnFileChangesFromSnapshot(
          services,
          {
            taskId,
            ...target,
          },
          turnIndex,
        );
        if (result) turnFileCache.current.set(key, result);
        return result;
      },
      listProviders: async () => {
        const view = await services.modelSelectionService.getView();
        // 顺手把首选模型记下来给 defaultModel()：端口是同步签名，
        // 而 Registry 视图只能异步取，借这次读取更新缓存。
        const preferred = view?.preferredSelection;
        preferredModel.current =
          preferred?.providerId && preferred?.modelId
            ? `${preferred.providerId}/${preferred.modelId}`
            : null;
        rememberModelReasoning(view?.providers ?? []);
        return (view?.providers ?? []).map((provider) => ({
          providerId: provider.providerId,
          ...(provider.providerName
            ? { providerName: provider.providerName }
            : {}),
          // needsKey：Reactor 用 config 判断是否缺密钥；这里只取「模板要求」这一项，
          // 避免把账号态（登录后才知）泄漏给 Bot 视图。
          needsKey: Boolean(
            (provider.config as { needsKey?: boolean } | undefined)?.needsKey,
          ),
          models: (provider.models ?? []).map((model) => ({
            modelId: model.modelId,
            // DS-Bot 的 label 是展示名；Reactor 的展示名在 model.config 里。
            label:
              (
                model.config as
                  | { label?: string; displayName?: string }
                  | undefined
              )?.label ??
              (
                model.config as
                  | { label?: string; displayName?: string }
                  | undefined
              )?.displayName ??
              model.modelId,
            ...(kindOf(model) ? { kind: kindOf(model) } : {}),
            ...reasoningOf(model),
          })),
        }));
      },
      listModels: async () => {
        // 侧栏的模型徽标 / 模型选择器都读这个列表，必须是**全部** provider 的模型。
        // 早前只取 providers[0]，导致「模型选择器只剩一排空圆圈」。
        const view = await services.modelSelectionService.getView();
        // listModels 是 loadRoster 唯一会走的模型端口（Models 设置页在 Web 里隐藏，
        // listProviders 可能一次都不被调用），所以首选模型必须在这里也记一次，
        // 否则 defaultModel() 恒为 null，新建 Agent 永远没有默认模型。
        const preferred = view?.preferredSelection;
        preferredModel.current =
          preferred?.providerId && preferred?.modelId
            ? `${preferred.providerId}/${preferred.modelId}`
            : null;
        rememberModelReasoning(view?.providers ?? []);
        return (view?.providers ?? []).flatMap((provider) =>
          (provider.models ?? []).map((model) => {
            const label =
              (
                model.config as
                  | { label?: string; displayName?: string }
                  | undefined
              )?.label ??
              (
                model.config as
                  | { label?: string; displayName?: string }
                  | undefined
              )?.displayName ??
              model.modelId;
            return {
              ref: `${provider.providerId}/${model.modelId}`,
              // DS-Bot 的模型项读 name（按钮/气泡文案）与 providerName（分组标题）。
              // 早前只给 label，模型选择器渲染成一排没有文字的按钮。
              name: label,
              label,
              provider: provider.providerId,
              providerName: provider.providerName ?? provider.providerId,
              ...(kindOf(model) ? { kind: kindOf(model) } : {}),
              // 模型菜单的 Thinking 区读 reasoning；缺它时用户无法选思考档位。
              ...reasoningOf(model),
            };
          }),
        );
      },
      // 默认模型 = 宿主 Registry 的首选选择（view.preferredSelection）。
      // 早前恒返回 null，新建 Agent 因此永远没有模型。
      // 端口是同步签名，而 Registry 视图要异步取，所以由 listProviders
      // （每次读 state 都会经过它）把结果记进 preferredModel 供这里读取。
      defaultModel: () => preferredModel.current,
      // 用量页：Reactor 只有「按日 × 按模型」聚合（AppUsageSnapshot），
      // 没有按 Bot / 按小时的分桶；botStore.usage() 会把它摊成视图需要的行。
      getUsageSnapshot: async () => {
        return await services.usageStatsService.getAppUsageSnapshot({
          range: "30d",
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
      },
      // 定时任务：读 Reactor 侧栏「自动化」里的任务（只读 + 删除，新建仍回侧栏）。
      listAutomations: async () => {
        return await services.zcodeAgentService.listAutomations({
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
        });
      },
      deleteAutomation: async (automationId: string) => {
        await services.zcodeAgentService.deleteAutomation({
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          automationId,
        });
      },
      // 集群内新建定时任务（spec 第 7 节补全）：把视图的 {target,title,prompt,when}
      // 映射到 Reactor 的 ZCodeAutomationCreateParams。target 是 Bot id（项目 id）。
      createAutomation: async (input: {
        target?: string;
        title?: string;
        prompt?: string;
        when?: {
          kind?: string;
          at?: string;
          time?: string;
          weekdays?: number[];
          minutes?: number;
        };
      }) => {
        const when = input.when ?? {};
        // vendor 未直接产出 cron，但保留一个 kind='cron' 的兼容入口（表达式走 expression 字段）。
        const cronExpr: string | undefined =
          (when as { kind?: string; expression?: string }).kind === "cron"
            ? (when as { expression?: string }).expression
            : undefined;
        let relativeDelayMinutes: number | undefined;
        let scheduleRule:
          | { unit: "minute"; interval: number }
          | { unit: "daily"; hour: number; minute: number }
          | { unit: "weekly"; weekdays: number[]; hour: number; minute: number }
          | undefined;
        const [hourRaw, minuteRaw] = (when.time ?? "09:00").split(":");
        const hour = Number(hourRaw ?? 9);
        const minute = Number(minuteRaw ?? 0);
        if (when.kind === "at" && when.at) {
          relativeDelayMinutes = Math.max(
            1,
            Math.round((Date.parse(when.at) - Date.now()) / 60000),
          );
        } else if (when.kind === "every" && when.minutes) {
          scheduleRule = { unit: "minute", interval: Math.max(1, when.minutes) };
        } else if (when.kind === "weekly" && when.weekdays?.length) {
          scheduleRule = {
            unit: "weekly",
            weekdays: when.weekdays,
            hour,
            minute,
          };
        } else {
          scheduleRule = { unit: "daily", hour, minute };
        }
        const target = input.target
          ? await workspaceForBot(input.target)
          : {
              workspacePath,
              ...(workspaceIdentity ? { workspaceIdentity } : {}),
            };
        return await services.zcodeAgentService.createAutomation({
          ...target,
          ...(input.target ? { projectId: input.target } : {}),
          title: input.title ?? "定时任务",
          prompt: input.prompt ?? "",
          ...(cronExpr ? { cronExpr } : {}),
          ...(relativeDelayMinutes !== undefined ? { relativeDelayMinutes } : {}),
          ...(scheduleRule ? { scheduleRule } : {}),
        } as never);
      },
      // 按会话读 token 用量（用量页按 Bot 拆分 owner）。
      getTaskTokenUsage: async (input: {
        workspacePath: string;
        workspaceIdentity?: string;
        sessionId: string;
      }) => {
        const target = await workspaceForTask(input.sessionId);
        return (await services.zcodeAgentService.getTaskTokenUsage({
          ...input,
          ...target,
        } as never)) as {
          totalTokens?: number;
          inputTokens?: number;
          outputTokens?: number;
        } | null;
      },
      // 记忆面板数据源：Reactor 的 IMemoryService（每个 Agent 一份记忆）。
      memoryService: {
        loadMemory: async (input) => {
          const target = await workspaceForBot(input.agentId);
          return await services.memoryService.loadMemory({
            ...input,
            workspacePath: target.workspacePath,
          });
        },
        saveMemory: async (input) => {
          const target = await workspaceForBot(input.agentId);
          return await services.memoryService.saveMemory({
            ...input,
            workspacePath: target.workspacePath,
          });
        },
      },
      // 改动审查数据源：Reactor 的 IGitService。
      gitService: {
        getChanges: async (input) => await services.gitService.getChanges(input),
        getDiff: async (input) => await services.gitService.getDiff(input),
      },
      // [本地定制] 桌面接入与平台判断（spec 第 9 节）：只有桌面端才走真实底层，
      // Web 端保留可读降级。platform 可能为 null（未装 Provider），按 Web 处理。
      isDesktop,
      // 真实服务的结构比端口声明更严格（readonly 数组 / 必需入参），
      // 端口只声明本适配器调用的子集，按 never 断言即可（与上方 deps 一致）。
      platform: platform as never,
      providerSettingsService: services.providerSettingsService as never,
      // [本地定制] 单聊的实时流：直接把 task 的 agent_message_chunk 分片交给 store，
      // 聊天区不必等轮询把整条消息读回来。
      subscribeTaskStream: ({ taskId, onEvent }) => {
        // [本地定制] 必须走 workspace + task 的 onDynamicTaskEvent：
        // `onDynamicStreamEvent` 只订阅旧的 global emitter，而 V4 的
        // model.streaming / state.updated 事件只发到 workspace-scoped
        // task emitter，订阅错总线就会「等整段回复落库才看到」。
        let disposed = false;
        let subscription: { dispose(): void } | undefined;
        void workspaceForTask(taskId)
          .then((target) => {
            if (disposed) return;
            subscription = services.zcodeTaskService.onDynamicTaskEvent({
              ...target,
              taskId,
            })(((event: { type?: string }) => {
              // [本地定制] 主 Bot 管 Agent（CreateBot / MessageBot）的请求在这里静默执行。
              // 为什么在集群里做：这条链路原本只挂在 V4 聊天面板上，而主 Bot 活在
              // Agents 集群（workspaceMainView === "bot"），那里根本没有 V4 面板，
              // 请求没人接就会白等到 60 秒超时。事件本身不进聊天区，执行完就丢掉。
              if (event?.type === "bot_admin_request") {
                void runBotAdminStreamEvent(taskId, target, event as never);
                return;
              }
              onEvent(event as never);
            }) as never);
          })
          .catch(() => {
            // 工作区解析失败时放弃实时流，轮询仍会补上整段回复。
          });
        return () => {
          disposed = true;
          subscription?.dispose();
        };
      },
      ...(services.cuaPermissionService
        ? { cuaPermissionService: services.cuaPermissionService as never }
        : {}),
    });
    // 让流事件的执行器拿到本实例（见 runBotAdminStreamEvent 的 ref 说明）。
    storeRef.current = instance;
    // 注册必须发生在渲染期（见下方 effect 的注释）：早于子组件 effect 里的 team.start()。
    botStore.register(instance);
    return instance;
  }, [services, workspacePath, workspaceIdentity, isDesktop, platform]);

  // 注册必须发生在渲染期，不能用 useEffect。
  // 为什么：React 的 effect 是**子先父后**，而 DS-Bot 的 <App> 在它自己的 useEffect
  // 里立刻 `team.start()` → 首个 `call('state')`。若在这里用 useEffect 注册，父层
  // effect 会排在子层之后，首个读取必然撞上「Agents 集群尚未就绪」。
  // useMemo 只在依赖变化时重跑，重复注册是幂等的，因此放在这里安全。
  // 但清理要按「只释放自己」的语义：React 严格模式会 mount → cleanup → 再 mount，
  // 直接 register(null) 会把第二次挂载的实例清掉。
  useEffect(() => {
    botStore.register(store);
    return () => botStore.release(store);
  }, [store]);

  // 2b) 草稿存储作用域：身份 key 口径见 AGENTS.md
  //     （`workspaceIdentity?.trim() || workspacePath`）。必须在渲染期登记：
  //     Composer 的 effect 可能先于父层 effect 跑到（子先父后）。
  registerWorkspaceScope(workspaceIdentity?.trim() || workspacePath);

  // 3) 深色主题：DS-Bot 的样式按 body[data-ds-dark-theme] 切换，
  //    Reactor 的深浅由 <html class="dark"> 表达，这里把两者对齐。
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => root.classList.contains("dark");
    const apply = () => {
      // DS-Bot 的样式按 body[data-ds-dark-theme] 切换；同时用 state 让容器拿到
      // color-scheme（滚动条、原生控件的深浅），两者必须同步。
      const dark = sync();
      document.body.toggleAttribute("data-ds-dark-theme", dark);
      setIsDark(dark);
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => {
      observer.disconnect();
      document.body.removeAttribute("data-ds-dark-theme");
    };
  }, []);

  // 右上角按钮打开当前会话/群的右侧详情面板。通过 shell 事件直接调用
  // actions.toggleDetails，不点 `.bt-pill`——后者在「记忆已更新 / away」时会走
  // 其它分支，真实鼠标点击可能打不开详情。
  const openDetailsPanel = () => {
    window.dispatchEvent(new Event(REACTOR_BOT_TOGGLE_DETAILS_EVENT));
  };

  // 4) 渲染 DS-Bot 自己的整个界面（侧栏 + 聊天 + 覆盖层）。
  //    它的 App 组件内部自己管自己的尺寸，这里只给一个撑满的容器。
  //
  // [本地定制] 宿主上下文：消息与工具卡片复用原生渲染内核
  // （MessageResponse / ToolCallBlock），它们要求注入 workspacePath / theme。
  // 这些值只有这里拿得到，vendor 子树通过 BotHostProvider 读。
  const botHostValue = useMemo(
    () => ({
      workspacePath,
      workspaceIdentity,
      theme: isDark ? ("dark" as const) : ("light" as const),
      sessionId: undefined,
    }),
    [workspacePath, workspaceIdentity, isDark],
  );
  return (
    <div
      ref={clusterRef}
      className="bot-cluster"
      data-testid="agents-cluster"
      data-dark={isDark ? "" : undefined}
    >
      {/* 右上角按钮：打开当前会话/群的右侧详情面板（不是返回对话）。
          放右上角而不是左上角：左侧栏（DS-Bot 自己的品牌行 + 四个圆形图标按钮）已经
          占满左上，压在上面会同时盖住侧栏和它的「新建」按钮。 */}
      <button
        type="button"
        onClick={openDetailsPanel}
        title="查看对话详情"
        aria-label="查看对话详情"
        data-testid="agents-cluster-details"
        className="absolute right-3 top-2 z-50 flex size-8 items-center justify-center rounded-full bg-black/25 text-white backdrop-blur-sm transition hover:bg-black/40 [app-region:no-drag] platform-windows-desktop:top-12 platform-linux-desktop:top-12"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <rect
            x="3"
            y="4"
            width="18"
            height="16"
            rx="2"
            stroke="currentColor"
            strokeWidth="2"
          />
          <path
            d="M15 4v16"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
      <BotHostProvider
        value={botHostValue}
      >
        <DsBotApp labels={createBotClusterLabels(locale)} />
      </BotHostProvider>
    </div>
  );
}

/** 供错误边界使用：把渲染崩溃记到 Reactor 日志里，而不是只进控制台。 */
export function reportBotClusterError(error: unknown): void {
  logger.error("[AgentsCluster] 渲染失败", {
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
}

/**
 * 把 `providerId/modelId` 拆成 ModelSelection。
 *
 * modelId 本身允许含斜杠（例如宿主 Provider Registry 里的
 * `new-provider/auto/hy4flash-free`，modelId 是 `auto/hy4flash-free`），
 * 因此只能按**第一个**斜杠切分；`split("/")` 解构会丢掉第三段。
 */
function parseModelSelection(model: string | null | undefined) {
  const value = model ?? "";
  const slash = value.indexOf("/");
  if (slash <= 0 || slash >= value.length - 1) return undefined;
  return { providerId: value.slice(0, slash), modelId: value.slice(slash + 1) };
}

/** 模型在 Registry 里声明的思考档位；缺省时视图不显示思考滑块。 */
function reasoningOf(model: {
  config?: unknown;
}):
  | { efforts: Array<{ id: string; name: string }>; defaultEffort?: string }
  | undefined {
  const spec = (
    model.config as
      | { optionSpecs?: { reasoningLevel?: { values?: readonly string[] } } }
      | undefined
  )?.optionSpecs?.reasoningLevel;
  const values = spec?.values ?? [];
  if (values.length === 0) return undefined;
  return {
    efforts: values.map((value) => ({ id: value, name: value })),
    defaultEffort: values[values.length - 1],
  };
}

/** 模型类型：Registry 的 effectiveConfig.kind；对话模型是 text。 */
function kindOf(model: {
  config?: unknown;
  effectiveConfig?: unknown;
}): string | undefined {
  const config = (model.effectiveConfig ?? model.config) as
    | { kind?: unknown }
    | undefined;
  const raw = typeof config?.kind === "string" ? config.kind.trim().toLowerCase() : "";
  return raw || undefined;
}

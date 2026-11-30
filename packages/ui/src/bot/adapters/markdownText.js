/**
 * [本地定制] DS-Bot 视图的 Markdown 渲染 —— 接到 Rakazo chat-ui。
 *
 * 演进轨迹（为什么是现在这个实现）：
 *   1. 最初 shim 到 Reactor 的 Streamdown —— 能用，但和主会话抢同一套内核；
 *   2. 现在换成 Rakazo chat-ui —— 它在 Markdown 渲染这一层质量明显更高：
 *      严格 TS、36% 测试覆盖、Mermaid 图、表格横向滚动与列宽、链接 favicon、
 *      复制失败兜底对话框。这些 Streamdown 都没有或更弱。
 *
 * 为什么可以两套内核并存：Bot 集群是**独立的子应用**（自带 DS-Bot 的样式与布局），
 * 它的消息渲染用哪套 Markdown 不影响 Reactor 主会话；上游 Rakazo 自己也是这么分层的
 * （chat-ui 是独立包，web 与 native 各一份）。
 *
 * 为什么用 h() 而不是 JSX：本文件是 .js（与其它适配层一致），
 * Reactor 的构建对 .js 不开 JSX 转换。
 */
import { createElement as h } from "react";
import { RakazoMarkdown } from "@/bot/vendor/rakazo-chat-ui/index.js";
import { normalizeMathDelimiters } from "@/bot/vendor/ds-bot-client/math-render.js";

/**
 * [本地定制] 文件引用端口。
 *
 * `remarkFileReferences` 会把正文里的路径转成 `dsb-file://` 链接，`MarkdownText`
 * 渲染成可点击 chip。但「打开文件」这件事只有集群外层做得到（Reactor 的
 * `openCodeViewerSidePane`），而集群视图拿不到它——所以这里用模块级注册表，
 * 由能拿到端口的一方（`BotClusterView`）在挂载时注册、卸载时注销。
 *
 * 与 `sidebarBridge` 同构：注册方与调用方生命周期独立，注册/注销都只清自己那份。
 */
let filePort = null;

/** 注册「打开文件」端口；返回注销函数（只注销自己注册的那一个）。 */
export function registerBotFilePort(port) {
  if (!port) {
    filePort = null;
    return () => {};
  }
  filePort = port;
  return () => {
    if (filePort === port) filePort = null;
  };
}

/** 当前是否已接上文件端口（没接时 chip 仍渲染，但点击无动作）。 */
export function hasBotFilePort() {
  return filePort !== null;
}

export function MarkdownText({ text, variant }) {
  if (typeof text !== "string" || text.length === 0) return null;
  // [本地定制] 上游 0.4.3 `math-render.js` 的定界符归一化。
  //
  // 模型经常写 `\(...\)` / `\[...\]`（LaTeX 原生定界符），而 GFM/CommonMark
  // 只认 `$...$` / `$$...$$`。不归一化的话这些公式会原样显示成反斜杠括号。
  // 上游这个函数还处理了两件容易踩的事：
  //   - 围栏代码块 / 行内代码 / 缩进代码里的 `\(` 不能动（那里是代码内容）；
  //   - `\\(` 是转义反斜杠，不能被当成公式开头。
  // 它**不改** `$` 相关行为，货币误判由 Rakazo 的 GFM 解析与上游
  // `escapeCurrencyDollars` 各管一段，这里不重复处理。
  const source = normalizeMathDelimiters(text);
  // 上游的契约是 { children: string; streaming?: boolean }，没有 className/text。
  // 外层留白交给 DS-Bot 自己的 .bt-md 样式（见 vendor 的 markdown.web.css），
  // 这里用一层 span 承载 variant 语义，避免把 className 塞进不认识的 prop。
  return h(
    "span",
    { className: variant === "quote" ? "bt-md bt-md-quote" : "bt-md" },
    h(
      RakazoMarkdown,
      {
        // DS-Bot 的历史消息是整段拉取后重画的，没有增量片段：
        // 关掉「流式中」的未闭合语法补全，避免把代码里的星号当粗体补全。
        streaming: false,
        // [本地定制] 文件引用端口（未注册时传 undefined，chip 仍渲染但不响应点击）。
        ...(filePort
          ? {
              onOpenFile: (target) => filePort.openFile(target),
              ...(filePort.revealFolder
                ? { onRevealFolder: (target) => filePort.revealFolder(target) }
                : {}),
            }
          : {}),
      },
      source,
    ),
  );
}

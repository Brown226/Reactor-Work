/**
 * [本地定制] DS-Bot 视图的 Markdown 渲染 —— 接原生的消息渲染内核。
 *
 * 演进轨迹（为什么是现在这个实现）：
 *   1. 最初 shim 到 Reactor 的 Streamdown —— 能用，但和主会话抢同一套内核；
 *   2. 中间换成 Rakazo chat-ui —— 组件质量高，但它在本仓里 `streaming` 被硬编码成
 *      false，既没有未闭合 markdown 的容错，也没有逐字浮现；
 *   3. 现在换回原生 `MessageResponse`（streamdown + reveal 插件）。
 *
 * 为什么必须换回原生：
 *   上游模型的 `text_delta` 是**句块粒度**（实测一批 90 字上下、间隔 300–700ms）。
 *   数据层无论怎么切分，只要每 30ms 改一次 markdown 源文本，就等于每 30ms 让
 *   streamdown/Rakazo 重解析整段 AST —— 观感是「一块块蹦」，同时把渲染线程压死，
 *   这就是机器人对话里那股「假流式 + 卡顿」的来源。
 *
 *   原生 `MessageResponse` 的做法完全不同（见 components/ai-elements/message.tsx）：
 *   DOM 文本一次性完整，reveal rehype 插件把每个字符包成带 `--zcode-reveal-delay`
 *   的 span，只用 CSS transition-delay 排延误；到达速度自适应滞后，不需要 rAF 或
 *   timer，也不重复解析。于是「块到」在观感上是「字到」。
 *
 * 为什么可以两套内核并存：Bot 集群是独立的子应用（自带样式与布局），
 * 消息渲染用哪套 Markdown 不影响 Reactor 主会话；文件引用、代码块折叠、复制
 * 这些细节也跟着原生走，反而与主会话一致。
 *
 * 为什么用 h() 而不是 JSX：本文件是 .js（与其它适配层一致），
 * Reactor 的构建对 .js 不开 JSX 转换。
 */
import { createElement as h } from "react";
import { MessageResponse } from "@/components/ai-elements/message.js";
import { normalizeMathDelimiters } from "@/bot/vendor/ds-bot-client/math-render.js";

/**
 * [本地定制] 文件引用端口。
 *
 * `MessageResponse` 用 `onOpenFileLink` 表达「用户点了正文里的文件链接」，
 * 但「打开文件」这件事只有集群外层做得到（Reactor 的 `openCodeViewerSidePane`），
 * 而集群视图拿不到它——所以这里用模块级注册表，由能拿到端口的一方
 * （`BotClusterView`）在挂载时注册、卸载时注销。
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

/** 当前是否已接上文件端口（没接时链接仍渲染，但点击无动作）。 */
export function hasBotFilePort() {
  return filePort !== null;
}

/**
 * 稳定的文件链接处理器：MessageResponse 是 memo 组件，onOpenFileLink 每次新建函数
 * 会让比较恒不相等，流式期间每条历史消息都会被重新解析，Bot 因此明显卡顿。
 */
function handleOpenFileLink(target) {
  if (!filePort || typeof filePort.openFile !== "function") return;
  try {
    filePort.openFile(target);
  } catch {
    // 端口实现失败不该把整条消息打挂
  }
}

/**
 * Bot 视图的 Markdown 渲染。
 *
 * `streaming` 必须透传：它决定 reveal 插件是否挂载（逐字浮现）以及 streamdown 是否
 * 走未闭合 markdown 的容错解析。历史消息传 false，正在写的这一条传 true。
 */
export function MarkdownText({ text, variant, streaming = false }) {
  if (typeof text !== "string" || text.length === 0) return null;
  // 上游 0.4.3 `math-render.js` 的定界符归一化：模型常写 `\(...\)` / `\[...\]`，
  // 而 GFM/CommonMark 只认 `$...$` / `$$...$$`；不归一化会原样显示成反斜杠括号。
  // 它不改 `$` 行为，货币误判由 GFM 解析与 native 的 escapeCurrencyDollars 各管一段。
  const source = normalizeMathDelimiters(text);
  // 外层容器只承载引用气泡的语义（variant），不注入 markdown 样式：
  // 样式由原生 streamdown 自己的类名负责，混用两套会互相覆盖。
  // 用 div 而不是 span：streamdown 输出的是块级元素（p / ul / pre），
  // 塞进 span 会形成非法嵌套，浏览器重排后行高会跳。
  return h(
    "div",
    { className: variant === "quote" ? "bt-md bt-md-quote" : "bt-md" },
    h(
      MessageResponse,
      {
        streaming,
        // 始终传同一个函数引用，保住 MessageResponse 的 memo（见 handleOpenFileLink）。
        onOpenFileLink: handleOpenFileLink,
      },
      source,
    ),
  );
}
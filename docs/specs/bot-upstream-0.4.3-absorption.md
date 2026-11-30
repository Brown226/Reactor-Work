# Bot 上游能力吸收（DS-Bot 0.3.10 → 0.4.3）

状态：**实施中，2026-11-30**。本规格记录第二轮上游吸收的范围判定与落点。第一轮（0.3.2 → 0.3.10）见
[`bot-upstream-absorption.md`](./bot-upstream-absorption.md)。

## 1. 版本跨度与基线

上游 0.4.0 是一次**结构性重写**：

- 客户端从 `src/client/`（我们 vendor 的基线位置）挪到 `app/ui/src/`；
- 桌面端从「DSH 插件」改为「自研前端 + pure-host `dsbot-engine`」；
- 新增 `mobile/`（React Native）、`link/`（远程配对）、`browser-plugins/`。

因此**不能按文件逐个 diff**，只能按能力筛。上游 `app/ui/src/` 60 个文件 / 31,351 行，我们 vendor
110 个文件 / 29,629 行——文件数不能直接比，很多是上游拆分/重命名，以及我们自己的本地模块。

## 2. 判定标准

沿用第一轮的三条，并补一条：

1. **不依赖 DSH 私有运行时**（`dsh-primitives`、`sidebarRight`、DSH Session/Agent 概念）。
2. **有宿主落点**：视图调用的端点必须在 Reactor 有真实实现，不能只是可读拒绝。
3. **不破坏 vendor 升级约定**：新增定制带 `[Reactor 本地定制]` 标记，优先「独立模块 + 最小接线」。
4. **【新增】不依赖上游 host engine 的状态机**。0.4.x 大量能力（Unified Inbox、Bot Plugins
   运行时、Auto Review、Code Mode、External API）建立在 `dsbot-engine` 之上，Reactor 的宿主
   是 `packages/services/src/bots`，语义不同，接不上。

## 3. 逐项归属

| 上游能力 | 上游文件 | 判定 | 落点 |
| --- | --- | --- | --- |
| 行级 diff 引擎 | `myers-diff.js` (464) | **可吸收** | 原样拷入 `vendor/ds-bot-client/`，`changes-review.js` 改用 |
| 代码高亮 | `code-highlight.js` (323) | **可吸收** | 原样拷入，`cells.js` 的代码块改用 |
| 数学渲染 | `math-render.js` (805) | **改写吸收** | 拷入后替换 `@deepseek-ai/dsh-client-ui-primitives` 的 CJK 加粗依赖（我们已有等价实现或本地实现） |
| 文件引用 | `file-references.js` (479) | **可吸收** | 原样拷入，markdown 管线接 remark 插件 |
| 图片灯箱 | `image-lightbox.js` (117+) | **可吸收** | 原样拷入，消息图片点击打开 |
| 图片缓存 | `image-cache.js` (184) | **可吸收** | 原样拷入，与灯箱配套 |
| 首屏懒加载 | `retryable-lazy.js` + 2 个 entry | **暂不吸收** | 我们的样式表/组件是一次性静态注入；改造成本高，且当前首屏不是瓶颈。记录为后续项 |
| 右侧面板 | `right-panel.js` (1836) | **不吸收** | Reactor 自己有完整预览/文件树/终端（`packages/ui`），另建一套重复。集群内右侧面板是另一独立议题 |
| Unified Inbox | — | **不吸收** | 依赖 `dsbot-engine` 的跨 Bot 状态聚合 |
| Bot Plugins 运行时 | `plugin-runtime.js` (596) | **不吸收** | 依赖上游插件宿主与 4 级执行模型 |
| Auto Review 权限 | — | **不吸收** | 依赖上游 review model 与审批状态机 |
| Code Mode / External API | — | **不吸收** | 依赖上游 `run_code` executor 与 MCP server |
| 可定制快捷键 | `shortcuts.js` (77+) | **暂不吸收** | 需要全局快捷键注册表 + 设置页；Reactor 已有自己的快捷键体系，接入会产生两套冲突 |
| `/` 与 `@file` 菜单 | `composer-menus.js` (520) | **部分吸收** | `@file` 的 catalog 数据源 Reactor 没有（`classicCatalog` 零命中）；`/` 保持现有本地命令表 |
| 3D 头像动效 | — | **不吸收** | 依赖上游角色模型资源 |
| macOS in-place 更新 / Android 预览 / DSH 宿主 / Grok CLI | — | **不吸收** | 平台专有 |

## 4. 本轮吸收范围

六项，全部是**纯前端、零宿主依赖**的模块：

1. `myers-diff.js` —— 行级 diff（Myers O(ND) + Patience 锚点 + hunk 折叠 + 异步阈值）
2. `code-highlight.js` —— highlight.js 按语言懒加载 + LRU 缓存
3. `math-render.js` —— KaTeX 懒加载 + 货币符号防误判 + CJK 加粗 + 复制还原
4. `file-references.js` —— 路径识别 + remark 自动链接 + 可点击 chip
5. `image-lightbox.js` —— 图片灯箱
6. `image-cache.js` —— 图片缓存预算管理

选择理由：这六项都是**上游踩过坑的纯函数/纯组件**（防误判正则、缓存预算、异步阈值），
自己重写必然重蹈覆辙；且不碰宿主接口，升级冲突面最小。

## 5. 依赖核对

| 模块 | 外部依赖 | 我们是否已有 |
| --- | --- | --- |
| `myers-diff.js` | 无 | — |
| `code-highlight.js` | `highlight.js/lib/core` + 按语言动态 import | ✅ `highlight.js@^11.11.1` |
| `math-render.js` | `katex` + `@deepseek-ai/dsh-client-ui-primitives` 的 `cjkFriendlyStrong` | ✅ katex；CJK 加粗需替换 |
| `file-references.js` | `react` + 我们已有的 `i18n.js` / `icons.js` | ✅ |
| `image-lightbox.js` | `react` / `react-dom` + `icons.js` / `i18n.js` / `overlay-hooks.js` | ✅ |
| `image-cache.js` | 无 | — |

## 6. 验收场景

1. **diff**：改动审查浮层显示行级着色（增/删/上下文），大文件走异步路径不卡 UI，超长文件折叠成 hunk。
2. **高亮**：代码块按语言着色；未识别语言退化为纯文本；同一语言只加载一次语法包。
3. **数学**：`$...$` / `$$...$$` / `\(...\)` / ```math 块渲染；`$5 and $10` 不被误判为公式；复制公式还原为 LaTeX 源。
4. **文件引用**：消息里的 `src/foo.ts:12` 渲染为可点击 chip；`example.com`、`foo.bar()`、围栏代码块内的路径不被误判。
5. **图片**：消息图片点击打开灯箱，Esc 关闭；同一图片重复出现只解码一次。
6. **回归**：`bot-cluster-ui` 15 条全绿；`tsc -p packages/ui` 通过；`oxlint` 0 error。

## 7. 落地记录

（实施后填写：逐项文件、接线点、验证数字、偏差）

## 7. 落地记录（2026-11-30）

### 7.1 逐项文件与接线点

| 模块 | 文件 | 行数 | 接线点 |
| --- | --- | --- | --- |
| 行级 diff | `vendor/ds-bot-client/myers-diff.js` | 464 | `adapters/botFeatureGroups.ts` 的 `changesDiff` → `buildLineDiffPayload`；`changes-review.js` 的 `DiffView` |
| 代码高亮 | `vendor/ds-bot-client/code-highlight.js` | 326 | `rakazo-chat-ui/markdown.web.tsx` 的 `MarkdownPre` / `CodeBlock` |
| 数学渲染 | `vendor/ds-bot-client/math-render.js` | 812 | `adapters/markdownText.js` 前置 `normalizeMathDelimiters` |
| 文件引用 | `vendor/ds-bot-client/file-references.js` | 479 | 模块已就位；remark 插件待接入（见 §7.3） |
| 图片灯箱 | `vendor/ds-bot-client/image-lightbox.js` | 199 | `markdown.web.tsx` 的 `InlineImageWithLightbox` |
| 图片缓存 | `vendor/ds-bot-client/image-cache.js` | 190 | 灯箱依赖；`previewImageCache` 由 `ToolImageThumb` 使用 |

### 7.2 为吸收补的符号

上游 0.4.3 的模块依赖几个我们没有的符号，按最小改动补齐：

- `icons.js`：新增 `FileIcon`、`ImageIcon`（`FolderIcon` 本文件已有 lineIcon 版本，不重复定义）。
- `overlay-hooks.js`：`useEscape` 扩展为 `(onClose, active = true, options?)`，并导出 `ESCAPE_PRIORITY` 常量。
  **我们的实现是后进先出的栈**，天然满足「最新打开的最先关」，所以 `priority` 被忽略——导出常量只为让上游代码能编译。

### 7.3 偏差与未完成

1. **`remarkCjkFriendlyStrong` 退化为空插件。** 上游依赖 `@deepseek-ai/dsh-client-ui-primitives` 的 micromark 扩展，Reactor 没有该私有包。中文加粗交给 Rakazo chat-ui 的 GFM 解析。调用点保留，将来有本地实现可直接填回。
2. **`file-references.js` 的 remark 插件未接入。** 我们的 Markdown 走 Rakazo chat-ui（`remarkPlugins` 是模块级常量 `[remarkGfm]`），不是可配置的 remark 管线。解析函数（`parseFileTarget` / `extractProseFileRefs` / `FileRefChip`）已验证可用，但要让消息里的路径变成可点击 chip，需要在 Rakazo 的 `components` 里加 `dsh-file://` 分支 + 注入插件——这是独立议题，不在本轮范围。
3. **`image-lightbox` 只对内联图（data:/blob:）启用。** 远端图走 Rakazo 的 `RemoteImageButton` 二次确认流程，语义不同，未合并。

### 7.4 验证结果

运行时（CDP 在真实 Electron 渲染进程里执行）：

| 项 | 结果 |
| --- | --- |
| `normalizeMathDelimiters` 围栏保护 | 代码块内 `\(x\)` **原样保留**（`fenceSame: true`） |
| `normalizeMathDelimiters` 正文 | `a \(b\) c` → `a $b$ c` |
| `normalizeMathDelimiters` 货币 | `costs $5 and $10` 不变 |
| `ensureLanguage('js')` + `highlightSync` | 返回含 `hljs-keyword` / `hljs-number` 的 HTML |
| `computeLineDiff` | `a,b,c,d,e` → `a,B,c,d,E` 得 2 增 2 删，rows 为 `ctx,del,add,ctx,ctx,del,add` |
| `buildDiffHunks` | 折叠为单个 hunk |
| `computeImageCacheBudgetBytes(8)` | 134,217,728（128MB） |
| `fileSizeText(1536)` | `1.5 KB` |
| `parseFileTarget('src/foo.ts:12')` | `{path, line:12, isDir:false, display:'src/foo.ts:12'}` |
| `extractProseFileRefs` | 正文路径识别 1 条 |
| `ImageLightbox` / `ToolImageThumb` | 均为函数，可加载 |

静态检查：`tsc -p packages/ui` 通过；`oxlint packages/ui/src/bot` 0 warning / 0 error。

### 7.5 踩坑记录

1. **tsc 通过 ≠ 能构建（本轮再犯一次）。** 首次接线时 `markdown.web.tsx` 用 `../../ds-bot-client/...`（多了一层），
   tsc 因为 `vendor-shims.d.ts` 里的 `@/` 别名声明而放过，vite 直接 500。
   教训与第一轮相同：**vendor 内的相对 import 必须实际构建一次才能确认**。
2. **`declare module "../相对路径"` 不生效。** TS 的 ambient module 声明只匹配非相对 specifier。
   最终改用项目既有的 `@/bot/vendor/...` 别名 import，与 shims 声明对齐。
3. **重复导出。** 补 `FolderIcon` 时没先 `grep`，与文件后面已有的 `const FolderIcon = lineIcon(...)` 冲突，
   vite 报 `Duplicated export 'FolderIcon'`（oxc 解析阶段，不是 tsc）。补符号前先 `grep` 该文件。
4. **Chromium 会缓存「动态 import 失败」。** 修好文件后浏览器仍报 `Failed to fetch dynamically imported module`，
   必须整页 reload 才能清掉。

### 7.6 深度审计发现的「接了但无效」——已修与未修

第二轮吸收完成后做了一次独立审计（逐文件对比上游 + 追渲染链路），发现 4 处
「代码在、实际跑不到」的问题。这类问题 tsc / lint / 纯函数测试全部发现不了，
与第一轮 §7.6 同源。

#### 已修

1. **灯箱样式 0 条**。`ImageLightbox` 已在消息里渲染，但 `ds-bot-app.css` 没有任何
   `.dsb-lightbox*` 规则（上游 `app/ui/src/app.css` 有 7 条核心 + 5 条工具缩略图）。
   表现是「点图后出现一个无遮罩、无定位的裸 `<img>`」。
   → 已补 7 条灯箱规则 + 11 条 `dsb-timg-*` 缩略图规则。实测 `position:fixed` /
   `z-index:90` / `rgba(0,0,0,.72)` / `display:grid` 全部生效。

2. **数学渲染实际不生效**。`normalizeMathDelimiters` 把 `\(...\)` 改写成 `$...$`，
   但 Rakazo 的 `remarkPlugins` 只有 `[remarkGfm]`，**没有 `remark-math`** ——
   改写后的 `$` 只是普通文本。
   → `remark-math` / `rehype-katex` 两个包早已在 `packages/ui/package.json` 里，
   只是没启用。加进插件列表即闭环（`remarkPlugins = [remarkGfm, remarkMath]`、
   `rehypePlugins = [preserveSkippedTableText, rehypeKatex]`）。KaTeX CSS 早已在
   `styles.css` 引入（还带 MathML 双层的修复）。
   实测：`$a^2+b^2$` 渲染出 1 个 `.katex` 节点。

3. **`insertComposerNewline` 恒返回 false**。上游用
   `[data-composer-card] [role="textbox"]` 定位输入框，我们的 textarea 只有
   `data-composer-input`、没有 role，于是「Enter 换行」在关闭 Enter-to-send 时失效。
   → 给 textarea 补 `role="textbox"` + `aria-multiline="true"`（也是正确的 ARIA 语义）。

4. **`changesSummary` 缺汇总字段**。上游返回带 `total` / `added` / `deleted`，
   我们只给 `files`。→ 已补三个汇总字段。

#### 未修（记录在案，需要产品决策）

5. **改动审查浮层在单聊里不可达**。`changes` 字段在整个渲染链路上**没有任何生产者**：
   - `ChangesCard` 只在 `cells.js:405` 的 `GroupMessage` 里渲染，而 `GroupMessage` 只被
     `post`（群聊历史）与群聊 live 分支调用；
   - `chatRow` 的单聊分支不传 `changes`；
   - `adapters/botChatGroups.ts` / `chatItems.ts` 也不产出该字段。

   结果：`openChanges`（`team-actions.js:450`）永不被调用，本轮做的 `myers-diff`
   行级渲染**在真实路径上跑不到**。

   **为什么不直接接**：数据源 `changesSummary` 读的是「工作区当前未暂存改动」，
   而 `ChangesCard` 的语义是「这一轮对话改了哪些文件」。两者不是一回事——把前者
   挂到后者上会显示与对话无关的改动。要正确实现，需要宿主在 turn 上记录 git 变更
   快照（Reactor 的 `ZCodeTaskService` 有 task 级 diff 能力，但未暴露给集群）。
   **这是宿主接口缺口，不是前端能补的。**

6. **`file-references.js` 零引用**。解析函数（`parseFileTarget` / `extractProseFileRefs`）
   已验证可用，但要让消息里的路径变成可点击 chip，需要：
   - 把 `remarkFileReferences` 加进 Rakazo 的插件列表（可做）；
   - 给 Rakazo 的 `components` 加 `dsh-file://` 分支（可做）；
   - **给集群一个「打开文件」端口**（`onOpenFile`）——Reactor 有
     `openCodeViewerSidePane`，但 `BotClusterView` 拿不到，需要从 `App.tsx` 一路透传。
   前两项小，第三项是接线工程。本轮不做。

7. **`image-cache` 的 shims 声明与实现不符**（已修声明）：`set()` 实现收
   `{ url, bytes, isBlob }`，声明写成 `(mime, base64)`。已按实现改正，并补 `peek` /
   `has` / `totalBytes`。

### 7.7 审计给出的后续候选（未做，按性价比排序）

审计还给出 12 项「值得吸收」与 10 项「可选」。按性价比，下一步优先：

| 项 | 上游 | 成本 | 为什么值得 |
| --- | --- | --- | --- |
| 审批快捷键匹配 + 文案助手 | `approval-dock.js:46`、`approval-helpers.js` | 低 | 纯函数；但需先补 `overlay-hooks.hasEscapeLayer` |
| 思考块 Markdown 渲染 | `cells.js:346` | 低 | `MarkdownText` 已在，只改 `ThinkingRow` |
| `@` / `@""` / `/` 触发器解析 | `composer-menus.js:62,126` | 低 | 纯函数，替换现有 `slashPrefix`，顺带支持引号路径 |
| 可重试懒加载 | `retryable-lazy.js` + `import-url.js` | 低 | 只包 `SettingsDialog` 一个入口就见效 |
| 前台审批停靠区 | `approval-dock.js:94,210` | 中 | 需 17 条 `dsb-approval` CSS + `alwaysAllow` 字段 |
| 锚定式权限选择器 | `permission-picker.js:53` | 中 | 需 `select-menu.js` 457 行 + `useAnchoredMenu` 签名升级 |

**明确不值得**（审计结论）：右侧工作区面板全套（Reactor 已有 `PreviewPane`）、
Unified Inbox（无 `roster.inbox`）、统一快捷键（Reactor 已有独立体系）、
3D 头像、Bot Plugins 运行时、Fei 主题、Models 按 provider 编辑（缺宿主端点）、
ANSI 渲染（集群不画工具卡）。

## 8. 第二轮补齐（2026-11-30，用户要求「三个依次做」）

§7.6 记的 3 个未修项，这一轮处理了前两个，第三个判断为不需要。

### 8.1 文件引用 chip —— 已完整接入

§7.6 第 6 条说「零引用」，实际差三步，都做了：

1. **remark 插件入管线**：`markdown.web.tsx` 的
   `remarkPlugins = [remarkGfm, remarkMath, remarkFileReferences]`。
   放最后：前面的解析器把代码/公式/链接切出去后，剩下的才是真正的散文文本，误判最少。
2. **chip 渲染分支**：`MarkdownAnchor` 里加 `markdownFileTarget(href)` 判断，
   命中就渲染 `FileRefChip`。放在 `pageId` / `mentionId` 之前——文件链接最具体。
3. **「打开文件」端口**：`markdownText.js` 加模块级注册表
   （`registerBotFilePort` / `hasBotFilePort`，与 `sidebarBridge` 同构）；
   `BotClusterView` 接 `onOpenFile` prop；`WorkspaceShellLayout` 把它接到
   `handleOpenCodeViewer`，点击落到 Reactor 右侧代码查看器。

**踩的坑（值得记）**：第一版接完 chip 不出现，DOM 里是 `<span>src/foo.ts:12</span>`。
原因是 Rakazo 的 `urlTransform` 用 `sanitizeMarkdownUrl` 白名单校验 href，
`dsb-file://` 不在 `safeProtocols` 里 → 被清成空串 → `MarkdownAnchor` 拿到空 href。
加一行 `|| markdownFileTarget(url)` 放行即可。
**教训**：接自定义协议链接时，渲染分支和 URL 白名单是两处，只改一处等于没接。

另补：`markdown.ts` 加 `markdownFileTarget()` 解析 + `onOpenFile` / `onRevealFolder` props；
`ds-bot-app.css` 加 15 条 `.dsb-file-ref*` 样式（上游 `message-parity.css`）。

**实测**：`See src/foo.ts:12 now.` 渲染出
`<button class="dsb-file-ref" data-file-ref="src/foo.ts" data-file-line="12">`，
带图标与行号；`example.com` / `foo.bar()` 保持纯文本（不误判）。

### 8.2 改动审查数据链路 —— 已接通

§7.6 第 5 条说 `changes` 字段没有生产者。这一轮找到了宿主已有的数据源并接通：

**数据源**：`getTaskSnapshot()` 返回 `ZCodeTaskSnapshot`（= `ZCodeSessionFile`），
同时带 `messages[].turnIndex` 与按 turn 分组的 `fileChanges`。宿主已有
`buildPerTurnChangeSummaries()`（`packages/services/src/session/taskChangeSummary.ts`），
注释就写着「用于在每条 assistant 消息下方显示该轮的文件改动」——主会话在用，Bot 侧没接。

**接线**：
1. `packages/services/src/index.ts` 导出 `buildPerTurnChangeSummaries`（此前未导出）。
2. 新增 `adapters/botTurnChanges.ts`：`readTurnChanges()` 读快照 → 算 per-turn 摘要 →
   建 `messageId → turnIndex` 映射 → 只保留 `fileCount > 0` 的轮次。失败返回 undefined，不影响聊天。
3. **运行时消息没有 `turnIndex`**：`readSessionMessages` 返回的 `info` 只有 `messageId`；
   `turnIndex` 在持久化消息（`ZCodePersistedMessage`）上。所以必须用快照里的
   `messages[].id` / `mergedMessageIds[]` 建映射，再按 `info.messageId` 查。
   （早前直接读 `info.turnIndex` 永远是 undefined，链路看似接通、实际一张卡都没有。）
4. 新增 `adapters/botChatItems.ts`：`toDsBotChatItems(messages, turnChanges, taskId)` 把
   摘要挂到 assistant item 的 `changes` 字段，并带上 `taskId` / `turnIndex` 供审查端点读同一轮。
   只有 assistant 挂——改动归属那轮回复。顺手修正 item id 提取：运行时字段叫 `messageId`，不是 `id`。
5. `DsBotChatItem` 加 `changes` 字段类型（含 `total` / `deleted` 别名，匹配 `ChangesCard` 的读取）。
6. `cells.js` 的 `chatRow`：**单聊 `bot` 分支**与群聊 `post` 分支都传 `changes`。
   早前只有 `GroupMessage`（群聊）读它，而 Bot 的主用法是单聊 → 整个功能不可达。
7. `ChatRows` 合并连续 bot 消息时保留 `changes`（早前只并 `text`，`changes` 被静默丢弃）。
8. **审查内容也按轮次读**：`FeatureGroupsDeps` 新增可选 `readTurnFileChanges` 端口，
   由 `BotClusterView` 从快照聚合「第一次写入前 → 最后一次写入后」的全文并提供。
   `changesSummary` / `changesDiff` 优先用该端口，缺失时才回退到工作区当前 git diff。
   否则卡片显示的是第 N 轮，点进去却审查「当前未暂存改动」，内容会串。
9. **轮询缓存**：`readChat` 每 7.5s 轮询一次，不能每次拉完整快照。用
   「消息数 + 最后一条 messageId + 完成时间」做签名缓存摘要；按 `taskId:turnIndex`
   缓存文件快照。流式过程中 completed 为空，轮次结束写入 completed 时签名变化，正好刷新。

**这一步让 §7.1 做的 `myers-diff` 行级渲染真正可达**：`ChangesCard` → `openChanges`
→ `ChangesReview` → `changesSummary/changesDiff`（按轮次）→ `DiffView`（hunk 折叠 + 行级着色）。

### 8.3 思考块 Markdown 渲染 —— 已接入

`cells.js` 的 `ThinkingRow` 正文从裸 `{ text }` 改成 `h(MarkdownText, …)`。
模型的思考过程常带列表、代码片段、公式，纯文本渲染会挤成一段。
与上游 0.4.3 `cells.js:359-405` 对齐。

### 8.4 审批快捷键 —— 已接入

新增 `vendor/ds-bot-client/approval-shortcut.js`（108 行），移植上游
`approval-dock.js` 的 `matchApprovalShortcut` + `foregroundApprovalsOf`：

- `Enter` = 允许一次、`Escape` = 拒绝；
- 只在「焦点在卡内、无浮层、不在输入框、非 IME 组词、无修饰键」时生效
  （这套条件上游踩过误批权限的坑）；
- `Enter` 时焦点在卡内按钮上则不响应（用户想点那个按钮）。

配套：
- `overlay-hooks.js` 补 `hasEscapeLayer()`（栈非空即真）；
- `enter-key.js` 补 `isImeComposing()`——Safari/Chromium 在 CJK 组词收尾的 Enter 上
  会发 `keyCode === 229` 而 `isComposing` 已为 false，只看后者会把选词回车当成发送。
- `shell/chat.js` 的 `ChatApproval` 挂 `onKeyDown`。

### 8.5 触发器解析 —— 已接入

新增 `vendor/ds-bot-client/composer-trigger.js`（97 行），移植上游
`composer-menus.js` 的 `activeComposerTrigger` + `applyTriggerText`（纯字符串处理，零依赖）。

`adapters/slashCommands.ts` 的 `slashPrefix()` 改用它。早前是自写的
`^\/([a-zA-Z]*)$`，只认纯字母——`/bot-models`、`/v2` 这类带连字符数字的命令
打一半就掉补全。上游用 `[A-Za-z0-9_-]` 取 token。

`@"带空格路径"` 的引号感知解析也一并具备（`fileMentions: true` 时启用），
将来接 `@file` 菜单直接可用。

### 8.6 可重试懒加载 —— 判断为不做

上游 `retryable-lazy.js` 的核心是「从错误消息或 `performance` 资源时间线反查失败的
chunk URL，重试时加 `?retry=N` 击穿 Chromium 的失败模块缓存」。它强依赖
Vite 的 chunk 命名约定（上游用 `/\/settings(?:-[^/?#]+)?\.js/` 这样的正则匹配产物名）。

Reactor 用 rolldown/vite 8，产物命名不同；把这套正则搬过来匹配不上，
等于接了个永不生效的兜底——正是本项目反复踩的「接了但没用」。

**真正有效的是另一件事**：`BotClusterView` 是静态 import
（`WorkspaceShellLayout.tsx:77`），整个 DS-Bot 前端（vendor 约 45.8k 行 + 24 张样式表）
都随主 bundle 进首屏。要优化应该把 `BotClusterView` 改成 `React.lazy` +
`Suspense`——这不依赖 chunk 命名猜测，收益也更直接。

**为什么这轮不做**：它是独立的性能议题，不在「三个依次做」的范围内；
且改懒加载会动 `WorkspaceShellLayout` 的渲染结构，需要单独验证（加载态、
错误边界、集群进出时机）。记为后续项。

### 8.7 第二轮补齐的运行时验证（2026-11-30）

在真实 Electron 渲染进程里用 CDP 执行（不是纯函数单测）：

| 能力 | 输入 / 操作 | 实测结果 |
| --- | --- | --- |
| 消息投影 | 运行时 assistant `messageId=m1` + `turnByMessageId{m1:2}` + 第 2 轮摘要 | item id=`m1`，`changes` 带 `taskId=task-1` / `turnIndex=2` / `total=1` / `deleted=1` |
| 轮次快照聚合 | 同一文件一轮写两次：`a→b`、`b→c` | before=`a`、after=`c`、+1 −1（取第一次前/最后一次后） |
| 审批快捷键 | 卡内非交互焦点 + Enter；再有浮层 | `allow`；有浮层时 `null` |
| 触发器 | `/bot-models`；`@"my file.ts"`（光标在引号内） | `kind=command, query=bot-models`；`kind=mention, quoted=true, query=my file.ts` |
| 思考块 | `**bold** and \`code\`` | 渲染出 `.rk-chat-markdown` + `strong` + `code` |
| 文件引用 | `See src/foo.ts:12 now.` | `button.dsb-file-ref[data-file-ref=src/foo.ts][data-file-line=12]`；`example.com` / `foo.bar()` 不误判 |
| 数学 | `$a^2+b^2$` | 1 个 `.katex` 节点（含 MathML 辅助层） |
| 代码高亮 | ` ```js const x = 1 ``` ` | 2 个 `hljs-*` token，`pre[data-language=js]` |
| 灯箱样式 | 计算 `.dsb-lightbox` | `position:fixed` / `z-index:90` / `rgba(0,0,0,.72)` / `display:grid` |

静态检查：`tsc -p packages/ui` 通过；`oxlint packages/ui/src/bot` 0 warning / 0 error。
E2E：`bot-cluster-ui` **15 passing (44.2s)**（2026-11-30；生产构建通过）。

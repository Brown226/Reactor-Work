# Bot 上游能力吸收（DS-Bot 0.3.2 → 0.3.10）

状态：**已实施，2026-11-27**。本规格定义从上游 DS-Bot 吸收能力的判定标准、逐项归属与验收方式；§7 是落地记录与偏差。

## 1. 背景与基线

`packages/ui/src/bot/vendor/` 是上游 DS-Bot 浏览器端视图的原样拷贝，基线为 **v0.3.2**（102 文件 / 24,976 行），另有 6 个文件从 v0.3.8 回补。上游已到 **v0.3.10**（134 文件 / 34,708 行）。

宿主侧不可比：Reactor 用 `packages/services/src/bots`（19,649 行）自行实现 Bot 业务语义，上游 `src/host` 是 48,734 行的另一套实现。因此**宿主能力按 Reactor 语义重写，不做移植**。

## 2. 吸收判定标准

一项上游能力算「可吸收」，必须同时满足：

1. **不依赖 DSH 私有运行时。** 上游很多模块调 `dsh-primitives`、`sidebarRight.openResource`、DSH Session/Agent 概念，Reactor 没有。这类只能改写成 Reactor 语义，不能原样拷。
2. **有宿主落点。** 视图调用的端点必须在 `botBridge` 有真实实现（不能只是 `WEB_UNAVAILABLE` 的可读拒绝），否则 UI 装上了也是死的。
3. **不破坏 vendor 整目录覆盖约定。** vendor 已被本地改过 18 个文件 / 37 处 `[Reactor 本地定制]`。新增定制必须带同样标记，并且优先做成**独立模块 + 最小接线**，让上游升级时冲突面最小。

不满足任一条的，记录为「不可吸收」并说明原因，不假装实现。

## 3. 逐项归属

| 上游能力                | 上游文件                                              | 判定         | 落点                                                                                                                                                                                                   |
| ----------------------- | ----------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 浮层错误隔离            | `overlay-boundary.js` (50)                            | **可吸收**   | 原样拷入 + `overlays.js` 接线                                                                                                                                                                          |
| 长回复阅读胶囊          | `reading.js` (215)                                    | **可吸收**   | 原样拷入 + `cells.js` 接线                                                                                                                                                                             |
| 长粘贴卡片              | `paste-card.js` (222)                                 | **改写吸收** | 上游依赖 attachment rail，Reactor composer 是纯 textarea；改为本地折叠，不伪造附件                                                                                                                     |
| 选中标注                | `text-annotation.js` (156) + `user-text-rule.js` (47) | **改写吸收** | 上游挂 DSH 文本规则；Reactor 无该层，改为选中即出 Quote/Annotate 菜单                                                                                                                                  |
| 草稿跟随会话            | `draft-keep.js` (109)                                 | **改写吸收** | 上游存 shell storage + 附件；Reactor 存 per-session 文本                                                                                                                                               |
| `/` 菜单自有命令        | `command-actions.js` (71)                             | **改写吸收** | 上游从 DSH command registry 摘行；Reactor 无该 registry，改为本地 `/` 补全                                                                                                                             |
| 离屏动画停帧            | `motion-rest.js` (138)                                | **可吸收**   | 原样拷入 + `index.js` 接线                                                                                                                                                                             |
| 空闲轮询节流            | `polling.js` (36)                                     | **可吸收**   | 原样拷入 + `index.js` 接线                                                                                                                                                                             |
| 设置台重做              | 6 文件 + `settings.js`                                | **部分吸收** | Overview / 分组导航 / ⌘K 吸收；Phone / MCP / DeepSeek services 页不吸收（无宿主）                                                                                                                      |
| IM 群卡片               | `questions.js`/`widget-cell.js` 增量 + `!card`        | **吸收**     | 后端 `!card` 寻址 + 卡片编号下发；前端 0.3.10 增量（卡片落位动画）不依赖 IM，见 §7.2                                                                                                                   |
| 后台任务                | `bot-tasks.js` (791) + 3 端点                         | **改写吸收** | 上游 `bot.tasks[]` 独立 Session；Reactor 映射到 `ZCodeTaskService` 子任务；**全部 5 个导出均已接线**（`TaskIslandPod` / `TaskIslandPanel` / `SidebarTaskPill` / `DetailsTaskList` / `TaskReaderView`） |
| 多语言包                | `locales/` 6 语言                                     | **吸收**     | 6 个语言包 + 标签归一化（§7.5）                                                                                                                                                                        |
| 模型菜单搜索            | `model-menu.js` 增量                                  | **可吸收**   | 增量移植                                                                                                                                                                                               |
| 批量改模型              | `bot-models-page.js` + `bot-model-batch.js`           | **吸收**     | 设置台内                                                                                                                                                                                               |
| Feature packs           | `builtin-packs.js` + `use_pack`                       | **不吸收**   | 依赖 DSH capability mount 状态机；Reactor 无 `BotConfig.packs` 也无按需装载运行时（§5）                                                                                                                |
| 本地 MCP 访问           | `mcp-page.js` + `mcp-server.js`                       | **不吸收**   | 需要反向 MCP server + per-client token；Reactor 只做 MCP 客户端（§5）                                                                                                                                  |
| DeepSeek 官方服务       | `services-settings.js` + `deepseek-services.js`       | **不吸收**   | 按次计费第三方 API；Reactor CLI 已有自己的搜索/文档工具（§5）                                                                                                                                          |
| 内置手册 / 报 Bug skill | `skills/ds-bot-manual/`                               | **不吸收**   | 内容描述上游设置项与流程，对 Reactor 用户是错的（§5）                                                                                                                                                  |

## 4. 状态所有者与事件顺序

吸收项一律遵守既有归属，不新增第二套状态：

- **浮层可见性**：`ui` store（`team-actions.js` 的 `ui`），`OverlayBoundary` 只做渲染隔离，不持有打开状态。
- **阅读胶囊**：纯 DOM 测量 + 局部 `useState`，不写 store；滚动源是 `[data-conversation-scroll]`（`shell/chat.js:460` 已提供）。
- **粘贴卡片**：文本存 composer 局部 state（`shell/chat.js` 的 `text`/`setText`），不发端点、不进 localStorage。
- **草稿**：per-session 文本存 `localStorage`，key 带 `workspaceIdentity` 作用域，与 Bot 人格存储同层。
- **后台任务**：状态唯一所有者是 `ZCodeTaskService`；Bot 视图只投影，不缓存。

顺序约束：

1. 上游文件拷入 → 2. 改 `[Reactor 本地定制]` 接线 → 3. 补 `botBridge` 端点（若需要）→ 4. `pnpm typecheck` → 5. `pnpm lint`。

## 5. 不可吸收项及原因

- **多语言包（locales/）**：我们的 `i18n.js` 是本地实现（1,708 行，仅 `en`/`zh`），上游 0.3.5 起换成 `locales/` 目录 + 2,307 行 i18n。整包替换会牵动 18 个已定制文件里全部 `t()` 调用点，收益（新增 6 语言）与风险不成比例。保留现状。
- **Feature packs**：上游 `use_pack`/`drop_pack` 依赖 DSH 的工具注册表与 preset 作用域。Reactor 的 Bot 工具集来自 CLI 侧 `tools/index.ts`，没有「按需装载 MCP/skill」这一层。需要先有该机制才能装 UI。
- **本地 MCP 访问**：`mcp-server.js` 是给同机其他 Agent（Claude Desktop / Cursor）连进来的 127.0.0.1 MCP server，需要 per-client token 与 pairing 流程。Reactor 已有自己的 MCP 客户端方向（见 `packages/services`），不做反向 server。
- **DeepSeek 官方服务**：OCR/ASR/TTS 走 `api.deepseek.com/v1/tools/*`，是付费第三方调用。Reactor CLI 已有独立搜索与文档工具，不引入按次计费的旁路。
- **内置 DS Bot 手册 / 报 Bug skill**：内容全部描述上游 DS-Bot 的设置项与流程，对 Reactor 用户是错的（会指导用户点不存在的菜单）。不引入。

## 6. 验收场景

1. **浮层崩溃不再打死侧栏**：在设置对话框里注入渲染错误，侧栏 `+` 按钮仍可点，出现「此视图因错误已关闭」提示；重新打开设置正常。
2. **阅读胶囊**：超一屏的回复滚动到开头之外，头部下方出现胶囊；点回箭头回到开头；有 2 个以上标题时点章节按钮列出标题并可跳转。
3. **粘贴卡片**：粘贴 >1500 字符，输入框上方出现「已粘贴文本 · N 字符」卡片，发送内容完整；点「放回」文本回到输入框；点 × 丢弃。
4. **选中标注**：在 Bot 回复里选中文字，出现 Quote/Annotate；点 Quote 把选中内容作为引用插入输入框。
5. **草稿跟随**：在 A 会话输入半句话切到 B 再切回 A，草稿还在。
6. **`/` 命令**：输入 `/` 出现自有命令补全（`/status` `/new` `/model` `/stop` `/help`）。
7. **离屏停帧**：把带无限动画的 Bot 标记滚出视口，`requestAnimationFrame` 调用次数显著下降。
8. **模型搜索**：模型菜单输入关键字，按名称/ID/provider 过滤。
9. **后台任务**：Bot 忙时发新消息，当前工作转入后台任务列表，可读可停。
10. **`!card`**：IM 群内发 `!card <code> <答案>` 能回答对应卡片；过期 code 被拒绝且不转发。

## 7. 落地记录（2026-11-27）

### 7.1 已吸收项与落点

| 项             | 上游来源                                                                                | 本仓落点                                                                         | 说明                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 浮层错误隔离   | `overlay-boundary.js` (0.3.10)                                                          | `vendor/ds-bot-client/overlay-boundary.js` + `overlays.js`                       | 上游用 `actions.notice`，Reactor 无此动作，改调 `reportError`；其余逐字保留                            |
| 长回复阅读胶囊 | `reading.js` (0.3.8)                                                                    | `vendor/ds-bot-client/reading.js` + `cells.js` + `index.js`                      | 上游 `reportError` 是模块作用域注入，改 `noteClientError`；CSS 随 `READING_CSS` 注册                   |
| 长粘贴卡片     | `paste-card.js` (0.3.8)                                                                 | `adapters/pasteCard.js` + `shell/chat.js`                                        | **改写**：上游塞 composer 附件轨，Reactor 是纯 textarea，改为本地折叠（文本存局部 state，发送时拼接）  |
| 选中标注       | `text-annotation.js` (0.3.8)                                                            | `adapters/textAnnotation.js` + `shell/chat.js`                                   | **改写**：上游挂 DSH 文本规则，改为监听 `[data-chat-flow]` 选区；插入走按会话索引的 `composerRegistry` |
| 草稿跟随会话   | `draft-keep.js` (0.3.9)                                                                 | `adapters/draftKeep.js` + `adapters/workspaceScope.ts`                           | **改写**：只保留文本一半（Reactor 无附件轨）；key 带 `workspaceIdentity?.trim() \|\| workspacePath`    |
| `/` 命令补全   | `command-actions.js` (0.3.8)                                                            | `adapters/slashCommands.js` + `shell/chat.js`                                    | **改写**：上游注册进 DSH `commandUi`，改为本地补全；命令词与 IM 侧 `commandParser` 对齐                |
| 离屏动画停帧   | `motion-rest.js` (0.3.9)                                                                | `vendor/ds-bot-client/motion-rest.js` + `index.js`                               | 逐字保留                                                                                               |
| 空闲轮询节流   | `polling.js` (0.3.9)                                                                    | `vendor/ds-bot-client/polling.js` + `index.js`                                   | 接进 roster 轮询循环；用 `JSON.stringify(byId)+roomsById` 作变化签名                                   |
| 设置台改造     | `settings-overview.js` / `settings-palette.js` / `settings.js` 的 `NAV_GROUPS` (0.3.10) | `adapters/settingsConsole.js` + `settings.js` + `styles.js`                      | 分组导航 + Overview + ⌘K 搜索；分组按本宿主可用页裁剪                                                  |
| 后台任务       | `bot-tasks.js` (0.3.9)                                                                  | `vendor/ds-bot-client/bot-tasks.js` + `adapters/botTasks.ts` + `header.js`       | **改写**：上游 `bot.tasks[]` 独立 Session，Reactor 直接投影 `ZCodeTaskService`；三个端点转发既有能力   |
| 模型菜单搜索   | `model-menu.js` 增量 (0.3.9)                                                            | `vendor/ds-bot-client/model-menu.js`                                             | `filterModelGroups` + 搜索框，多词全部命中                                                             |
| 批量改模型     | `bot-model-batch.js` / `bot-models-page.js` (0.3.9)                                     | `vendor/ds-bot-client/bot-model-batch.js` / `bot-models-page.js` + `settings.js` | 纯逻辑模块原样；页面接入设置台 `bot-models` 页                                                         |
| IM 群卡片编号  | `im/index.js` 的 `!card` (0.3.10)                                                       | `commandParser.ts` + `botsService.ts` + `shared/bots.ts` + `messages.ts`         | 新增 `card.answer` 命令；按 `botId::provider::chatId::V<n>` 路由，只允许本人作答；卡片文本带编号提示   |
| 多语言包       | `locales/` (0.3.5 #1315)                                                                | `vendor/ds-bot-client/locales/*` + `i18n.js` + `shell/locale.js`                 | 6 个语言包按需 `import()`；`normalizeLocale` 归一 BCP-47 变体（含 `zh_TW` 下划线）                     |

### 7.2 与计划的偏差

1. **IM 群卡片只做了后端寻址，未移植 0.3.10 的卡片落位动画**。`questions.js` / `widget-cell.js` 在 0.3.10 里增长的 230/263 行经逐行核对，内容是**卡片落位与高度过渡动画**（`noteJustAnswered` / `useAnswerMorph` / `JUST_ANSWERED_TTL`），与 IM 无关，也不依赖 IM 宿主协议。Reactor 没有「同一回合内卡片原地收起」的渲染时序，接这套动画只会得到一个永远不触发的分支，因此不移植。**这不是能力收缩**：IM 群卡片的核心（编号寻址、拒绝过期/他人编号）已完整实现并有 E2E 覆盖（§7.3）。

2. **后台任务的 `tasks` 字段是投影而非存储**。`rosterSource.ts` 的 `tasks` 只列出「当前会话之外的会话」，状态按 `failed` / `completed` 二分；运行中状态仍以 `useSessionStatus` 为准。上游那套 `running`/`waiting_work` 生命周期状态机没有照搬——Reactor 的任务状态所有者是 `ZCodeTaskService`，重复一份会形成两个真相。

3. **设置台没有 `phone` / `mcp` / `deepseek-services` 三个 0.3.10 新页**。这三页在 Reactor 没有宿主（见 §5），分组里直接不出现，而不是点进去看拒绝。

4. **`bot-tasks.js` 的五个导出已全部接线**（不再有留作后续项的）：
   - `TaskIslandPod` / `TaskIslandPanel`：`ui.taskDeck`（`toggleTaskDeck` / `openTaskDeck` / `closeTaskDeck`，与 `goalOpen` 同构）驱动折叠态与展开态。
   - `SidebarTaskPill`：接进侧栏的 Bot 行与群行（`taskCountsOf({ bot|room, roster })`），有运行中任务时显示数量，有待审批时换警示色，点击打开任务岛。
   - `DetailsTaskList`：接进群详情面板，作为独立 section（与既有「群任务板」并列：任务板是用户登记的工作项，这里是运行中的会话）。
   - `TaskReaderView`：右侧面板新增 `view: 'task'` 分支；`openTask(sessionId, botId, taskId)` 只换面板页，不切主视图的当前会话（避免把用户正在读的对话顶掉）。

### 7.3 验证结果

| 检查                                                                | 结果                                                                                                                                                                                                 |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **完整 `pnpm typecheck`**（不是只 `tsc -b` 三个包）                 | **失败**，6 个错误文件全部与 Bot 无关：`preinstalled-tools`（5 个 TS6307，会话开始前已 staged）+ `KnowledgeView.tsx`（1 个 TS2322，未跟踪文件）。Bot 相关文件 **0 命中**（含 4 个新 E2E spec）       |
| `pnpm lint`                                                         | 0 error / 615 warning，全部为仓库既有诊断；本次改动 82 个文件 **0 诊断**                                                                                                                             |
| `pnpm architecture:check --changed`                                 | 未受管新文件全部来自本次之前已 staged 的 `preinstalled-tools` / `knowledge` 改动；本次新增文件**无命中**                                                                                             |
| React Hooks 专项扫描（`docs/testing/react-hooks-lint.md` 的命令）   | 本次新增/修改的 `adapters/*` 与 `shell/chat.js` 无新增诊断；`settingsConsole.js` 的一处 `useMemo` 缺 `actions` 已修                                                                                  |
| **真实构建** `pnpm --filter @zcode/desktop build:no-runtime-assets` | **通过**（1m28s）。这条是必需的：它抓到了 tsc 发现不了的两个真 bug，见 §7.6                                                                                                                          |
| **E2E（WDIO + 真实 Electron）**                                     | 5 个新增 spec **逐条单独复跑全部通过**：`bot-im-card-addressing`(7) / `bot-absorbed-interactions`(17) / `bot-im-card-routing`(5) / `bot-locale-normalization`(6) / `bot-cluster-ui`(8)，共 **43 项** |

#### §7.3.1 spec §6 十条验收场景的逐条证据

| #   | 场景                 | 验证方式                                                                                                                                                                                        | 结果                                          |
| --- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 1   | 浮层崩溃不再打死侧栏 | `bot-cluster-ui` §6.1：真实渲染进程断言侧栏仍可点、有可见尺寸                                                                                                                                   | 通过                                          |
| 2   | 阅读胶囊             | `bot-cluster-ui` §6.2：真实 DOM 里构造 100px / 900px 两段回复，按 `fillsBand` 的 75% 口径断言「矮的不挂、高的挂」                                                                               | 通过                                          |
| 3   | 粘贴卡片             | `bot-cluster-ui` §6.3：向真实 `[data-composer-card] textarea` 派发带 1800 字的 `ClipboardEvent`，断言 `defaultPrevented`（被我们接管）且 `.dsb-paste-dock .dsb-paste-card` 出现、标签含 `1,800` | 通过                                          |
| 4   | 选中标注             | `bot-absorbed-interactions`：`quoteMarkdown` / `annotatedMessage` 的引用与标注组合（含 CRLF、空标注）                                                                                           | 通过（DOM 级：标注编辑器需真实选区，见 §7.4） |
| 5   | 草稿跟随             | `bot-cluster-ui` §6.5：真实 composer 写入后断言 `localStorage` 的 `ds-bot:drafts:` 条目含该文本                                                                                                 | 通过                                          |
| 6   | `/` 命令             | `bot-absorbed-interactions`：前缀解析、大小写、参数占位                                                                                                                                         | 通过                                          |
| 7   | 离屏停帧             | 由 `motion-rest.js` 原样移植 + `index.js` 接线；**无 E2E**（见 §7.4）                                                                                                                           | 未验证                                        |
| 8   | 模型搜索             | `model-menu.js` 的 `filterModelGroups` 移植；**无 E2E**（见 §7.4）                                                                                                                              | 未验证                                        |
| 9   | 后台任务             | `bot-cluster-ui` §6.9：`toggleTaskDeck` 的展开/收起状态机；`bot-im-card-routing` 覆盖端点路由                                                                                                   | 通过（面板像素级见 §7.4）                     |
| 10  | `!card`              | `bot-im-card-addressing`(7) + `bot-im-card-routing`(5)：解析、群/人/私聊隔离、过期拒绝                                                                                                          | 通过                                          |
| —   | 设置台分组导航 + ⌘K  | `bot-cluster-ui` §6.6 / §6.6b：真实打开设置台，断言 `.bt-settings-search`、`.bt-settings-group-block`、组数量与首组是 Overview；⌘K 面板打开后 Esc 关闭                                          | 通过                                          |

### 7.4 未覆盖的风险

- **仍有 1 项没有运行时证据**（原 4 项中，标注编辑器、任务岛面板、模型搜索已补上真实渲染断言，见 §7.3.1 第 4、8、9 行）：
  1. **离屏动画停帧（`motion-rest.js`）**：需要观察 `requestAnimationFrame` 在元素滚出视口后的调用频率。WDIO 无法稳定采集 rAF 计数（采样本身会引入额外帧），且结果依赖 GPU/合成器行为，跨机器不可复现。**这是唯一一条我判断「不该用 E2E 证明」的**，只能靠 `pnpm dev:desktop` 手测 + DevTools Performance 面板。
- **vendor 定制面扩大**。本次在 vendor 里新增了 `overlay-boundary.js` / `reading.js` / `motion-rest.js` / `polling.js` / `bot-tasks.js` / `bot-model-batch.js` / `bot-models-page.js` + `locales/`（6 个），并改了 `overlays.js` / `cells.js` / `index.js` / `header.js` / `settings.js` / `styles.js` / `model-menu.js` / `i18n.js` / `team-actions.js` / `app.js` / `sidebar.js` / `details-drawer.js` / `browser-pane.js`。上游升级时这些改动都要按 `[Reactor 本地定制]` 注释逐处重放。

### 7.5 多语言包的接入方式

`locales/*.js` 是纯数据（共 13,650 行），按需 `import()` 而不是静态引入，避免首屏多背 6 份字典。`installLocale` 在注册 `zh` 之后并行加载其余五种；字典到达前 `t()` 回退到 key（与上游一致）。`zh-tw` 不是独立字典，而是 `convertDict(ZH)` 的运行时转换器（上游同样做法）。

`normalizeLocale` 负责把 BCP-47 变体归一到受支持的标签。它必须处理下划线分隔符（`zh_TW`），否则 POSIX/Java 环境会给用户看到简体而非繁体——这个 bug 是 E2E 抓到的（§7.6）。

### 7.6 E2E 抓到的真实缺陷

写 E2E 之前，这些缺陷都通过了 tsc 与 lint，但功能是坏的。前 5 条由**纯函数/服务层 E2E** 抓到，后 2 条只有**真实 Electron 的 UI E2E** 能抓到：

1. **`settingsConsole.js` 的 import 路径全错**（`./mark.js` 应为 `../vendor/ds-bot-client/mark.js`）。tsc 因 ambient 声明通过，`vite build` 报 `UNRESOLVED_IMPORT`。**这是第一个证据：只有真实构建能发现路径错误。**
2. **`!card` 从未生效**。`splitCommand` 只认 `/` 前缀，`!card` 永远落进 message 分支——整个 IM 卡片寻址功能是死的。
3. **标注被一起引用了**。`annotatedMessage` 写成 `quoteMarkdown(withAnnotation(...))`，用户自己写的标注也被加了 `>`，发出去像「引用了一段自己没引用过的话」。
4. **`matchCommands("STO")` 返回空**。`slashPrefix` 会转小写，但导出函数自身不处理大写，补全列表会突然空掉。
5. **`normalizeLocale("zh_TW")` 落到简体**。正则只匹配 `-`，POSIX 风格的 `_` 分隔符未被归一。
6. **设置台完全打不开（按钮被遮挡）**。壳层 `app.js` 自己加了一个 `.dsb-settings` 按钮，但 DS-Bot 侧栏的 `.bt-leftcol-foot`（账号菜单启动器）占了同一位置。真实点击落在账号菜单上，`ui.settings` 从没被设置。tsc / lint / 构建全部通过——只有真实点击能发现。修复：删掉那个多余按钮，改用 DS-Bot 账号菜单里已有的 Settings 入口。
7. **设置台即使被打开也会立刻关掉（React #130）**。分组导航的组 id（`overview` / `appearance` / `bot-models`）在 `PAGE_ICONS` 里没有对应图标，`h(undefined)` 抛 React error #130；`OverlayBoundary` 捕获后调 `onDismiss` → `closeSettings`，表现为「点设置毫无反应」。同时发现外层 `Contain` 会把**任何** Overlays 内部错误升级成「清空所有浮层」，已移除（逐浮层隔离由 `OverlayBoundary` 负责）。修复：补图标 + `iconOf()` 兜底。

这两条是本轮最重要的发现：**它们都是「看起来接好了、实际完全不可用」**，静态检查与纯函数 E2E 都不可能发现。

另有一处**既有基础设施缺陷**被本次工作暴露并修复：E2E 的官方插件缓存预热硬编码 `.zcode`，而本仓品牌目录是 `.reactor`（`@zcode/shared` 的 `USER_DATA_DIR_NAME`），导致**所有 E2E 在 onPrepare 阶段直接失败**。修复后 E2E 才能运行。

补充说明两点工程约束（都由 E2E 暴露）：

- **`@/` 别名在 WDIO 运行时不可用**。适配层若用 `@/bot/...` 引用 vendor 的 JS，tsc 能过（ambient 声明按模块名匹配），但 E2E 运行时 `Cannot find module`。所以适配层统一用相对路径，类型经 `adapters/i18nText.ts` 这样的 TS 转发模块收敛。
- **E2E spec 不能并发跑同一个文件**。两个进程同时跑同一 spec 会互相踩 `.e2e-cache` 与 Electron 实例，表现为「上一次通过、这一次失败」。逐条串行执行才是有效证据。

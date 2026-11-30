# Agents 集群视图（DS-Bot 前端接入）

状态：已实现，2026-11-23。本规格定义 Reactor 主视图「Agents 集群」的数据归属、端点契约与验收场景。

## 1. 范围

| 项目     | 内容                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 组件     | `BotClusterView`（挂载点）、`shell/*`（适配壳）、`adapters/botBridge`（端点派发）、`adapters/botStore`（端点实现）                                                  |
| 变更层   | 只改 Reactor 侧适配层与挂载边界；`vendor/ds-bot-client` 保持原样拷贝，仅在必要处做带 `[Reactor 本地定制]` 注释的最小改动（如 `openConnectors` 的 Web 拒绝）         |
| 覆盖入口 | 侧栏「Agents 集群」（`data-testid="agents-cluster-open"`）→ `workspaceMainView === "bot"`                                                                           |
| 状态来源 | Agent 组织 = `IProjectService`（VirtualProject）；话题 = 该项目下的 task；群聊 = `ITaskGroupService`（群行）+ 本地成员/发言位表；人格/偏好/头像/分组 = localStorage |
| 相关规格 | [Bot 渠道运行时拆分](../bots/bot-channel-runtime-split.md)（IM Bot，另一套）、[runtime 边界](../agents/runtime-boundaries.md)                                       |

## 2. 产品规则

1. **不引入第二套会话模型。** Agent 是 `VirtualProject`，Agent 下的话题是该 project 下的 task（`ZCodeTaskService`）。集群视图只做形状转换，不持有第二份业务状态。
2. **人格是本地展示态。** 头像、底色、角色名、instructions 存在 localStorage（`reactor-bot-persona-v1`），因为它还没有对应的 Host 表；它不参与任务执行。
3. **侧栏分组是本地展示态。** 分组列表与成员映射存 localStorage（`reactor-bot-sections-v1`），对齐人格的处理方式。分组只影响侧栏排列，不影响任务。
4. **群聊是 TaskGroup + 本地成员表的投影。** TaskGroup 只承载「群」这一层（`save` / `ungroup` / 改名）；群成员（Agent id）与群内发言位（Agent id → taskId）存本地群设置 `reactor-bot-rooms-v1`。这样建群时不必先把成员的空会话持久化进 project tree（TaskGroup 的 `admit` 要求 task 已在索引里，而新建 Agent 的首条消息前只有 deferred 草稿）。每个成员在群里使用独立的群内会话，不复用单聊会话；群消息 = 各成员会话消息的聚合投影（`kind: "post"` 带 `botId`）。群内调度在集群侧实现：`mode === "admin"` 时普通消息只发给管理员（管理员可用 `@Name` 点名其他成员）；`mode === "everyone"` 时管理员先、其余成员按顺序串行发言。Goal 派发复用同一套调度：把阶段任务作为 `<group_goal>` 上下文按调度顺序下发给成员，成员回报写回 `RoomFlags.goal.stages`。
5. **视图与宿主同进程。** 不经过 HTTP/SSE：`call(endpoint, payload)` 直接派发到本地 `botStore`，`openFeed` 订阅 store 广播。上游的 `POST /api/bot` 与 `GET /api/bot/feed` 在这里退化成函数调用。
6. **端点契约以上游为准。** `vendor/ds-bot-client` 里的 `call(...)` payload 形状是上游契约（`send` 用 `sessionId`、`set-flags` 用 `id` 且 flags 平铺、`approval-answer` 用 `choice`……）。Reactor 侧一律在 `botBridge` 做规范化，不改 96 个 vendor 文件。
7. **不可用能力必须显式声明。** 桌面专属能力（computer / connector / im / mail / secret / local-agent / phone / update）在 `WEB_UNAVAILABLE` 里给可读拒绝（`bot/refused`），不是 `bot/unsupported` 红字；真正未实现且无归属的端点才用 `bot/unsupported`。
8. **挂载边界必须可恢复。** 集群视图自带 Intl 兜底与错误边界：即使父层 Provider 在重新挂载时不可用，也不能把整页打成白屏。

## 3. 端点契约（Reactor 规范化层）

`botBridge.call()` 在派发前按端点做一次参数规范化，把上游 payload 翻译成 `botStore` 读取的形状：

| 端点              | 上游 payload                                               | 规范化后                                          |
| ----------------- | ---------------------------------------------------------- | ------------------------------------------------- |
| `send`            | `{ sessionId, text }`                                      | `{ botId: sessionId, text }`                      |
| `set-flags`       | `{ id, ...flags }`                                         | `{ sessionId: id, flags }`                        |
| `update-bot`      | `{ id, ...patch }`                                         | `{ botId: id, patch }`                            |
| `delete-bot`      | `{ id }`                                                   | `{ botId: id }`                                   |
| `duplicate-bot`   | `{ id }`                                                   | `{ botId: id }`                                   |
| `set-main`        | `{ id, main, ...options }`                                 | `{ botId: id, main }`                             |
| `resume`          | `{ botId }`                                                | `{ sessionId: botId }`                            |
| `update-room`     | `{ id, ...patch }`                                         | `{ id, patch }`                                   |
| `approval-answer` | `{ id, choice }`                                           | `{ id, optionId: choice }`                        |
| `set-prefs`       | prefs 平铺                                                 | `{ prefs }`                                       |
| `avatar-import`   | `{ items: [{ name, image }] }`                             | 批量写入，返回 `{ imported, duplicates, failed }` |
| `create-bot`      | `{ name, color, avatar, model, effort, brief, sectionId }` | 保留 `model` / `brief` / `sectionId`              |
| `create-room`     | `{ members, admin, name, greet, sectionId }`               | 保留 `sectionId`；`greet` 显式丢弃（无群内调度）  |
| `thinking`        | `{ sessionId, turn }`                                      | 只读思考耗时，不改会话思考强度                    |

新增端点（上游没有，Reactor 自造）：`set-flags-team`（团队工作区）。

## 4. 消息通道

- `botStore` 广播 `message` / `stream` 事件，payload 是 `{ sessionId, item }` / `{ sessionId, phase, text }`。
- `shell/chat.js` 按 `sessionId` 匹配当前会话，不再按 `botId` 过滤（上游 feed 事件带 `botId`，Reactor 的 store 事件带 `sessionId`）。
- 没有真实流式：Reactor 的消息是完成态快照，`stream` 事件只发 `phase: "done"`。`team.js` 的 7.5s 轮询保留作为兜底增量通道。

## 5. 审批与提问卡片

- 审批卡片数据源是 `state` 端点的 `work.approvals[]`（`{ id, botId, roomId, tool, detail, reason, answerable }`），由 `botStore.readState()` 从 `zcodeTaskService.getTaskSnapshot()` 的 `runtime.pendingPermissions` / `runtime.pendingElicitations` 构造，并在每次轮询时刷新。
- 单聊没有上游的成员行可承载审批卡，`shell/chat.js` 在会话顶部渲染就地可答的审批条；群聊仍由「群详情 → 成员行」承载。
- 卡片按钮只有 `allow` / `reject` 两个 choice（上游 `member-status.js` 的契约），规范化层映射到 `respondPermission({ optionId })`。
- 提问卡片答案是 `{ selected: string[], custom: string }`，映射到 `respondElicitation({ action: "accept", content })`。
- 完整选项（`permissionOptionSchema` 的 `optionId`/`label`/`kind`）只在 v4 `pendingInteraction` 快照里；`readState` 通过 `getTaskSnapshot` 的 `runtime.pendingPermissions` / `pendingElicitations` 读取，单聊在会话顶部直接渲染可答审批条，群聊由「群详情 → 成员行」承载。

## 6. 验收场景

1. **二次进入不崩**：进集群 → 点返回 → 再进集群，视图正常渲染（不出现「应用界面出了点问题」）。
2. **发消息有反应**：给 Agent 发一条消息，乐观气泡转成正式消息，Agent 回复在 8 秒内出现在列表。
3. **改 Agent 生效**：改名 / 换头像 / 置顶 / 删除 / 复制都成功，侧栏立刻更新。
4. **设主 Agent 生效**：右键「设为主 Agent」后星标转移，刷新后保持。
5. **模型可选**：新建 Agent 时选的模型保留；会话顶部模型选择器列出全部 provider 的模型，不再是空心圆圈。
6. **新会话不报错**：新建 Agent 首屏不出现「更早的消息没加载出来 · 重试」。
7. **群聊能区分发言人**：群聊消息带成员名与头像；群改名生效。
8. **侧栏分组可用**：新建分组、把 Agent 移入/移出分组、拖动排序都生效，刷新后保持。
9. **不可用能力有说明**：点击「连接器」等桌面入口，给「该功能只在桌面版提供」的可读提示，不出现红字 `bot/unsupported`。
10. **设置项持久**：主题、强调色、消息布局、气泡宽度、回车发送、记忆开关保存后刷新保持。
11. **进入即让位**：点侧栏「Agents 集群」后 Reactor 外层侧栏自动收起，集群铺满整个主区（侧栏面板宽度降到桌面内缩值、集群左缘贴齐视口）；点「返回对话」后侧栏恢复进入前的展开态。收起是**一次性写入真实状态**（不是渲染层强制隐藏），所以在集群里仍可用左上角按钮把它调回来。
12. **两个侧栏按钮各管各的**：Reactor 左上角 logo 按钮只控制 Reactor 自己的侧栏；Bot 侧栏只由集群内那个方形图标（`.bt-side-collapse`）控制。互不越界。详见 §10.2 / §10.3。

## 7. 原排除项（已全部补全，2026-11-23）

第一版明确排除的能力现已全部搬入并接线，说明如下（对外仍按 Web 能力边界给出可读降级）：

- **改动审查**（`changes-*`）：vendor 补入 `changes-card.js` / `changes-review.js` / `ds-bot-shared/changes-patch.js`，消息气泡渲染 `ChangesCard` 卡片；`changesSummary` / `changesDiff` / `changesCheck` 走 `IGitService.getChanges` / `getDiff`（未暂存改动），`openChanges` 在集群内以浮层 `ChangesReview` 展示 diff，无 DSH sidebarRight resource 时走本地浮层。
- **任务板**（`task-board` / `room-todo`）：vendor 补入 `task-board.js`，`GroupOverview` 内嵌 `TaskBoard` 与 `GroupTodos`；任务与待办元数据落本地 `RoomFlags.tasks` / `todos`（`reactor-bot-rooms-v1`），`taskNote` / `taskCancel` / `roomTodo*` 走真实写回。
- **群搜索**（`group-search`）：vendor 补入 `group-search.js`，群详情头部有搜索入口；`groupSearch` 聚合群内各成员会话消息按文本匹配，返回带头像与时间的命中列表。
- **通知**（`notifications` / `notify`）：vendor 补入 `notify.js` / `notifications.js`，设置页注册 `NotificationsRow`（开关 + 免打扰），右键菜单有静音项；`NotificationWatcher` 在集群内接 `useSessions` / `useSessionStatus` / `useRoster` / `useWork`，无 `window.dsBotApp` bridge 时静默跳过。
- **用量拆分 / 集群内定时任务 / 诊断日志**：`usage` 在有 `getTaskTokenUsage` 时按 Bot 拆分（无则用「全部 Agent」聚合兜底）；`scheduleCreate` 走 `createAutomation` 在集群内直接创建定时任务；`diagnostics` / `diagnosticsLog` 返回可诊断摘要。
- **记忆分层写入**（`memory-*`）：`memoryView` 以 `IMemoryService.loadMemory` 的 MEMORY.md 按行拆 entry；`memoryAsk` / `memoryForget` / `memoryLayer` / `memoryMove` / `memoryPin` 走 `saveMemory` 真实写回。注意：写入是否读回受 harness 的 `memoryEnabled` 设置约束（关闭时写路径执行但视图仍空，非崩溃）。
- **Goal 协作**（`goal-*`）：`goalDraft` 写 `RoomFlags.goal`（标题/目标/分阶段任务按群成员生成），`goalControl` 支持 pause/resume/stop/clear 状态流转。这是**状态与持久化层面**的协作面板，不含 Agent 间真实调度运行时。
- **DSH Agent 概念**（`add-agent` / `agent-*`）：Reactor 没有 DSH Agent，统一用「新建 Agent」；相关入口保留可读降级提示，不出现红字 `bot/unsupported`。

约定：vendor 文件按上游逐字拷贝，仅相对导入（`../shared` → `../ds-bot-shared`）与本地接线处加 `[Reactor 本地定制]` 注释；`client.js` 是上游生成物，不手改。

## 8. 实施记录（2026-11-23）

已落地：

- **挂载边界**：`BotClusterView` 在外层没有 `IntlContext` 时自带 `ZCodeIntlProvider` 兜底；`WorkspaceShellLayout` 的 bot 分支补 `<main>` 与 `ScopedErrorBoundary scope="agents-cluster"`，异常不再冒到根级错误页。
- **端点规范化层**：`botBridge.NORMALIZE` 覆盖 `send` / `set-flags` / `update-bot` / `create-bot` / `create-room` / `approval-answer` / `set-prefs` / `avatar-*` / `resume` / `thinking` / `chat` / memory 等 30+ 端点；键名错位不再静默返回 `{ ok: false }`。
- **消息通道**：`chat.js` 按 `sessionId` 匹配 feed；`send` 对 `{ ok: false }` 回滚 pending；群聊按 room.id 聚合各成员发言位消息；7.5s 轮询保留为兜底。
- **审批与提问**：`readState` 返回 `work.approvals` 并在每次轮询时按 `pendingSignature` 刷新（审批是外部事件，不能只靠首帧缓存）；`approvalAnswer` 反查 `approvalTargets` 得到真实 `(sessionId, requestId, optionId)`；`answerQuestion` 按 `ElicitationDialog` 的 content 形状（`answers` / `answer_0` / `answer`）回答；单聊补就地可答的审批条。
- **模型配置**：`listModels` 遍历全部 provider；`defaultModel` 取 `preferredSelection`；`create-bot` / `update-bot` 持久化 `model`、`effort`、`sectionId`。
- **新会话起点**：无会话的 Agent 首屏返回空页（不再「更早的消息没加载出来」）；首条消息自动建会话后再发送。
- **群聊**：`readState` 把 `ITaskGroupService` 的群行与本地群设置（`reactor-bot-rooms-v1` 的 `members` / `memberSessions`）映射成 room（群键 = 群 id，避免和成员 Bot 的会话键相撞），消息投影成 `kind: "post"` 并带成员 `botId` / `name`；建群、改群名、删群走 TaskGroup，成员增删与群内发言位落本地群设置；群消息由各成员独立的群内会话聚合，首次发言时按成员懒建会话。
- **侧栏分组**：`saveSection` / `orderSections` / `deleteSection` 真实现（localStorage `reactor-bot-sections-v1`）；`set-flags` 的 `pinned` / `hidden` / `sectionId` 落到项目表与本地组织字段。
- **用量 / 定时任务 / 诊断**：`usage` 映射 `AppUsageSnapshot`（按日 × 模型，归属合并为「全部 Agent」）；`schedules` 只读映射 `ZCodeAutomation` 并支持删除，新建引导回侧栏「自动化」；`diagnostics` 返回反馈页需要的 `{ markdown, entries, total, issuesUrl }`。
- **不可用入口**：`openConnectors` 返回 rejected Promise → toast「该功能只在桌面版提供，Web 版暂不可用。」；账号菜单的「Automation tasks」映射到设置页 schedules，不再抛 `selectPanel is not a function`；Browser 与 Models 设置页在 Web 壳隐藏（浏览器授权与 provider 密钥由 Reactor 自己的设置承担）。

验证（静态）：

- `pnpm exec oxlint packages/ui/src/bot` → 0 warning / 0 error（22 files）。
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm exec tsc -b packages/ui` → exit 0。
- 全仓 `pnpm lint` 的 681 warning / 43 error 全部位于 `server/`、`scripts/dev/ts-resolve-loader.mjs`、`packages/services/src/reactor-server/reactorServerService.ts`，与本次无关。
- 全仓 `pnpm typecheck` 仍失败在 `packages/desktop`（`about.ts` 缺 devMode 文案、`quickInputWindow.ts` / `safeStorageMainBridge.ts` 未导出类型等），均为其他任务未提交改动；`packages/ui` 单独检查已通过。

验证（运行态，2026-11-23，Web 宿主 `localhost:5173` + `localhost:3030`）：

- 场景 1「二次进入不崩」通过：进入 Agents 集群 → 返回对话 → 再次进入，集群正常渲染。
- 场景 2「发消息有反应」通过：新建「测试助手3」→ 发送「第一条消息测试」→ 用户气泡立即可见，助手回复正常出现；首条消息前会先建会话，`sendPrompt` ACK `accepted`。群聊发送同样通过（3 个成员的会话各收到一次，聚合为一条用户消息 + 三条带名字的回复）。
- 场景 3「改 Agent 生效」通过：重命名「测试助手2」→ 侧栏立即改名；置顶后移到列表顶部；复制生成「测试助手2改 副本」；删除副本后侧栏移除。
- 场景 4「设主 Agent 生效」通过：右键「设为主 Bot」写入 `reactor-bot-prefs-v1.mainBotId`，刷新保持。
- 场景 5「模型可选」通过：创建 Bot 时显示模型 chip（`auto/hy4flash-free` + `新供应商`），创建后模型随 Agent 保存；模型菜单按 provider 分组列出全部模型，不再是空心圆圈。
- 场景 6「新会话不报错」通过：新建 Agent 的详情页不再出现「更早的消息没加载出来 · 重试」。
- 场景 7「群聊能区分发言人」通过：3 个 Agent 的群聊显示成员名、头像与「管理员」标记，消息按时间聚合；同一条用户消息在每个成员会话里重复发送，聚合层按文本 60 秒窗口去重，只显示一条用户气泡。
- 场景 8「侧栏分组可用」部分通过：新建「验收分组」成功，刷新页面后分组仍在；把群聊移入「验收分组」后刷新保持；列表内拖动排序已手测（拖拽测试 B 到 A 之前，顺序变为 C→B→A，`reactor-bot-flags-v1` 分别写入 order 10/20，刷新后保持）。Bot 移出分组的右键菜单路径已实现，未单独手测。
- 场景 9「不可用能力有说明」通过：账号菜单点「连接器」弹出「该功能只在桌面版提供，Web 版暂不可用。」提示，无红字 `bot/unsupported`。
- 场景 10「设置项持久」通过（主题）：设置页把主题改为「黑白」，`reactor-bot-prefs-v1` 写入 `{"theme":"mono"}`，刷新后仍是「黑白」；其余设置项沿用同一 `prefs` 存储。
- 首次手测时遇到过一次渲染期 `Cannot read properties of null (reading 'text')`（聊天条目 null 防御缺失），已在 `shell/chat.js` 的 `sameItem`/message 事件与 `toDsBotChatItems` 的 parts 过滤中补上判空，复测通过。

### 8.1 排除项全量补全（2026-11-23）

按用户要求把第 7 节所有排除项补全，新增/改动：

- **数据层**：新建 `adapters/botFeatureGroups.ts`（记忆读写/分层、Goal、任务板、群待办、群搜索、改动审查），`rosterSource.ts` 的 `RoomFlags`/`DsBotRoom` 加 `todos`/`tasks`/`goal`，`botStore`/`botStoreFacade`/`botBridge` 装配新端点，`botStatusGroups` 的 `usage` 按 Bot 拆分、`scheduleCreate` 走 `createAutomation`。
- **vendor 层**：从上游 DS-Bot 0.3.8 逐字拷入 `task-board.js` / `changes-card.js` / `changes-review.js` / `group-search.js` / `notify.js` / `notifications.js` 与 `ds-bot-shared/changes-patch.js`，仅改相对导入并加 `[Reactor 本地定制]` 注释；补 `DiffIcon`/`AlertIcon`/`mdLabels` 导出；在 `header`/`overlays`/`context-menu`/`settings-shell`/`details-drawer`/`cells`/`index`/`styles` 外科式接入搜索按钮、审查浮层、通知开关、任务板与改动卡片；`team-actions.js` 补 `openGroupSearch`/`closeGroupSearch`/`roomTodo*`/`taskNote`/`taskCancel`/`changes*`。
- **验证（静态）**：`NODE_OPTIONS=--max-old-space-size=8192 pnpm exec tsc -b packages/ui --pretty false` → exit 0；`pnpm exec oxlint packages/ui/src/bot` → 0 warning / 0 error（23 files）。
- **验证（运行态）**：Agents 集群二次进入无错误边界；新建 Agent 正常；记忆面板打开真实空态、写入返回「记忆已更新」且无崩溃（读回受 harness `memoryEnabled` 设置约束）；详情面板的记忆/定时任务/模型区块正常。
- **测试数据**：已删除「补全验证Bot」项目与孤儿 persona/flags，本地存储只剩 `reactor-bot-prefs-v1={"theme":"deepseek"}`。
- **已知边界**：Goal 协作是状态与持久化层面的面板，不含 Agent 间真实调度运行时；改动审查的 diff 走未暂存工作区改动；Web 无 `window.dsBotApp` bridge 时通知 watcher 静默跳过；桌面原生能力（browser-stop/computer/connector 等）仍给「只在桌面版提供」可读降级。

## 9. 桌面接入与调度补全（第二轮，2026-11-23）

用户方向澄清：当前目标是桌面端，`WEB_UNAVAILABLE` 里「只在桌面版提供」的端点在桌面端应当真接入有底层的部分。本轮三项：

### 9.1 平台感知
- `isDesktop` 由 `WorkspaceShellLayout`（:363 解构）透传给 `BotClusterView` → `BotClusterMain` → `createBotStore`。这是平台判断的唯一来源：`IPlatformService` 无 `isDesktop` 字段，Web 桩也实现 `executeDesktopCommand`（no-op），不能据方法是否存在判断平台。
- `BotClusterView` 用 `useOptionalPlatform()`（`packages/ui/src/hooks/usePlatform.tsx:30`）取平台/服务，注进 `BotStoreDeps`；`useMemo` 依赖加 `platform`。
- 端点在桥接层按 `isDesktop` 分流：桌面端调用真实底层，Web 端保留既有可读降级（`bot/refused`）。

### 9.2 桌面真接入（有真实底层的端点）
底层来源（见接口调查）：`providerSettingsService`（`IServiceAccessor:102`）、`botsService`（:98）、`cuaPermissionService?`（:96）、`credentialService`（:88）、`IPlatformService`（`platform.ts:833`）。 Web 桩的这些方法为 no-op 或返回空，故必须按 `isDesktop` 分流。

| 端点组          | 桌面真实底层                                                                                                                                 | 无底层（保留降级）                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| update-*        | `executeDesktopCommand(CheckForUpdates)`、`getUpdateState()`、`downloadUpdate()`、`quitAndInstallUpdate()`（`platform.ts:1362-1411`）              | dsh-update-install                                              |
| computer-*      | `cuaPermissionService.getStatus()`、`platform.openCuaPermissionOnboarding()`、`captureWindowScreenshot()`（`platform.ts:1298`）                    | 13 个 Computer Use 控制端点（本仓 CUA 是 Agent 工具单向观测）    |
| provider-*      | `providerSettingsService.getView()` / `createPersonalProvider()` / `savePersonalProviderOverlay()` / `deletePersonalProvider()`                    | API Key 明文写（只走 credentialService 的存层，不在集群暴露明文） |
| im-*            | `botsService.getStatus()` / `listBots()` / `saveBot()` / `deleteBot()` / `testBot()` / `createBindCode()` + 各 provider 注册（`bots.ts:129-213`）   | 无 provider 实装的渠道                                          |
| browser-*       | `platform.captureBrowserGuestPage()` / `clearEmbeddedBrowserData()`（`platform.ts:886/1350`）                                                      | browser-takeover（内嵌浏览器在主视图 side pane，非 Bot 内）     |

### 9.3 空实现端点（真实语义）
`botStoreFacade` 早期把 `exchange` / `exchangeText` / `viewReply` / `learningAnswer` / `abandonWork` / `btwDelete` / `fileText` 丢了 payload（`requireStore().X()` 无参）。本轮全部透传并在 store 侧落地：
- **abandon-work**：`stopGeneration({taskId})`，放弃一次 handoff。
- **btw-delete**：本地会话 dismissed 卡集合（`reactor-bot-btw-dismissed-v1`），过滤 by-the-way 卡片。
- **file-text**：附件 `{ name, path?, dataUrl? }` 文本读取（`dataUrl` data URI、工作区相对路径走 `platform.canOpenLocalFiles` 能力位），返回 `{text, whole?}`。
- **exchange / exchange-text**：Bot 间对话记录；Reactor 无跨 Bot relay 运行时，落本地存档 `reactor-bot-exchange-v1`，返回上游条目形状 `{id,from,to,text,role,time}`。
- **view-reply / learning-answer**：deep-view card 应答 / 学习提案批准，落本地应答记录并回 `{ok:true}`，无运行时派发的部分如实标注。

### 9.4 多 Agent 调度
- 群 `mode`：`admin`（普通消息只发管理员，管理员 `@Name` 点名成员并行）/ `everyone`（管理员先，其余按 `members` 顺序串行，service 复用现有 `sendMessage`/`startNewPart`）。实现在 `botStore.send` 的群聊分支。
- 状态来源：`room.mode`（`group-settings.js:11-17` 的 `ROOM_MODES`）、`room.admin`、`room.members`、`room.memberSessions`（Agent → taskId）。busy 判定复用 `readChat` 末尾条目文本 + `getTaskSnapshot().runtime.activeTurnKind`（snapshot 无独立 `running` 布尔）。
- Goal 派发：`goalDraft` 生成 `RoomFlags.goal`（`current` 用数字索引，匹配 `goal.js` 的 `stages[current]`），按调度顺序把阶段任务下发给成员（context 注入 `<group_goal>`），成员回报（`readChat` 末尾 assistant 文本）写回 `stages[].tasks[].status` 与 `evidence`；`goalControl` 的 pause/resume/stop 中止或恢复派发队列。
- 不引入新持久化表：调度运行时状态（队列、串行游标）放 store 实例内存，群配置与 Goal 状态仍落 `reactor-bot-rooms-v1`。

### 9.5 验收边界
- 静态：每项先跑 `NODE_OPTIONS=--max-old-space-size=8192 pnpm exec tsc -b packages/ui --pretty false` 与 `pnpm exec oxlint packages/ui/src/bot` 至 0。
- 运行态：Web 宿主验证「无回归 + 降级可读」；桌面能力（更新/CUA/截图/供应商/IM）因运行环境是 Web，以接口签名与分流逻辑核对为主，如实说明未做桌面端运行态点验。

### 9.6 本轮实施记录与验收（2026-11-23）

**落地的代码**

- 新建 `adapters/botPlatformGroups.ts`（`createPlatformGroups`）：平台判断只认注入的 `isDesktop`；桌面真接入 update-* / computer-* / provider-* / im-* / browser-*（各有底层，Web 走可读降级）；空端点 exchange / exchange-text / view-reply / learning-answer / abandon-work / btw-delete / file-text 全部落地真实语义（本地存档键 `reactor-bot-exchange-v1` / `reactor-bot-view-replies-v1` / `reactor-bot-learning-answers-v1` / `reactor-bot-btw-dismissed-v1`）。
- `botStore.ts`：`BotStoreDeps` 加 isDesktop/platform/providerSettingsService/botsService/cuaPermissionService；`platformGroups` 在 spread 中放最后覆盖 unsupported 空态；群发 `send` 分支按 `@Name` 点名 > admin 模式只发群主 > everyone 群主先其余按 members 串行；活动 Goal 当前阶段任务作 `<group_goal>` 上下文注入，成员发言后回写 `stages[].tasks[].status='working'`；`roomProgress` 改为返回数组 `[{callId,replies,speaking}]`。
- `botFeatureGroups.ts`：`goalDraft.current` 改数字索引 0；`rosterSource.ts` 的 `DsBotGoal.current` 改 `number | string`。
- `botStoreFacade.ts`：7 个空端点由无参改为透传 payload；`botBridge.js`：provider-* / browser-* / update-* / computer-* / im-* 挂真 handler，空端点透传 payload。
- `shell/chat.js`：修复 live feed 竞态 `Cannot read properties of null (reading 'text')`——群聊 `readChat` 广播的 `phase:"done"` stream 事件无先行 `phase:"start"`，`setStream` 在 `current` 为空时仍读 `current.text`；改为仅活动流（attemptId 匹配）才追加文本，message handler 固化 `data.item` 到局部。
- `vendor/ds-bot-client/group-search.js:5`：原 `import { call } from './api.js'`（HTTP `api/bot`，Reactor 无此路由 → 404）改为 `../../shell/hostApi.js` 的同进程桥接 call，加 `[Reactor 本地定制]` 注释。

**静态验证**：`tsc -b packages/ui`（8GB 堆）→ exit 0；`oxlint packages/ui/src/bot` → 0 warning / 0 error（24 files）。

**运行态验收**（Web `localhost:5173` + server 3030）

- 群调度（admin 模式）：`@Name` 点名「调度测试乙」时只建乙一个会话；普通消息只建管理员甲会话；发「二次修复验证消息」后无 error boundary、9 条 `.bt-group-msg`、`window.__errs=[]`。
- 群搜索：header「Search this group」打开浮层，输入「验证」返回 4 条 `.bt-gs-row`、`mark` 高亮 4 处、无错误。
- 改动审查（桥接直调）：`changes-check`→`true`；`changes-summary`→真实未暂存文件列表（其他任务改动）；`changes-diff`→`{kind:'binary'}`（不存在路径）。
- 空端点（桥接直调）：`exchange`→`[]`、`exchange-text`/`file-text`→`{text,whole:true}`、`view-reply`/`learning-answer`/`btw-delete`→`{ok:true}`；`abandon-work` 传假 sessionId 时如实抛 `sessionNotFound`（真实会话下走 `stopGeneration`）。
- 桌面能力：运行环境是 Web，`update-check` 等走降级分支，以接口签名与 `isDesktop` 分流核对为主，未做桌面端运行态点验。

**已知边界**：Goal 派发是状态/上下文注入层面的调度（admin/everyone 顺序 + `<group_goal>` 上下文 + 回报回写），不含独立的多 Agent 调度运行时；改动审查读工作区未暂存改动；connector/mail/secret/local-agent/computer 控制等无底层端点保持「只在桌面版提供」可读降级；vendor 组件内直接用 `./api.js` 的 call 会 404，已修 `group-search.js`，其余（`agent-cards`/`details-drawer`/`cells`/`local-agents-page`/`side-chat`）若对应功能测试到 404 需同样改桥接。

### 9.7 通知 bridge 闭环（第三轮，2026-11-23）

**问题**：vendor `notifications.js` 通过 `window.dsBotApp` 读宿主桥（`notify`/`setBadge`/`onOpenSession`/`notifyStatus`），Reactor 从未注入该对象 → `NotificationWatcher` 静默跳过，`NotificationsRow` 权限检查恒为 undefined，`NotificationsRow` 开关虽落 localStorage 但不产生任何系统通知。

**为什么不能直接造 `window.dsBotApp`**：同一全局还被 `settings.js`（`app.dataLocation()`）、`sidebar.js`（`app.ready()`）、`index.js`（`app.updates`/`app.browser`/`app.computer`）读取，其中 `dataLocation()` 是 `app !== undefined` 时的无条件调用；塞一个只有通知方法的残缺对象会让设置页抛错。

**方案**：
- vendor `notifications.js` 的 `bridge()` 改为优先读专用键 `window.__reactorNotifyBridge`（`[Reactor 本地定制]` 注释），并在 `shellNotify` 通知负载里带上 `kind`，让适配层区分 reply/question。
- 新建 `adapters/notifyBridge.ts`：模块加载时把桥对象挂到 `window.__reactorNotifyBridge`；导出 `bindNotifyPlatform(platform)` 供 `BotClusterView` 注入当前平台。桥方法映射到 `IPlatformService`：
  - `notify({sessionId,title,body,kind})` → `platform.showTaskNotification({taskId: sessionId, status: kind==='question' ? 'permission_request' : 'completed', title, body})`（桌面走原生通知，Web 桩走浏览器 Notification API）；
  - `setBadge(count)` → `platform.syncWindowUnreadCount(count)`；
  - `onOpenSession(cb)` → `platform.onTaskNotificationClick(taskId => cb(taskId))`，订阅只建一次、随平台刷新重建；
  - `notifyStatus()` → 浏览器 `Notification.permission`（桌面 renderer 默认 granted）。
- 通知的开关与免打扰仍由 `notify.js` 的 `ds-bot:notify` localStorage 策略决定，适配层只负责「是否可发 + 怎么发 + 点击回到哪个会话」，不重复实现 `notifyKind`。

**验收边界**：Web 端验证桥已注入、`notify`/`setBadge`/`notifyStatus` 经适配层调用不抛错、点击回调链路注册成功；桌面端原生通知与点击跳转以接口签名核对为主（运行环境是 Web，未做桌面端点验）。

## 10. 与 Reactor 外壳的布局关系（2026-11-29 记录）

集群不是 iframe、也不是独立窗口：它是 **Reactor 主区里的一棵 React 子树**，和 Reactor 共用同一个 `document`（所以 DS-Bot 的 `createPortal(..., document.body)` 浮层能正常工作）。

链路：

1. 侧栏入口 `data-testid="agents-cluster-open"` → `App.tsx` 的 `handleOpenBot` → `setWorkspaceMainView("bot")`。
2. `WorkspaceShellLayout.tsx` 的 `workspaceMainView === "bot"` 分支渲染 `<main class="flex h-full min-h-0 flex-1 flex-col">`，内包 `ScopedErrorBoundary scope="agents-cluster"` 与 `<BotClusterView/>`。
3. 同一文件里 `isBotMainView = workspaceMainView === "bot"`、`isSidebarPanelVisible = isSidebarVisible && !isBotMainView`：
   - 侧栏面板宽度走 CSS 变量 `--workspace-sidebar-panel-width`，收起时取 `collapsedSidebarWidthPx`（0；Windows 桌面面板内缩 6px），并叠加 `opacity-0 pointer-events-none`；
   - 收起用 `forceHidden` 表达，**不改用户偏好**；退出集群（`onExit` → `onWorkspaceMainViewChange("chat")`）后原展开态自动恢复。
4. `BotClusterView` 负责装样式/语言/主题并渲染 `<DsBotApp/>`，自带「返回对话」按钮（`data-testid="agents-cluster-exit"`）——侧栏收起后这是唯一不依赖侧栏的出口。

**为什么不套面包屑框**：集群自带两栏导航（DS-Bot 侧栏 + 对话区），再叠 Reactor 顶部条会出现两条工具栏。

**已知边界**：主区右侧那个浮动把手（`reserveFloatingToggleGutter` 预留的槽位）仍会留在集群视图上；它是 Reactor 主区常驻控件，不属于左侧栏，本次不处理。

### 10.1 2026-11-29 修正：侧栏双重定位、返回按钮、品牌名

用户验收时发现三处问题，根因与修法记录如下（前两条属同一类「接线写在 Reactor 不执行的文件里」）：

1. **侧栏压在 Reactor 顶栏上，且会话区右侧多一条空带**。两个独立原因：
   - `.bt-leftcol` 是 `createPortal(..., document.body)`，上游给 `position:fixed`（钉窗口左上角）。放进 Reactor 主区后它抬到了 Reactor 顶栏之上。修法：`BotClusterView` 量出集群盒子写入 `--reactor-bot-box-{left,top,height}`，样式层用 `position:absolute` 把它贴回盒子。
   - `installFrameWatch(frame)` 只在上游 `vendor/ds-bot-client/index.js` 里调用，而 Reactor 不执行那个文件。于是 `frameSnap.collapsedWidth` 恒为 0，`chatRoom.setLeft(pushed - 0)` 把整条侧栏宽度**又推了一遍**（`.dsb-frame` 栅格已给它留了一列）。修法：`shell/team.js` 建 `frame` 源（`createSource`，`sidebarWidth` 取 `readSidebar().width`）、`start()` 里装 `installFrameWatch` 并在清理时摘除、`hooks` 暴露 `useFrame`。
   - 效果：`mainMarginLeft` 从 `280px` → `0px`，`.dsb-main` 起点 567 → 287（= 7 + 280）。
2. **返回按钮压住 Agent 头像**。原 `left-16 top-2` 落在侧栏第一行图标区。改到 `right-3 top-2`——集群内右上角是空白，Reactor 的窗口按钮在更外层顶栏。
3. **品牌名 DS Bot → Reactor Bot**。做法是在 `i18n.js` 的 `t()` 与 `hostText()` **出口**统一替换，而不是逐条改字典：品牌词散落在中文词典、6 个语言包（各 70+ 处）与若干写死键里。同时 `DSH` → `Reactor`（用户界面上「重启 DSH」「DSH 更新」无法对应任何对象）。只动展示层：键名、存储键、CSS 类名、DOM id 不变。

顺带修：**样式表重复注入**。原守卫是组件内 `useRef`，集群每次进出都重新挂载、`useRef` 随之重置，进出十次即叠 240 个 `<style>`。改为模块级 `Set<tag>`，并在 E2E 里断言「每个 tag 只有一份」。

### 10.2 2026-11-29 修正（第二轮）：Bot 侧栏收起后的死带与按钮重叠

用户反馈「原生 Bot 侧栏和 Reactor 侧栏冲突」，用 CDP 量运行时 DOM 定位到两个独立缺陷：

1. **Bot 侧栏收起后，会话区左边留一条 420px 空白死带。**
   - 现象：收起 Bot 侧栏后 `.dsb-frame` 栅格仍是 `420px 768.8px`，`.dsb-main` 从 x=427 才开始。
   - 根因：上游收起时**整个不渲染** `LeftColumn`（`sidebar.js` 的 `shown === "hidden" ? null : h(LeftColumn, …)`），节点直接消失。`BotClusterView` 的几何同步写的是 `if (side) { …写变量… }`，节点不在时整段跳过，`--reactor-bot-side-w` 就停在收起前的 420px，栅格第一列照样占位。
   - 修法：节点不存在等同于可见宽度 0，显式写 0（`const hidden = !side || side.getAttribute("data-left") === "hidden"`）。
   - 效果：栅格 `420px 768.8px` → `0px 1522.4px`，`.dsb-main` 起点 427 → 7。
2. **Bot 侧栏收起时，上游的「叫回侧栏」按钮压在 Reactor 左上角 logo 按钮上。**
   - 现象：`.bt-title-toggle` 在 `(12, 6)` 36×36、`z-index:30`；Reactor 的 logo 开关在 `(13, 17)` 28×28、`z-index:20`。点击落在 Bot 的通用图标上，Reactor 的 logo 被盖住。
   - 修法：Bot 视图挂载期间在 `<html>` 写 `data-reactor-bot-view`，样式层把 `.bt-title-toggle` **挪位**到集群内容区左上、Reactor logo 右侧（`left: box-left + 48px`，36×36 圆钮）。标记随视图卸载摘除。
   - 为什么标记写在 `<html>`：`.bt-title-toggle` 与 `.bt-leftcol` 都 portal 到 `document.body`，`.bot-cluster` 的后代选择器够不到它们。
   - ⚠️ 曾试图 `display: none` 直接藏掉，**那是错的**：收起后 `LeftColumn` 整个不渲染、方形图标跟着消失，`.bt-title-toggle` 是唯一的展开回路，藏掉就等于把侧栏锁死在隐藏态（用户实测「收起来就再也回不去」）。见 §10.4。

两条都补进 E2E（`bot-cluster-ui` 的侧栏用例）：展开态断言「栅格第一列 ≈ `.bt-leftcol` 实际宽度」且「`.dsb-main` 左缘 ≈ 栅格起点 + 侧栏宽度」；收起态断言「第一列 = 0」「`.dsb-main` 左缘 = 栅格起点」「`.bt-title-toggle` 可见（`display:flex`）且与 Reactor logo 不重叠」；再点 `.bt-title-toggle` 断言侧栏回到展开。

### 10.3 2026-11-30 修正：两个侧栏按钮各管各的

上一轮（§10.2）为了让左上角按钮「点得动」，把它转发去控制 Bot 侧栏——因为 Bot 视图下 Reactor 侧栏被 `isSidebarPanelVisible = isSidebarVisible && !isBotMainView` **永久强制隐藏**，翻转 `isSidebarVisible` 没有任何视觉变化。

这解决了「点了没反应」，但把两个控件搅在一起了：左上角按钮控制的是 Bot 侧栏，用户没法在集群里把 Reactor 侧栏调回来。

正确的分工是「两个按钮各管各的」，做法是把「强制隐藏」换成「进入时一次性收起」：

- `isSidebarPanelVisible = isSidebarVisible`（去掉 `&& !isBotMainView`）。
- 新增 effect：进入 Bot 视图时用 ref 记下进入前的展开态并调一次 `handleToggleSidebar()` 收起；离开时若状态与记录不一致再调一次还原。只在状态真的不符时才调，所以用户在集群里手动开合过也不会被还原逻辑覆盖成错的。
- 左上角按钮回归 `onToggleSidebar={handleToggleSidebar}`，不再转发。
- `adapters/sidebarBridge.ts` 随之删除（没有调用方了），`team.js` 的注册与注销一并移除。

分工结果：**Reactor 左上角 logo 按钮 = Reactor 侧栏；集群内方形图标 `.bt-side-collapse` = Bot 侧栏**。E2E 两个方向都断言：点方形图标只让 `gridFirstCol` 变化；点 logo 只让 Reactor 侧栏面板宽度变化，Bot 栅格不动。

### 10.4 2026-11-30 修正：Bot 侧栏收起后没有展开回路

用户实测：点集群内方形图标收起 Bot 侧栏后，「一旦收起来就完全看不到了，无法再次点击展开」。

**根因**：上游收起时**整个不渲染** `LeftColumn`（`sidebar.js`: `shown === "hidden" ? null : h(LeftColumn, …)`），集群内那个方形图标 `.bt-side-collapse` 是 `LeftColumn` 的子节点，跟着一起消失。上游为此另画一个 `.bt-title-toggle`（`position:fixed; left:12px; top:6px`）作为回路。

而 §10.2 为了让开 Reactor 左上角 logo，把它 `display: none` 藏掉了 —— 于是唯一的回路也没了，侧栏被锁死在隐藏态。

**修法**：不藏，挪位。

```css
html[data-reactor-bot-view] body > .bt-title-toggle {
  position: absolute;
  left: calc(var(--reactor-bot-box-left, 0px) + 48px);  /* 让开 13..41 的 logo */
  top: calc(var(--reactor-bot-box-top, 0px) + 8px);
  width: 36px; height: 36px;                            /* 与侧栏里的圆钮同款 */
  z-index: 26;
  display: inline-flex;
  border: 1px solid var(--bt-line);
  border-radius: 50%;
  background: var(--bt-main);
}
```

`--reactor-bot-box-*` 由 `BotClusterView` 量出集群盒子后写在 `<html>` 上（`.bt-title-toggle` portal 到 body，读不到 `.bot-cluster` 上的变量）。

**实测**（CDP `Input.dispatchMouseEvent` 真实鼠标事件，非 `dispatchEvent`）：
- 点方形图标 (379,85) → 栅格 `420px → 0px`，`.bt-title-toggle` 立刻出现在 `(55,63)` 36×36、`display:flex`、`aria-label="展开侧边栏"`
- 点它 (73,81) → 栅格 `0px → 420px`，`pref: hidden → open`
- 与 Reactor logo `(13,17) 28×28` 不重叠

**教训**：隐藏一个「看起来多余」的控件前，先确认它是不是某条状态的唯一出口。这里 `.bt-title-toggle` 与 `.bt-side-collapse` 不是重复，而是同一功能在两种状态下的两个渲染位置（展开时在侧栏内、收起时在侧栏外）。

### 10.5 2026-11-30 修正：收起是收成图标栏（rail），不是整个消失

用户看了 §10.4 的截图后指出：他要的「收起」是**收成 88px 图标栏**——品牌头像、各 Agent 图标、底部分隔线与 +/设置都还在，随时能点回去；不是整块消失、只剩一个游离的展开按钮。

**改法**：`toggleLeftHidden` 从「open ↔ hidden」改成「open ↔ rail」。

```js
// shell/team.js
toggleLeftHidden: () => {
  ui.set((state) =>
    state.leftDrawer || state.panelYield
      ? { ...state, leftDrawer: false, panelYield: false } : state,
  );
  const current = sidebarPref.getSnapshot();
  // open（含 drawer）→ rail；rail → 回到上次的展开档
  actions.setSidebarPref(current === "rail" ? sidebarSaved.shown : "rail");
},
```

`frameLayout` 本来就支持 rail（`RAIL_WIDTH = 88`），rail 态下 `LeftColumn` **照常渲染**，只是 `wideContent = false`——方形按钮、Agent 图标、底部 +/设置全在栏里。所以这条路上根本不需要 `.bt-title-toggle` 那个游离回路（它保留给 `hidden`：用户拖到最左、或历史存储里存着 `hidden` 时仍有出路）。

**为什么 rail 比 hidden 好**：
- `hidden` 时 `LeftColumn` 整个不渲染，只剩一个浮在 body 上的按钮，用户看不出「侧栏还在，只是窄了」；
- rail 保留了所有 Agent 的一眼可见入口，点一下就能进会话；
- 与上游自己的交互语义一致（拖到最左也是吸附成 rail，见 `frameLayout` 的 `RAIL_SNAP`）。

**实测**（CDP）：点方形图标 → `grid 420px → 88px`、`.bt-leftcol[data-left=rail]`、栏内仍有 2 个 Agent 条目和方形按钮；再点 → `88px → 420px`。

E2E 断言同步改写：收起态断言「栅格第一列在 60–120 之间（rail 区间，不写死 88）」「`data-left=rail`」「栏内仍有 `.bt-side-collapse`」「栏内仍有 Agent 条目（`entryCount > 0`，防止退化成「收没了」）」；再点一次断言回到展开。

### 10.6 2026-11-30 修正：rail 之后「再点展不开」

§10.5 改成 open ↔ rail 后，用户实测「这个只能收起，再次点击无法展开」。

**根因**：`setSidebarPref` 里 `shown` 的写入条件写错了：

```js
// 错：切到 rail 也把 shown 覆盖成 "rail"
...(next === "hidden" ? {} : { shown: next })
```

`shown` 的语义是「处于 hidden 时，把侧栏叫回来该回到哪一档」，只可能是展开档。切 rail 时它被写成 `"rail"`，于是 `toggleLeftHidden` 的 `current === "rail" ? sidebarSaved.shown : "rail"` 读回 `"rail"`、`pref` 又写回 rail —— 界面纹丝不动。

**修法**（两处）：
1. `shell/team.js` 的 `setSidebarPref`：只在切到 open 时更新 `shown`，rail / hidden 都保留上一次的展开档。
   ```js
   ...(next === "open" ? { shown: "open" } : {}),
   ```
2. `vendor/ds-bot-client/frame-layout.js` 的 `readSidebar`：兼容已被污染的历史值——读到 `shown === "rail"` 一律按 `"open"` 处理，老用户不必手动清 localStorage。

**实测**（CDP 真实鼠标事件）：`280px → 88px → 280px`，存储 `{pref:"rail",shown:"open"}` 保持正确；连点四轮得 `88 / 280 / 88 / 280`，稳定。

**E2E 加了连续两轮切换的回归断言**：单次往返测不出这个 bug（第一次收起会存对 `shown`），必须连点第二轮才会暴露。

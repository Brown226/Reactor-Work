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
9. **会话按归属工作区路由。** Agent 列表来自全局项目树，但每个 Agent 的项目主 root 才是它的工作区。读取历史、冷恢复、审批、模型/思考/模式、停止/恢复、改动读取与记忆必须使用 task 的 `workspacePath` / `workspaceIdentity`（记忆按 Agent 项目主 root）；新会话使用项目主 root。不得统一使用当前视图 tab 的 workspace，否则跨工作区打开 Agent 时 CLI 的 `ensureReady` 会报 `project.session-lineage-invalid`，随后 `sendText` 被 `proto.sessionNotFound` 拒绝。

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
11. **进入即让位**：点侧栏「Agents 集群」后 Reactor 外层侧栏自动收起，集群铺满整个主区（侧栏面板宽度降到桌面内缩值、集群左缘贴齐视口）；退出 Agents 集群（侧栏任务或宿主主视图切换）后侧栏恢复进入前的展开态。收起是**一次性写入真实状态**（不是渲染层强制隐藏），所以在集群里仍可用左上角按钮把它调回来。
12. **两个侧栏按钮各管各的**：Reactor 左上角 logo 按钮只控制 Reactor 自己的侧栏；Bot 侧栏只由集群内那个方形图标（`.bt-side-collapse`）控制。互不越界。详见 §10.2 / §10.3。
13. **跨工作区 Agent 可用**：在 workspace A 打开 Agents 集群，点击属于 workspace B 的 Agent，历史能加载、发送成功、审批与模型配置可用；不出现 `v4 command sendText rejected (proto.sessionNotFound)` 或 `project.session-lineage-invalid`。
14. **设置弹窗不被 Bot 浮层穿透**：在 Bot 视图直接点 Reactor 左下角设置按钮，设置弹窗完整覆盖 Bot 侧栏；Agent 头像/图标不得出现在弹窗内部。详见 §12。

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

**已知边界**：Goal 派发是状态/上下文注入层面的调度（admin/everyone 顺序 + `<group_goal>` 上下文 + 回报回写），不含独立的多 Agent 调度运行时；改动审查读工作区未暂存改动；connector/mail/secret/local-agent/computer 控制等无底层端点保持「只在桌面版提供」可读降级；vendor 组件内直接用 `./api.js` 的 call 会 404；已于 2026-12-12 把其余文件全部改走桥接（见 §13）。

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
4. `BotClusterView` 负责装样式/语言/主题并渲染 `<DsBotApp/>`；右上角是「查看对话详情」按钮（`data-testid="agents-cluster-details"`），点击通过 `REACTOR_BOT_TOGGLE_DETAILS_EVENT` 直接调用 shell 的 `actions.toggleDetails(shown)` 打开右侧详情面板，不复用 `.bt-pill` 的「记忆已更新 / away」分支。集群没有独立返回按钮，退出走 Reactor 侧栏任务或宿主主视图切换。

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

### 10.7 2026-12-02 修正：Bot 视图切换 Reactor 侧栏掉帧

**问题**：Bot 视图下点左上角 Reactor logo 展开/收起侧栏，帧率掉到约 20 FPS，动画明显卡顿。

**根因**：Reactor 侧栏用 `transition-[width] duration-200` 挤压主区。Bot 视图的 `.bot-cluster` 每一帧都被改宽，`BotClusterView` 的 `ResizeObserver` 随之写 `--reactor-bot-box-*`，同时 portal 出去的 `.bt-leftcol` 和整棵聊天树一起 reflow；200ms 内持续重排，帧率自然掉到 20。

**修复**：只在 `isBotMainView` 下把 Reactor 侧栏改成覆盖式浮层：

- 侧栏 `position:absolute; inset-y:0; left:0; z-40`，宽度用内联 style 固定为 `workspaceSidebarPanelWidthPx`；
- 显隐用 `translate-x-0` / `-translate-x-full` 的 transform 动画，不再改主区宽度；
- Bot 视图下隐藏 resize handle（浮层没有占位，把手留在主流程会多一条 1px 空带）；
- 普通对话视图仍保持原来的挤压式 width 过渡。

另外给 `BotClusterView` 加 `memo`、把外层 `onOpenFile` 回调 `useCallback` 稳定下来，侧栏开合时不再重渲染整棵 DS-Bot 树；覆盖层加 `will-change-transform` 走合成层。

**实测**（可见窗口，400ms rAF 采样）：开/关两次均约 53–54 FPS，最大帧间隔 67ms；`.bot-cluster` 宽度始终 1224px，不再随侧栏动画变化。

## 11. 跨工作区会话路由修复（2026-12-02）

**问题**：在 workspace A 打开 Agents 集群，点击属于 workspace B 的 Agent，历史区出现「更早的消息没加载出来」，发送消息报 `v4 command sendText rejected (proto.sessionNotFound) — session=...`。

**根因**：Bot 列表来自全局项目树，但 `readChat` / `readEarlier` / `readPendingInteractions` / 模型与审批等入口统一使用当前视图 tab 的 `workspacePath`。会话持久化在它自己的 workspace（如 `C:\Users\24800\AppData\Local\ReactorWebDev\users\tiankd/测试`）；跨工作区打开时，CLI 的 `ensureReady` 在 `project.session-lineage-invalid` 处失败，会话因此没有进入宿主注册表，`sendText` 的准入按 `proto.sessionNotFound` 拒绝。日志里能看到该会话在空闲卸载后反复 `ensureReady` 失败，时间与 `readState` 轮询一致。

**修复**：

- 新增 `packages/ui/src/bot/adapters/botWorkspaceRouting.ts`：以项目树的 `tasks[].workspacePath` / `workspaceIdentity` 建 task → workspace 索引，以 `projects[].roots` 的主 root 建 Agent → workspace 索引；新 deferred 草稿通过 `rememberTask` 记住创建时的 workspace。
- `BotClusterView` 的会话入口全部改为按归属 workspace 路由：`readChat`、`readEarlier`、`readPendingInteractions`、`respondPermission` / `respondElicitation`、`stopGeneration`、`resumeTask`、`setModel` / `setThoughtLevel` / `setMode`、`readTurnFileChanges`、token 用量与记忆面板。新建会话 / 新分段使用 Agent 项目主 root；`sendText` 继续按 task 注册表使用创建时的工作区。
- 该修复与上游 DS-Bot 的 `workDirOf(bot)` 语义对齐：Bot 的会话跟随 Bot 自己的工作目录，而不是 UI 当前目录。

**验证**：

- `pnpm exec tsc -b packages/ui --pretty false` → exit 0。
- `pnpm exec oxlint packages/ui/src/bot/adapters/botWorkspaceRouting.ts packages/ui/src/bot/BotClusterView.tsx` → 0 warning / 0 error。
- `pnpm typecheck` → exit 0。
- `pnpm lint` → 0 error / 839 warning（均为存量告警，不在本次改动文件内）。
- `pnpm architecture:check --changed` → `architecture: OK`，0 violation。
- 纯解析器自检：真实会话 `sess_1dce7ca1-...` 的 task 解析为 `C:\Users\24800\AppData\Local\ReactorWebDev\users\tiankd/测试`，不再落到当前视图的 `E:\工作\Reactor-Work`；未知 task / 未知 Bot 正确回退，`rememberTask` 生效。
- 运行态：当前打开的旧窗口仍加载旧 bundle，且其 `5174` Vite 服务已停止；未在用户窗口内完成点验。重载/重启 Agents 窗口后按 §6.13 复核。

## 12. 设置弹窗层级与 Bot portal（2026-12-02）

**问题**：Bot 视图下点 Reactor 左下角设置按钮，Bot 的 `body > .bt-leftcol`（z-index 25）与 `.bt-title-toggle`（z-index 26）会压在设置弹窗上，Agent 头像/图标穿透设置侧栏。

**根因**：`.bt-leftcol` 由 `createPortal(..., document.body)` 挂到 `body`，不随 workspace 的 `opacity-0` / `inert` 一起隐藏。`WorkspaceSettingsLayer` 外层是 `absolute inset-0 z-10`，形成 z-10 的层叠上下文；`SettingsPage` 内部的 `z-[80]` 只能在这个上下文内比较，无法超过同样位于根上下文的 z-25。只改 `SettingsPage` 的 z-index 因而无效。

**修复**：`WorkspaceSettingsLayer` 根容器从 `z-10` 提到 `z-30`（高于 25/26），设置弹窗整体进入根层叠上下文并盖住 Bot portal；遮罩仍覆盖全视口。

**验收**：

- Bot 视图 → 点 `data-testid="task-settings-button"`：`WorkspaceSettingsLayer` computed z-index = 30，`.bt-leftcol` = 25；在 Bot 图标原坐标做 `elementFromPoint`，命中设置侧栏节点而不是 Bot SVG。
- 截图确认设置弹窗完整覆盖；Bot 图标只出现在 60% 黑色遮罩下的背景里，不进入弹窗。
- 点设置返回按钮可关闭并回到工作区。

**按钮边界**：Bot 视图右上角的灰色圆钮现在是「查看对话详情」（`data-testid="agents-cluster-details"`），点击通过 shell 事件直接调用 `actions.toggleDetails(shown)`，不是「返回对话」，也不经过 `.bt-pill` 的记忆/away 分支。`.bt-panel` 由 `styles.js` 以 `position:fixed; right:0; z-index:40; animation:bt-pane-in` 滑入。后台/被遮挡窗口里动画会被节流（`currentTime=0`，面板停在 `translateX(100%)`），不能用 `document.hidden=true` 的窗口判断该入口失效，需在可见窗口复测。

### 12.1 右侧详情面板高度贴回集群盒子（2026-12-02）

**问题**：Bot 右侧详情面板从窗口最顶部开始，盖住 Reactor 顶栏；红框区域超出 Reactor 主区高度。

**根因**：`.bt-panel` / `.bt-pane` 由 `createPortal(..., document.body)` 挂到 body，上游用 `position:fixed; top:var(--dsh-frame-chrome-top); bottom:0` 钉住整个窗口。Reactor 里 `--dsh-frame-chrome-top` 为 0，`bottom:0` 又让它占满整个视口。

**修复**：在 `ds-bot-app.css` 用 `--reactor-bot-box-top` / `--reactor-bot-box-height` 把两类浮层贴回集群盒子：

```css
html[data-reactor-bot-view] body > :is(.bt-panel, .bt-pane) {
  top: var(--reactor-bot-box-top, 0);
  height: var(--reactor-bot-box-height, 100vh);
  bottom: auto;
}
```

**验收**：面板 `getBoundingClientRect()` 的 `top` / `height` 与 `.bot-cluster` 一致（实测 55 / 754）；Reactor 顶栏与窗口控制按钮完整可见，不再被面板覆盖。

### 12.2 收起后快速再点无反应（2026-12-02）

**问题**：右栏面板收起后马上再次点击「查看对话详情」，面板不再出现。

**根因**：面板关闭后有 `PANEL_LINGER_MS = 300ms` 的离场保留期。保留期内再次打开时，React 复用同一个 `.bt-panel` 节点，只移除 `data-leaving`；`bt-pane-in` 只在该节点挂载时播放，不会重播，于是面板停在离场后的 `translateX(100%)`（屏幕外）。

**修复**：`Overlays` 增加 `panelEpoch`。当面板从「离场保留」重新变为打开时，epoch 自增并作为 `BotPanel` 的 key，强制 remount，重播 `bt-pane-in`。

**验收**（可见窗口，关闭后 120ms 内重新打开）：transform 从 `translateX(320px)` 重新开始，依次测得 `86px → 6px → none`，面板完整滑入。

### 12.3 右上按钮 hover / 点击都没反应（2026-12-02）

**问题**：真实鼠标移到「查看对话详情」按钮上，hover 颜色不变，点击也打不开面板。

**根因**：DS-Bot 的 `.dsb-band` 是 48px 高的窗口拖拽带（`-webkit-app-region: drag`），几何上覆盖按钮（band y=55–103，按钮 y=63–95）。Electron 的 drag 区会吞掉该区域的 hover / click；CDP 的 `element.click()` 与 `Input.dispatchMouseEvent` 绕过原生拖拽区，所以之前的程序化测试一直误判为正常。

**修复**：

- `html[data-reactor-bot-view] .dsb-band { -webkit-app-region: no-drag; }`（Reactor 已有自己的顶栏拖拽区）；
- 按钮自身加 `[app-region:no-drag]`。

**验收**：运行态 computed `-webkit-app-region` 均为 `no-drag`；`.dsb-band` 的 `pointer-events` 为 `none`，按钮是 `elementsFromPoint` 的第一层可交互元素。

### 12.4 Reactor 设置与 Bot 右侧面板叠层冲突（2026-12-02）

**问题**：Bot 视图下打开 Reactor 设置，Bot 右侧详情面板浮在设置弹窗右侧，两个面板叠在一起。

**根因**：Bot 面板 / pane 是 portal 到 `body` 的固定层（z-index 40/45），而 `WorkspaceSettingsLayer` 之前只提到 z-30，压不住它们。

**修复**：

- 设置层从 `z-30` 提到 `z-[60]`，高于 `.bt-leftcol` 25、`.bt-title-toggle` 26、`.bt-panel` 40、`.bt-pane` 45；
- 设置打开期间在 `<html>` 写 `data-reactor-settings-open`，并在 `ds-bot-app.css` 里把 `body > .bt-panel` / `.bt-pane` 设为 `display:none`，避免继续参与布局和绘制。

**验收**：设置打开时 `.bt-panel` 不显示、不可交互；关闭设置后 Bot 面板恢复原状态。

### 12.5 Web Bot 视图左上角原生按钮被侧栏盖住（2026-12-02）

**问题**：Web 版打开 Agents 集群后，左上角 Reactor 原生的侧栏/导航按钮消失。

**根因**：Web 没有桌面顶栏，Bot 集群从 y=0 开始；Bot 左栏 `.bt-leftcol` 是 body portal（z-25），而 Reactor 顶部浮层 `DesktopTopOverlay` 只有 z-20，刚好被盖住。桌面端 `.bt-leftcol` 从顶栏下方开始（`--reactor-bot-box-top`），所以没有这个问题。

**修复**（三处一起）：

1. `DesktopTopOverlay` 增加 `aboveBotSidebar`，Bot 视图下抬到 `z-50`（高于覆盖式 Reactor 侧栏 z-40，低于设置层 z-60）。
2. Bot 视图解除浮层宽度绑定（`width: var(--workspace-sidebar-panel-width)`）。该变量在侧栏收起时为 0，配合外壳 `overflow-hidden` 会把整组按钮裁成 0 宽。
3. Web Bot 视图（`!isDesktop`）给集群容器加 `pt-14` 顶部条，Bot 内容整体下移，浮层落在顶部条内，不再与 Bot 左栏重叠。

**返回路径**：Bot 视图下左上角返回箭头改为 `showChatMainView`（退出集群），并且不再因 `isWebCollapsed` 被隐藏——之前 `primaryNavigationBack` 落到任务历史后退，`hideTaskNavigationButtons` 又把它藏掉，Web 端进入集群后无路可退。

## 13. 发送失败可诊断与桥接补齐（2026-12-12）

**问题**：

1. `botStore.send` 在「群里没有成员 / 找不到会话 / 新建会话失败」时返回 `{ ok: false }`，不带原因，界面只能显示笼统的「没有发出去」；群成员的会话全部开启失败时还会返回成功，消息无声消失。
2. §9.6 记录的遗留项：`cells.js` / `details-drawer.js` / `agent-cards.js` / `local-agents-page.js` / `side-chat.js` / `index.js` 仍从 `./api.js` 导入 `call`，走上游的 HTTP `api/bot`，Reactor 无此路由。受影响的可达功能：思考耗时（`thinking`）、详情面板的「新会话 / 打开会话」（`bot-new-part` / `bot-open-part`）、`/side` 旁问的兜底调用、新建 Agent 表单扫描本机 CLI。

**修复**：

- `send` 的每条失败分支带 `reason`；群发时统计实际派发数，为 0 则按失败返回。`shell/chat.js` 优先显示 `reason`。
- 六个文件的 import 改为 `../../shell/hostApi.js`（与 `group-search.js` 同一做法）。`thinking` / `bot-new-part` / `bot-open-part` / `side-*` 在桥接层本就有实现，改完即通。
- 本地命令行 Agent：睿核智伴没有这层宿主。`local-agents` / `local-agent-refresh` 返回 `{ available: false, detected: [], custom: [] }`（新建 Agent 表单不再报错，也不列本机 CLI）；`local-agent-add/update/remove/models` 给明确拒绝，不再落「只在桌面版提供」这句不准确的提示。对应中文文案同步改准。

**未验证**：没有在真实窗口里点验；验证范围见本轮回复。

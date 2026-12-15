# Bot 管理工具（CreateBot / MessageBot）接入 spec

主 Bot 在对话里需要能自己创建持久 Agent（等价界面「新建 Agent」）以及给指定 Agent 递一条消息。落库事实在渲染进程：项目走 `projectService.saveProject`，人格（头像/角色/说明）在 localStorage，模型/分组/工作目录在本地 flags（见 `packages/ui/src/bot/adapters/botStore.ts:1694-1748`），CLI 进程拿不到这些存储，因此工具**不自己落库**：handler 只做校验，真正的执行经宿主交回渲染进程，取回结果再作为工具结果返回。

## 产品规则

- 只在 Bot 主线（主 Bot / 群成员会话）注入这两个工具；普通编码会话不注册，避免模型在写代码时凭空建 Agent。
- `CreateBot` 入参 `name`（必填）、`role`、`instructions`、`description`、`model`、`sectionId`；默认值与界面新建完全一致：`root = 当前工作区`，`workDir = <workspace>/.reactor/agents/<slug>`。
- `MessageBot` 入参 `bot`（名称或 id）+ `text`；投递到目标 Agent 会话后立即返回投递结果，**不等待对方完整回答**，与现有「回复里点名即转发」（`botStore.ts` `relayMemberMentions`）同语义。
- 失败一律返回可读业务失败（名称缺失/重名/找不到目标），不产生半条记录、不弹用户对话框。

## 状态所有者与接口

- CLI runtime 持有一次工具调用的请求与结果，通过 `ToolExecutionContext.botAdminPort` 等待宿主应答；端口缺席即报「本次会话不提供 Bot 管理能力」。端口方法接收 `BotAdminCallContext`（`sessionId` / `toolCallId` / `traceId` / `signal` / `emitEvent`），因为端口是每个 Host 一份的单例。
- 请求复用现有 interaction 请求-应答管线（permission / elicitation 同一条），新 kind `botAdmin` 在渲染侧静默处理，不弹窗：`bootstrap/src/zcode-protocol/bot-admin-interaction.ts` 先登记再发 `BotAdminRequested`，渲染侧调 `botBridge` 的 `bot-admin` 端点落库后，用同一条 `resolveInteraction` 命令把结果写进 `answer.content`。
- Bot 事实只在渲染进程：`botStore.createBot` / `botStore.adminRequest`（新增，`message` 走 `send`），完成后 `invalidate()` 让侧栏立即出现新 Agent。
- 契约在 `apps/zcode-cli/packages/contracts/src/tools/bot-admin.ts`（zod + JSON Schema）；协议在 `packages/shared/src/zcode-protocol/index.ts` 与 `zcode-protocol-v4/command.ts` 同步严格 schema。

## 已知边界

- 协议侧目前没有「Bot 会话」标记，端口按「非只读会话」装配，因此两个工具在桌面的所有会话里可见。若要严格只对 Bot 主线暴露，需要先给会话加一个可信来源标记（renderer → host），再把 `botAdminPort` 的装配收窄到它。
- 静默处理器挂在 `V4InteractionDialogs` 上：只有该会话正被打开时才会执行。后台会话里的请求要等用户切过去，超时（60s）后按工具失败收尾。

## 验收场景

1. 主 Bot 会话说「再给我配一个写文档的专家」→ 工具调用成功，侧栏出现该 Agent，人格/模型/工作目录与界面新建一致。
2. 名称缺失或重名 → 工具返回可读失败，不新增记录、不弹窗。
3. `MessageBot` 指向不存在的名称 → 可读失败；指向存在的 Agent → 该 Agent 会话里出现该条消息。
4. 编码会话里两个工具都不可见（工具面未注册）。
5. 桌面连续流与手机重放：请求在渲染进程重挂载后仍只被应答一次，不重复建 Agent。

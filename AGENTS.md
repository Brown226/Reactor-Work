## 第一原则：用户环境是内网（离线隔离）

用户的实际使用环境是**与互联网隔离的企业内网**，不能访问外网。所有内置能力、插件、MCP、运行时依赖和静态资源必须随安装包/仓库内置，离线即可用；不得依赖 npm、PyPI、GitHub、官方 CDN 等互联网下载、在线拉包或远端校验。需要网络时只能访问企业内部服务或本机回环地址；不可避免的可选外网能力必须默认关闭，并在内网环境下快速失败而不是长时间等待超时。

## 第二原则：减法

用最少的代码解决问题，追求最省、最快的可用改动。最好的代码是没写的那行。

动手前先读任务和它会碰到的代码，列全这次改动必须触达的地方：调用方、测试、夹具、配置、导出；再确认可能被破坏的东西：会丢失或暴露的数据、会失效的调用方。这是范围，范围之外的新功能不做。

遇到实现选择，按顺序取第一个真正可行的：

1. 这件事需要存在吗？没被要求的功能、选项、灵活性直接跳过，用一句话说明跳过了什么。
2. 仓库里已经有了吗？复用现有 helper、组件、service 或模式，按周围代码的用法接进去。
3. 标准库或平台能力能做吗？用它；项目已有自研组件时用项目的。
4. 已安装的依赖能做吗？用它，绝不为几行代码新增依赖。
5. 能写成一行且读者一眼看懂吗？就写一行。
6. 都不满足，才写让任务成立的最小实现。

- 对方案偷懒，不对改动偷懒：任务需要的每一环都做完，包括被这次改动影响到的调用方、测试和夹具。
- 删代码优先于加代码。不引入没人要的抽象、包装、类型转换、配置项、样板代码和「以后可能用」的预留；值保持平台原本的形态。
- 体积相同时，选边界情况正确的那个。
- 保持仓库既有的分层、接口和写法，不另起一套。
- 在已知全部触达点后，最短的可工作 diff 优先；需要读者解码的一行不算短。
- 注释只写代码表达不出来的原因，一行。
- 修 bug 前先 grep 全部调用方，在共享代码里改一次根因，不打局部补丁。
- 挪动或合并的代码保留原有的校验与错误处理。
- 非平凡的新逻辑（分支、循环、解析器、金额或安全逻辑、新脚本或应用）留一个小测试或断言式自检，范围按仓库现行测试口径（CLI/CUA/E2E/工程门禁）；琐碎改动不需要。
- 明知有局限的取舍留一行 `shortcut: <局限>, <何时升级>`。
- 回复结尾附一两行：跳过了什么、没验证什么、有什么风险。
- 有更简单的方案就说；需求本身不值得做就直接顶回去。

本节核心提取自 [ponytail](https://github.com/DietrichGebert/ponytail)（MIT），保留仓库自己的验证与边界规则。

### 减法不减的部分

安全、禁止凭据泄露、防数据丢失的错误处理、可访问性、需要真机标定的地方、用户明确要求的功能、信任边界上的输入校验，一律不动。

靠删掉这些换来的「精简」是 bug，不是减法。

## 流程按规模分级

- **小改**（单文件、根因明确、低风险）：直接改。不写 spec、不先补 E2E、不画时序图、不跑架构检查。改完只跑定点验证：目标文件类型检查、`oxlint`、运行态复现。
- **跨模块 / 状态或时序 / 远端异步 / 高风险 / 行为新增**：先写 spec，一两段即可——产品规则、状态所有者、接口、验收场景，不写长篇设计文档，再实现。
- 涉及改代码前跑一次 `node scripts/check-workspace-freshness.mjs` 确认基线；只读排查不跑。
- 跨模块改动、新增模块边界或改公共接口时，先按 `.agents/skills/architecture-governance/SKILL.md` 跑架构检查，再读目标模块受控上下文；小改不跑。
- 涉及状态、时序、远端或异步同步的方案，用图说明所有者与事件顺序。
- 交互改动先维护 E2E 再改实现；工程工具、CLI/CUA 先补它的回归测试。
- 验证结果如实报告，不把已有失败写成通过，不编造没跑过的检查。

## 命令与仓库结构

以下命令从仓库根目录执行，Node 版本以 `mise.toml` 为准：

| 用途             | 命令                                                      |
| ---------------- | --------------------------------------------------------- |
| 类型检查         | `pnpm typecheck`                                          |
| Lint             | `pnpm lint` / `pnpm lint:fix`                             |
| 格式检查         | `pnpm fmt:check`                                          |
| 桌面开发         | `pnpm dev:desktop`                                        |
| Web 开发         | `pnpm dev:web`                                            |
| 提交前检查       | `pnpm verify:pre-push`（工作区、Lint、schema 与架构检查） |
| 架构检查         | `pnpm architecture:check --changed`                       |
| 模块阅读包       | `pnpm architecture:context <module-id>`                   |
| 未使用依赖与导出 | `pnpm knip`                                               |
| 导出引用查询     | `pnpm dep:refs --list-exports <file>`                     |

App 业务单测已退役，不新增或恢复 App 业务单测 test/spec 或 `contract.test.ts`；保留 CLI、CUA、E2E、浏览器验收和工程门禁测试。工程 Vitest 使用 `pnpm test:engineering <文件>`，push 自动运行 `pnpm test:engineering:affected --scope push`，CLI/CUA 使用各包独立入口，不默认全量。范围见 [测试规格](docs/testing/unit-test-quality.md)，推送合同见 [pre-push 说明](docs/testing/pre-push-hook.md)。测试入口以目标包当前的 `package.json` 和实际测试文件为准，不假定存在统一的单测或 E2E 命令。

- `packages/desktop`：Electron main、host、renderer。
- `packages/web`、`packages/server`：Web 客户端与服务端。
- `packages/ui`：共享 React 组件、hooks 与 Zustand store。
- `packages/services`：业务服务；`packages/rpc`：RPC 框架。
- `packages/shared`：共享协议与类型；`packages/client`：Agent 客户端 SDK。
- `apps/zcode-cli`：Agent CLI 与运行时。
- `CONTEXT.md`：插件商店领域词汇；修改相关 UI 前阅读。
- `DESIGN.md`：UI 设计规范；修改 UI 前阅读。

## 实现与验证

- 以当前检出的源码、`package.json` 和架构策略为准。说明中只保留当前仓库提供的功能、命令和文件；删除功能时同步清理指令和技能中的引用。
- 定位问题时，未明确要求修改代码就先调查原因；结合源码、日志和运行时证据，区分已确认原因与待验证假设。
- 保留与任务无关的本地改动，不自行恢复已移除的模块或内部依赖。
- 避免重复状态和多条写入路径：明确唯一所有者、接口、依赖方向、事件顺序与幂等边界，不用超时掩盖同步问题。
- 修复 bug 用中文注释说明原因和修复依据。发现设计缺陷先与用户对齐，不不断增加兜底分支。
- 修改 React 组件或 hooks 后，必须对改动文件跑 `oxlint`（或 `pnpm lint`），检查 `react/exhaustive-deps` 和 `react/rules-of-hooks`。复核本次改动新增及相关的缺失、多余、不稳定依赖与调用位置诊断，不能因仅告警或退出码为 0 就忽略，也不机械补齐整个对象依赖或禁用规则。被根配置忽略的文件须按 [React Hooks 检查](docs/testing/react-hooks-lint.md) 补做专项扫描；渲染问题仍须运行时验证。
- 使用异步文件和网络 IO；跨包导入走公开入口，遵守现有路径别名。
- 禁止 UI 直接调用 Repo、Service 引用 Runtime 具体实现、跨域导入实现细节及循环依赖。
- 未执行的验证或环境受限，如实说明范围与未覆盖项。

## UI 与平台边界

- 遵守 `DESIGN.md`，复用已有组件，兼顾桌面与手机 Web 的布局、交互、主题和国际化。
- 组件通过 `packages/ui/src/hooks/` 访问服务；平台操作通过 `IPlatformService`（`packages/shared/src/platform.ts`），不直接调用 `window.zcode`。
- 通过依赖注入处理 Desktop、Web、本地和远程环境的差异，并兼顾 Windows、macOS 和 Linux。
- Zustand 状态位于 `packages/ui/src/store/`。广播同步的主题、语言等字段需要防止回环；UI 局部状态不应被误当作服务端事实。
- hooks 中含 JSX 的文件使用 `.tsx`。

## 进程、协议与远程控制

- Desktop app 通过 stdio 与 Agent 通信。协议改动同步更新 `packages/shared/src/zcode-protocol/index.ts`，提供严格类型与运行时校验。
- Main 负责窗口、原生操作、进程调度和消息转发，不承载 task/session 业务状态。
- 每个窗口使用一个 window-scoped Local Host；本地 workspace 共享该 Host。远程 workspace 由窗口内的连接注册表管理，不另建 Desktop Remote Host。
- 手机远控连接桌面已有 Host attachment，复用会话运行时；不为手机另起 Agent、Local Host 或远程会话。
- Desktop 的 `desktop-continuous` 实时链路与手机的 `web-remote-replayable` 恢复链路必须明确区分。修改 stream、snapshot、queue 或重连时，同时验证两种语义。
- 外部 relay 与 Main 只做鉴权、配对、心跳、转发及 attachment 调度，不保存任务队列、快照等业务状态。
- 已接受的 busy/running 输入由 CLI/runtime `CommandInbox` 串行 admission；Renderer 只保留未提交草稿与 pending optimistic overlay，Host owner/lease 负责路由。
- 保留 owner/lease、跨 Host 路由和 stale run 防护，不根据单一路径删除边界判断。

## Workspace Identity

- `workspaceIdentity` 用于身份隔离，`workspacePath` 用于文件操作、命令 cwd、Git 和路径展示。
- 身份 key 统一为 `workspaceIdentity?.trim() || workspacePath`，适用于去重、绑定、缓存、队列、持久化和请求关联。
- 远程链路贯穿传递 `workspaceIdentity` 与 `remoteSessionId`，不得仅按路径匹配。
- 新接口保留本地路径 fallback；远程 identity 复用现有构造和解析工具，不在业务代码中手写格式。

## 日志

- UI 使用 `packages/ui/src/logger.ts`，不直接使用 `console.log` 或 `window.zcode?.log`。
- Agent/session/runtime 相关服务日志使用 `createServiceLogger(scope)`（`packages/services/src/logger/serviceLogger.ts`）。
- `debug` 用于协议原始数据、流式 chunk 和逐条工具更新等高频诊断，生产环境不落盘。
- `info` 用于进程和会话生命周期、权限结果、一次性初始化等生产可用事件。
- `warn` 用于可恢复异常；`error` 用于崩溃、握手失败、鉴权丢失等不可恢复错误。
- 不在日志、示例或提交中写入凭据、真实用户数据和内部服务地址。

## 提交与 PR

- 一次提交只做一件事，不夹带任务无关的顺手修改；提交前确认测试通过、lint 与类型干净、改动范围只含本次内容。
- PR 说明背景、设计意图与改前/改后行为。含 bugfix 时逐项写触发场景、根因证据、修复机制、回归验证，尽量关联工单。未确认的根因或引入提交如实标注，不按模块或时间接近推断归因。

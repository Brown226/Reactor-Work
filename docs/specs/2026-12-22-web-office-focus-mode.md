# 网页端轻办公界面减法（Web Office Focus）Spec

**日期**：2026-12-22　**状态**：已实施

## 1. 背景与目标

公司内网已推广 Reactor，员工在浏览器中使用网页端时反馈不如纯办公网页直观（对照产品为 MOVO）。根因是 Reactor 网页端复用了桌面编程工作台的壳子：侧栏有项目/目录树和大量工程向入口，输入框暴露权限模式（Build/Plan/YOLO），设置页有 20+ 个开发向分区，且存在连点 7 次解锁 `devMode` 绕过模型目录治理的后门手势。

目标：让 **非研发办公员工在网页端**获得“打开即对话”的轻办公体验，同时 **桌面端（任何账号）和网页端研发/管理员账号的现有界面保持 0 变化**。

## 2. 产品规则与隔离边界

### 2.1 轻办公模式触发条件（唯一判据，状态所有者 = `packages/ui/src/hooks/useInterfaceMode.ts` 中的派生 hook）

同时满足以下三项才进入网页轻办公模式（新增 hook `useIsWebOfficeFocused(options?: { isWebRemoteControl?: boolean })`）：

1. **普通浏览器网页宿主**：`platform.webSessionAuth === true`（全仓仅 `packages/web/src/main.tsx` 普通浏览器入口的内联 `createWebPlatform` 设置该字段；`desktopPlatform` 不设，`platform/index.ts` 也未设置）且 `platform.canOpenLocalFiles === false`；
2. **排除手机远控**：`options.isWebRemoteControl !== true`（侧栏 `props.isWebRemoteControl`、Composer `isWebRemoteControl` 显式传入；无组件 props 的场景如设置页读 `Root` 已有的 `webRemoteControlWorkspaceSwitcher` 布尔投影——本实现通过调用方传入布尔值，SettingsPage 从 props 的 `isWebRemoteControl` 或 `platform.webSessionAuth` 判断：SettingsPage 只在主 Shell 渲染，手机远控不渲染 SettingsPage，且用 `useZCodeSessionStore` 现有标志兜底）。
3. **账号非研发能力**：`useIsOfficeAccount() === true`（即 `developmentAllowed !== true`，策略未就绪时按办公账号处理，fail-closed）。

**桌面端保证**：
- 桌面端 `desktopPlatform` 的 `canOpenLocalFiles` 不为 `false`（为 true 或未设 false），因此无论 `developmentAllowed` 是 `true` 还是 `false`，桌面端永远 `useIsWebOfficeFocused() === false`。
- 不修改 `useIsOfficeAccount` / `useIsFocusedMode` 既有语义，桌面端现有的办公账号收敛逻辑原样保留。
- `Root.tsx` 的 `applyServerDevelopmentAllowed` 逻辑**不改**（避免影响桌面本地模式），网页端判据通过 `platform.canOpenLocalFiles === false` 天然锁定，即使开发能力被误置 `true` 的未登录态也不会触发（本地未登录进不来 Web 网关登录页）。

### 2.2 各区域减法规则（仅在 `useIsWebOfficeFocused() === true` 时生效）

| 区域 | 隐藏/切换内容 | 保留内容 |
| --- | --- | --- |
| **侧栏顶部导航** (`ProjectSidebarNavigation.tsx`) | 隐藏「插件商店」「专家/市场（`onOpenMarket`）」「我的空间（`onOpenMySpace`）」「Bot 接入（`onOpenBot`）」按钮；同时隐藏 `NavPrimarySlot` 扩展插槽（办公轻端不挂扩展主导航） | 「新建任务」（`NewTaskButtonGroup`）、「自动化/定时任务」、「知识库」 |
| **侧栏任务列表** (`project-sidebar/index.tsx`) | 强制以 `timeline` 视图渲染 `ProjectTaskRows kind="timeline"`（按日期平铺最近任务），隐藏「置顶项目列表」与「项目分组树」；隐藏视图切换下拉中的「按项目视图」（视图菜单只留时间线/未读或整个视图下拉替换为固定时间线，保留搜索按钮） | 任务点击切换、重命名/归档等既有行操作、搜索（Command Center）、底部 `WorkspaceSidebarFooter`（账号/主题/设置） |
| **输入框权限模式** (`ConversationComposer.tsx` + `V4ComposerToolbar.tsx` 快捷键) | 不渲染 `<V4ComposerModeSwitch>`（Build/Plan/Edit/YOLO 切换按钮）；禁用 `Ctrl+Shift+M` 权限模式循环快捷键；会话继续使用草稿/默认 `mode`（桌面或 CLI 默认 `build`），不改 runtime 模式所有权 | 模型选择、思考档位（保留现有组件，不额外删除，避免改状态逻辑）、附件上传按钮（`useComposerAttachments` 原生 input 与 `Root.tsx` 已实现的 `workspaceFileUploadBridge` 空间归档链路）、知识库范围开关 |
| **设置页分区** (`settingsPageConfig.ts` / `SettingsPage.tsx` / `settingsNavigation.ts`) | 在 `createSettingsPageConfig` 新增可选参数 `webOfficeFocused?: boolean`（默认 `false`），为 `true` 时只放行白名单分区：`general`、`appearance`、`personalization`、`memory`、`knowledge`、`usage`、`account`。其余（MCP、插件、Hooks、命令、计算机控制、浏览器设置、远程设备、数据同步、资源包、项目/归档等）从侧栏消失；直接通过 URL/记忆定位到隐藏分区时经 `resolveSettingsSectionForPlatform` 回退 `general` | 上述 7 个白名单分区的原有页面内容（不改分区内部实现，本期不碰内部字段） |
| **开发者模式手势** (`lib/devMode.ts` / `settings/DevModeVersionLabel.tsx`) | 网页宿主（`packages/web` 入口初始化时调用 `setDevModeAllowed(false)`）**禁止**解锁手势，`isDevModeUnlocked()` 恒返回 `false`（并清除本地 `localStorage` 中已存的 `"true"` 标志，防止员工浏览器之前解锁过导致模型旁路一直开着）；连点版本号不触发解锁 | 桌面端 devMode 手势行为完全不变（`setDevModeAllowed` 默认 `true`） |

### 2.3 明确本期**不做**的内容（第二原则：减法）

- **不改文件上传接口**：`useComposerAttachments` 已有 `<input type="file">` 和 `Root.tsx` 的 `workspaceFileUploadBridge` 上传链路，实测可用路径已存在，不新建服务端上传 API，也不改 `platform.selectFile`（它是壁纸/路径选择器用的）。
- **不改消息流工具卡片渲染组件**：`ConversationRowView` / `ToolCallBlocks` 已按 `isFocusedMode` 收敛 diff/命令详情，本期不新增定制卡片映射，避免触碰消息渲染状态。
- **不改服务端 `Server-V2`、不改 Agent CLI、不改会话/模型/权限 runtime 状态所有权**。
- **不新增独立页面路由**（如 `/simple`），只收敛现有壳层渲染条件。

## 3. 模块边界与架构登记

- **复用既有契约与受管模块**（实测 `unmanaged-new-file` 会追溯比较基准之后新增的文件，因此未新建任何运行时源码文件）：
  - 纯判据 `resolveWebOfficeFocused` 放在受管模块 `project-sidebar` 的公开契约 `packages/ui/src/project-sidebar/contract.ts`；各组件用现有 `useOptionalPlatform()` + `useZCodeStoreWithDefault(developmentAllowed)` 读取状态并调用它。
  - 侧栏列表强制使用既有 `ProjectTaskRows kind="timeline"`（按日期平铺会话），保留原数据所有权；原 `hooks/useInterfaceMode.ts` 保持原样未动。
  - 设置白名单在 `settingsPageConfig.ts`（`webOfficeFocused?: boolean` 默认 `false`），`SettingsPage.tsx` 内通过 `resolveVisibleSection` 拦截隐藏分区跳转（`knowledge` 分区仍尊重仓库原有 `stageAtLeast("1.7")` 阶段门控，不绕过）。
  - devMode 锁定：在 `lib/devMode.ts` 提供 `lockDevModeForWeb()`（经 `@zcode/ui` 根导出），由 `packages/web/src/main.tsx` 启动时调用一次；桌面端不调用，行为完全不变。
  - 回归测试：`packages/ui/test/webOfficeFocusGuard.test.ts`（运行：`node node_modules/tsx/dist/cli.mjs --tsconfig packages/ui/tsconfig.json --test packages/ui/test/webOfficeFocusGuard.test.ts`）。

## 4. 事件与状态所有权

本改动**不引入新的可变业务状态**，全部为展示层派生读取：

```text
IPlatformService(canOpenLocalFiles) ──┐
                                       ├─→ useIsWebOfficeFocused() ─→ 条件渲染开关（纯读）
developmentAllowed（既有 Zustand） ────┘    isWebRemoteControl ──────┘
devModeUnlockAllowed（lib/devMode.ts 模块开关，仅 Web 启动时写一次 false）→ isDevModeUnlocked() = false
```

桌面端连续流（`desktop-continuous`）与手机端恢复流（`web-remote-replayable`）链路均不触碰。

## 5. 验收场景与验证方式

1. **桌面端研发账号**（`canOpenLocalFiles: true`, `developmentAllowed: true`）：侧栏、输入框权限模式、全部设置项、devMode 连点解锁与改前完全一致。
2. **桌面端办公账号**（`canOpenLocalFiles: true`, `developmentAllowed: false`）：保留原有项目列表与现有设置项（除原有 devMode 逻辑外）完全不变——验证共享组件没有误伤桌面端。
3. **手机远控**（`isWebRemoteControl=true`）：不进入 `useIsWebOfficeFocused`，界面与改前一致。
4. **网页端办公员工**（`canOpenLocalFiles: false`, `isWebRemoteControl=false`, `developmentAllowed=false`）：
   - 侧栏只有「新建任务、定时任务、知识库」+ 按时间平铺的对话列表 + 底部设置/账号；
   - 输入框无权限模式下拉，`Ctrl+Shift+M` 不切换模式；附件按钮可打开文件选择框并上传到 `对话附件/`；
   - 设置页只看到 7 个白名单分区，访问 `mcp` 等隐藏分区回退到 `general`；
   - 本地已有 `zcode-dev-mode-unlocked=true` 时也会被重置为 false，`modelProvider` 设置不出现。
5. **网页端研发/管理员**（`developmentAllowed=true`）：即使 `canOpenLocalFiles=false`，仍保留完整侧栏、权限模式、设置与功能（`isOfficeAccount` 为 false）。

**测试与门禁**：
- 纯函数白名单/判据逻辑测试：放在工程测试或 `packages/desktop` e2e 目录范围内（App 业务单测已退役，不往 `packages/ui` 写 vitest `*.test.ts`）；可优先补在 `packages/shared` 或 `scripts/test/` 已有工程测试运行器中（优先使用 `node --test` 纯函数测试放在 `scripts/test/` 若允许，或按现有 e2e helper 结构补）。
- 修改 React 组件/hooks 后执行 `oxlint`（重点查 `react/exhaustive-deps` 与 `react/rules-of-hooks`）、`pnpm typecheck`（或受影响包 `tsc`）、`pnpm architecture:check --changed`。

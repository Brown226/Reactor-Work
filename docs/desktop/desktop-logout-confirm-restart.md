# Desktop Logout Confirmation And Return To Sign-In

## 背景

桌面端退出登录会改变全局鉴权上下文。现有 ZCode Agent 会话、运行中的 task、后台工具链都依赖当前 provider token 和派生 Start/Coding Plan key。

历史实现（本文件原名 `desktop-logout-confirm-restart.md`）在确认后**重启 App**，理由是让旧会话随进程一起消失。实际体验是：用户点「退出登录」，窗口关掉又拉起一个新进程，被理解成「应用自己退出了」，与「退出登录应回到登录页」的心智不符。

## 设计

- 登出**不重启**。清理完成后原地回到登录页，界面由 Root 的强制登录门禁接管。
- UI 侧继续使用统一 `ConfirmDialogHost`，不新增弹窗组件。
- Root 的 `handleLogout` 在执行 `oauthService.logout()` 前先查询桌面主进程维护的运行中会话计数。
- 如果检测到运行中 agent session，确认文案显示具体数量；如果没有检测到，文案说明会回到登录页。
- 「断开连接」是完成退出登录流程的主操作，确认按钮使用统一 ConfirmDialog 的默认 primary 按钮；运行中会话风险只通过标题和描述说明，不降级为 warning/danger 按钮。
- 用户取消时不触发 telemetry 或 logout。
- 用户确认后按顺序清理 OAuth、provider family domain 和展示态，清理 Coding Plan webview 的独立持久 partition，然后结束——不发重启命令。

## 为什么登出不需要重启

数据命名空间（`docs/已完成/已完成-用户数据隔离-命名空间与切换.md`）的 scope 只在进程启动时解析一次。登出时 host 已在 logout RPC 返回前把 marker 写成 `local`；本进程继续持有旧 scope 的句柄，但登录页挡住数据，下一次**登录成功**时的那次重启才会按新 marker 拉起新命名空间。因此登出这一步的重启没有收益。

## 边界

- 运行中会话计数来自 main 进程已有的 host running task 统计，只用于桌面端确认文案，不把 session/task 业务状态下沉到 main。
- 登出不主动中止运行中的 agent 会话：它们因失去授权而失败，不靠重启杀进程。若后续要求「退出登录立即停掉所有会话」，需要单独的 stop-all 收口，不通过重启实现。
- Web / mobile remote 不使用重启命令；Web fallback 返回 0 个运行中会话并保持 no-op。
- 登录仍走重启（`useRestartForDataScopeSwitch`），确保新进程按新 scope fork 数据根。

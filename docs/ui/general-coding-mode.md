# 统一窗口与账号能力

## 目标与范围

窗口不再有用户可切换的「编程 / 办公」档位：一套界面按**账号能力**自适应。办公内容（插件预览、审查卡、办公推荐、快捷方式）对**所有账号**可见；终端、Git/变更、命令详情、diff 等开发面板只对**开发者账号**显示。

能力由服务端按 viewer 计算并随 `/desktop/policy` 下发为 `developmentAllowed`；本机没有第二份档位状态，也没有 localStorage 偏好。

展示层之外，CLI 执行侧同步加硬门禁：办公账号不能使用 `WebFetch`、`js`/`mcp__node_repl__js*`，
不能在 Bash 里执行联网、部署与装包命令（`git push/clone`、`curl/wget/ssh/scp/rsync`、`docker push`、
`kubectl/helm/terraform`、`vercel/netlify/wrangler`、`npm/pnpm/yarn publish|install`、`pip install` 等），
MCP 只放行官方办公与工程连接器白名单（用户自配 MCP 一律拒绝；`jupyter-notebook` 因能执行任意
Python 也不在白名单）。本地 Bash、文件写入、`WebSearch`、动态工作流与工程软件连接器
（`mcp__engineering__*`）保留。

四件套依赖（python-docx / openpyxl / python-pptx 等）随内置 Python 打包，办公账号不需要联网装包。
门禁实现与已知局限见 `docs/已完成/已完成-编程模式权限-方案-v1.md` §7。

文件名统一打开文件内容不在本次范围：当前文件名在携带 patch 时仍打开单文件 Diff，否则打开文件；它不是工作区「审查」标签。

## 产品行为

| 场景 | 办公账号 | 开发者账号 |
| --- | --- | --- |
| 插件预览（输入框上方） | 显示 | 显示 |
| 审查快捷卡、办公推荐池 | 显示 | 显示 |
| Git 分支 / worktree 胶囊 | 不渲染 | 显示（窄窗口隐藏胶囊，右侧 Git 面板仍可操作） |
| 命令执行、执行分组 | 保留摘要与状态；隐藏命令、输出、展开 | 按原有规则展示 |
| 文件编辑、修改分组 | 保留文件摘要与入口；隐藏展开、内联 Diff、增删行数 | 保留修改详情 |
| 对话状态、轮次变更 | 隐藏 Git 环境区与轮次变更汇总 | 保留 |
| 终端、Git/变更新建入口 | 隐藏 | 保留 |
| 已打开的面板 | 终端/Git 标签不渲染 | 正常显示 |
| 顶部外部打开方式 | 仅文件管理器 | 已安装编辑器、终端及文件管理器 |

已授权用户的既有面板不会被关闭；能力变化只影响入口可见性与详情展开。

## 状态归属

```text
服务端 /desktop/policy（按 viewer 计算 developmentAllowed）
    -> Host reactorPolicyCache（desktop-policy.json，唯一写入者）
        -> Root 应用策略：store.developmentAllowed
            -> useIsOfficeAccount() / useIsFocusedMode()（展示投影，只读）
            -> UI：开发面板可见性、工具详情收敛

useAppPanels / taskSidePaneMemory -> 已打开标签、选中项、折叠状态（能力不改写）
Terminal / TerminalSession      -> 终端会话、PTY
CLI/runtime -> 原始事件与任务状态（本阶段不参与）
```

- `developmentAllowed` 三态：`null` = 策略未就绪（展示层按办公账号处理）；`true` = 开发者账号；`false` = 办公账号。
- 本地独立使用（未登录 / 无企业服务端）：Root 置 `true`，避免本地开发能力被误锁；企业登录后以服务端策略为准，策略缺失按 `false`。
- 管理员恒为开发者账号（服务端 `CodingAllowed` 对 `platform_admin` 恒 true）。
- 旧 localStorage `zcode-interface-mode` 不再读取，也不再写入；残留值无副作用。
- workspace 身份仍使用 `workspaceIdentity?.trim() || workspacePath`；能力变化不改变远程连接、owner 或任务作用域。

## 验收

见 [账号能力与统一窗口验证](../testing/general-coding-mode-verification.md)。桌面用例：`packages/desktop/test/e2e/ui-shell/navigation/account-capability-window.test.ts`。

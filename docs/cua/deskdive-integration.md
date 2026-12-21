# DeskDive 桌面引擎接入说明（Windows 电脑控制）

> 状态：已接入 built-in MCP server（`deskdive`）。替代官方 `computer-use`（占位实现，当前构建恒返回不可用）。

## 1. 结论与选型

- 引擎：[lymvista/DeskDive](https://github.com/lymvista/DeskDive) `0.4.1`（MIT OR Apache-2.0，Rust 单二进制，Windows x64 预编译）。
- 接入方式：**旁挂 stdio MCP server**，不碰 `packages/zcode-cua`、`node-repl-host`、`cua-permission-broker`。
  - 官方 native CUA（macOS 签名 Helper + TCC）在 Windows 没有现成数据面；DeskDive 直接补齐 Windows。
  - 未来如需切换，可按 `desktopEngine: "deskdive" | "official"` 收敛为二选一，本接入点是唯一入口。

## 2. 代码接入点

| 文件 | 作用 |
| --- | --- |
| `apps/zcode-cli/packages/bootstrap/src/app/deskdive-runtime.ts` | 只读探测 `deskdive.exe`（含随包 `resources/tools/deskdive` 候选）、拼 `mcpServer` 配置、挂技能根；`ensureDeskDiveDaemon` 幂等确保常驻 daemon 运行；不创建/不移动任何业务文件 |
| `apps/zcode-cli/packages/bootstrap/src/app/create-app.ts` | 按 `REACTOR_DESKTOP_CONTROL_ENGINE`（`auto`/`deskdive`/`native`）决定是否注册 `deskdive` 与是否在 `node_repl` 保留原生 computer-use（浏览器不受影响）；注册前 `await ensureDeskDiveDaemon(...)` 稳定多会话调用；技能根并入 `engineeringSkillRoots` 入参 |
| `packages/desktop/scripts/prepare-deskdive.mjs`、`third-party/deskdive/`、`packages/desktop/electron-builder.config.js` | 校验 vendored DeskDive 0.4.1 的 manifest/哈希并暂存到 `bundled-tools/win32-x64/deskdive/`（exe + 许可文件 + `SOURCES.json`）；`extraResources` 打进 `resources/tools/deskdive/`，`afterPack` 断言 `deskdive.exe` 存在 |
| `packages/desktop/src/main/desktopRuntimeEnv.ts` | 解析内置 exe（打包态 `resources/tools/deskdive/deskdive.exe`，开发态 `bundled-tools/win32-x64/deskdive/deskdive.exe`）并注入 `REACTOR_DESKDIVE_PATH` 给 Host/Agent |
| `packages/services/src/node.ts` | `resolveSpawnEnv` 把 app 设置 `desktopControlEngine` 注入 Agent spawn env `REACTOR_DESKTOP_CONTROL_ENGINE` |
| `packages/shared/src/validationAppSettings.ts`、`protocol.ts`、`runtimeEnv.ts` | 设置 schema / `AppSettings` 字段 / env 常量（`DESKTOP_CONTROL_ENGINE_MODES`、`REACTOR_DESKTOP_CONTROL_ENGINE_ENV`） |
| `packages/ui/src/settings/ComputerUseSection.tsx` | 设置页「桌面控制引擎」下拉（自动 / 仅 DeskDive / 仅 Reactor 原生） |
| `apps/zcode-cli/packages/bootstrap/deskdive-skills/deskdive/SKILL.md` | 随包内置技能：observe → act → observe 黄金循环、envelope、归一化坐标、暂停/确认、状态处理 |
| `apps/zcode-cli/packages/bootstrap/tests/deskdive-runtime.test.ts` | 单测：查找优先级、策略门、关闭开关、stdio 配置形状 |

### 注册出来的 MCP 配置

```json
{ "type": "stdio", "command": "<deskdive.exe 绝对路径>", "args": ["mcp"], "timeoutMs": 600000 }
```

与官方 `deskdive mcp --print-config` 输出的 `mcp.servers.deskdive`（`command: [<abs exe>, "mcp"]`）是同一 stdio 契约；
Reactor 没有用户可编辑的 `mcp.json` 入口，所以在 bootstrap 内置注册（等价于把 print-config 那一项自动写进宿主配置）。
官方“不要改动现有供应商/环境变量”的原则保持不变：DeskDive 的模型路由只写在独立的 `~/.config/deskdive/deskdive.toml`。

- 不传 `--headless`：本机悬浮 HUD 是风险动作 **Confirm** 与清理物理输入暂停（Paused）的唯一入口。
- MCP 工具（6 个）：`desktop_observe`、`desktop_act`、`overlay_annotate`、`session_status`、`session_resume`、`session_stop`。
- `session_resume` 只是只读检查，**不能**清暂停/待确认；阻塞态只能由用户在 HUD 上点继续/确认。

## 3. 查找顺序、开关与策略门

`findDeskDiveExecutable()` 按优先级：

1. `REACTOR_DESKDIVE_PATH`（可指向 exe 本身或所在目录；Host 在 `buildHostProcessEnv` 会把内置 exe 注入到该变量）
2. **随包内置**：`zcode.cjs` 所在 `resources/glm` 上一级的 `resources/tools/deskdive/deskdive.exe`（安装包 `extraResources` 带入）
3. `%LOCALAPPDATA%\DeskDive\bin\deskdive.exe`（官方 `install.ps1` 默认安装位置）
4. `%LOCALAPPDATA%\Programs\DeskDive\deskdive.exe`（手动解压落位 / 旧位置兼容）
5. `%ProgramFiles%\DeskDive\deskdive.exe` / `%ProgramFiles(x86)%\DeskDive\deskdive.exe`
6. `PATH` 上的 `deskdive.exe`

随包二进制的来源登记在 `third-party/deskdive/`（`manifest.json` 固定 `v0.4.1` 的归档/exe SHA-256 与许可文件清单）；`prepare:deskdive` 会校验哈希后暂存，缺失或不匹配直接让打包失败，避免产出缺引擎的安装包。

门控：

- 常驻 daemon（稳定多会话调用）：`create-app` 在注册 `deskdive` 前调用 `ensureDeskDiveDaemon`
  （先 `deskdive daemon status --json`，未运行才 `deskdive daemon start --json`；并发启动竞争时
  复查一次；失败只记 debug，不阻塞会话创建）。daemon 占住单实例 `runtime.lock`，各会话 spawn 的
  `deskdive.exe mcp` 经本地 IPC 共享同一个 DeskDive 会话，避免 0.4.1 多会话/残留进程的锁冲突。
  重启机器后首个会话会自动拉起 daemon，无需手动启动。
- 桌面控制引擎（设置页「电脑控制 → 桌面控制引擎」→ app 设置 `desktopControlEngine` → Host 在 spawn Agent 时注入 env `REACTOR_DESKTOP_CONTROL_ENGINE`，**重启应用/下次启动 Agent 生效**）：

  | 引擎 | DeskDive MCP | node_repl 原生 computer-use | 说明 |
  | --- | --- | --- | --- |
  | `auto`（默认） | 就绪时注册 | 开启（插件启用 + 策略放行时） | DeskDive 优先；会话 paused/terminated 时模型可降级到原生，桌面能力不归零 |
  | `deskdive` | 就绪时注册 | 关闭 | 仅 DeskDive（接入初版行为） |
  | `native` | 不注册 | 开启（插件启用 + 策略放行时） | 仅 Reactor 原生 computer-use |

  缺省 / 非法取值一律按 `auto`。模型侧优先级与兜底规则写在 `deskdive-skills/deskdive/SKILL.md`「自动模式的兜底」。
  注意：DeskDive `session paused/terminated` 在 0.4.1 的 MCP 面没有恢复手段（`session_resume` 只读），
  这也是 `auto` 必须同时保留原生 CUA 的原因 —— 两者并行注册，不是二选一。
- 组织策略 `desktop-policy.json`（Host 写 / CLI 读）：`policy === null`（本地独立 / 未登录）不限制；
  非 null 时必须 `computerUseAllowed === true` 才注册 —— 与官方 CUA 同一道门。
- `REACTOR_DISABLE_DESKDIVE=1|true` 显式关闭（排查/回退；`auto` 下回退到原生）。
- 找不到 exe 时静默不注册（debug 日志），不影响 `node_repl` / `engineering`；`auto` 下由原生兜底。

## 4. 运行前提（本机）

- 配置文件：`~/.config/deskdive/deskdive.toml`（`version = 1`；`[routing] brain[decide=local motor=direct verify=os speech=disabled]`；
  `[providers.<id>] kind="openai-compat"` 指内网模型网关）。
- 自检：`deskdive doctor --json`、`deskdive provider test <id> --role brain --json`。
- 本机物理键鼠一动会自动 Paused；风险动作走 HUD 待确认。

## 5. 与上游同步策略

原则：**不 vendor 上游源码进 monorepo、不追 main；钉 release tag，只用公开契约。**

依赖的契约面（升级时逐项核对）：

- 子命令：`deskdive mcp`（stdio JSON-RPC：`initialize` / `tools/list` / `tools/call`）
- 6 个工具名与参数 schema（`desktop_observe` / `desktop_act` / `overlay_annotate` / `session_status` / `session_resume` / `session_stop`）
- `envelope` 字段：`session_id`、`generation_id`、`seq`、`command_id`、`scene_revision`、`observation_id`
- `desktop_act` 状态：`executed` / `verified` / `applied_unverified` / `planned` / `reviewing` / `block` / `nack`
- `deskdive.toml` `version = 1` schema 与 `--json` 输出形状

升级 checklist：

1. 读上游 release notes / CHANGELOG，特别留意 config 迁移（0.3 → 0.4 曾带 `config migrate`）。
2. 替换 `%LOCALAPPDATA%\DeskDive\bin\`（官方 install.ps1 默认位置）下的 exe 及许可证文件，记录新版本号与 sha256。
3. 跑单测：`vitest run tests/deskdive-runtime.test.ts`（bootstrap 包内）。
4. 跑冒烟：`deskdive --version` → `deskdive doctor --json` → `deskdive provider test <id> --role brain --json` →
   MCP `initialize` / `tools/list`（应 6 个工具）→ 一次 `desktop_observe` + 一次 `desktop_act`（如打开记事本）。
5. 若需要上游行为改动：优先向上游提 PR；短期用 fork 钉 tag / patch 栈，禁止把上游源码拷进本仓库改。
6. 更新本文档的版本号与注意事项。

Windows 上第 2、3、4 步的可复制命令（旧 zip 留作回滚）：

```powershell
# 1) 看当前版本 & 上游新版本（内网不通就浏览器开 releases 页）
$dd = Join-Path $env:LOCALAPPDATA "DeskDive\bin\deskdive.exe"
& $dd --version
(Invoke-RestMethod "https://api.github.com/repos/lymvista/DeskDive/releases?per_page=5") | Select-Object tag_name, published_at

# 2) 退出正在运行的 DeskDive，解压新 zip 覆盖安装目录
Get-Process deskdive -ErrorAction SilentlyContinue | Stop-Process -Force
#   将新 zip 解压出的 deskdive.exe / LICENSE-* / NOTICE / THIRD_PARTY_LICENSES 覆盖到安装目录

# 3) 冒烟：版本、自检、模型路由、MCP 工具清单（应返回 6 个工具）
& $dd --version
& $dd doctor --json
& $dd provider test magpie --role brain --json
@('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}','{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}','{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}') | & $dd mcp

# 4) 契约单测（仓库内，bootstrap 包目录）
& "<repo>\node_modules\.bin\vitest.cmd" run tests/deskdive-runtime.test.ts
```

> 升级 DeskDive 不需要改 Reactor 代码：`deskdive-runtime` 每次会话启动时现查 exe、现 spawn `deskdive mcp`，
> 覆盖安装目录后新会话即生效。只有「工具名 / envelope / 状态枚举 / toml schema」变了才需要改代码并走上面第 5 步。

## 6. 待办（后续阶段）

- UI 侧「电脑控制」入口状态与 HUD 提示（提示用户到 DeskDive 悬浮条确认/继续）。
- 契约测试进 CI（上述契约面 + `tools/list` 工具名快照）。
- 已完成：`third-party/deskdive/` 登记 0.4.1 二进制（版本、sha256、许可证），`prepare:deskdive`
  暂存并由安装包分发到 `resources/tools/deskdive`；Host 注入内置 exe 路径；`create-app` 自动确保
  daemon 运行；打包链测试覆盖技能暂存与二进制校验。

## 7. 在 Reactor 里怎么用

- 让改动生效：dev 跑 `pnpm dev:desktop`（`build-desktop-agent-cli.mjs` 会重建 `zcode.cjs` 并经
  `stage-agent-bundle.mjs` 暂存 `glm/packages/deskdive-skills`）；打包链走 `prepare:agent-bundle`（同样暂存技能）。
- 使用形式：在 Reactor 会话里用自然语言下指令（「帮我打开记事本并输入 …」「看看我现在的桌面」），
  模型按 `deskdive-desktop` 技能自动走 `desktop_observe → desktop_act → desktop_observe`；
  需要确认的动作在 DeskDive 悬浮 HUD 上点确认，物理键鼠一动会自动暂停、需在 HUD 点继续。
- 设置页「电脑控制」里选择「桌面控制引擎」：默认「自动（DeskDive 优先）」= DeskDive MCP + 原生 computer-use
  并行注册，模型优先 DeskDive、会话阻塞时降级原生；「仅 DeskDive」为接入初版行为；「仅 Reactor 原生」不注册 DeskDive。
  选择写入 `setting.json` 的 `desktopControlEngine`，Host 下次 spawn Agent 时注入，重启应用后生效。
  DeskDive 是内置 MCP server，不需要用户在 MCP 设置里手动添加；原生 computer-use 仍需上方「启用电脑控制」插件开关开启。
- 独立命令行形态（不经 Reactor 模型，用 `deskdive.toml` 里 `[routing].brain` 指向的模型）：
  `deskdive run --text-only --prompt "……"`。
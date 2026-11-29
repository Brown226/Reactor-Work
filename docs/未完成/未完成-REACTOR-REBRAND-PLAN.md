# Reactor 去品牌化改造清单

> 目标：将 ZCode 二开为自有产品 **Reactor**，做全面去 ZCode 化。
> 决策基线（已确认）：仅改造可见层 + 产品身份；官方服务先保留；使用全新数据目录 `~/.reactor`；桌面版优先；协议双注册 `zcode+reactor`；CLI 双 bin `reactor+zcode`。
>
> **总体状态（2026-11-24 核对）**：P1–P4 均已完成（各节「> 状态：已完成」为准），P5 部分完成。⚠️ **下方 checklist 的 `[ ]` 严重滞后，不可作为验收依据**——多数未勾选项已在树内落地；判断进度以各节 `> 状态：` 叙述为准。P5 真实剩余：插件市场 CDN 自建 marketplace.json、反馈/社群链接改 Reactor 自有地址、遥测显式开关（如需）；发布元数据 homepage/author 的 `example.com` 占位缺素材、Logo 矢量源缺素材需拿到资源再做。`REACTOR_*` 环境变量主名经决策不做（377 个名字，兼容期未定）。

## 零、核心认知：改"单一事实源"，而非全局替换

仓库把产品身份收口在少数几个单一事实源文件中。修改这些文件会自然传导到全仓，**不需要**全局替换 2 万余处 `zcode` 字符串（其中绝大多数是 `window.zcode`、`@zcode/*` 等代码标识符，改动风险极高且无用户可见收益）。

| 关注点 | 单一事实源 | 传导范围 |
| --- | --- | --- |
| 桌面产品身份 | `packages/desktop/scripts/desktop-product-identity.mjs` L8-24 | appId / productName / Linux 包名 |
| 运行时应用名 | `packages/desktop/src/main/desktopRuntimeEnv.ts` L61-63 | Electron `userData` 目录、进程名、ARMS |
| 业务数据根 | `packages/shared/src/user-data-dir.ts`（`USER_DATA_DIR_NAME`，消费方 `packages/services/src/paths.ts`） | 全部会话/配置/遥测落盘路径 |
| 服务端点 | `packages/shared/src/zcodeEndpoint.ts` L3-7 | 所有官方域名（已支持环境变量覆盖） |
| UI 文案 | `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts` | 界面全部可见文案 |
| CLI 文案 | `apps/zcode-cli/packages/i18n/src/locales/{zh-CN,en-US}.ts` | 命令行/TUI 可见文案 |

## 一、P1 可见品牌层（零兼容风险，首批交付）

> **状态：已完成**（2026-09-21）。文案、图标、logo 均已落地并通过验证；细节与遗留项见 [brand/README.md](../brand/未完成-README.md) 的「生产资产清单」。
> 2026-11-03 更新：产品标记已统一改为**原子 + R 方形标记**；以下“立方体”内容为历史记录。
> 历史决策：立方体（风车系列不使用）。因立方体素材内部几何非规则内缩，标记以位图接入，矢量源待补。

### 1.1 界面文案（约 190 处，集中在 4 个文件）

- [ ] `packages/ui/src/i18n/locales/zh-CN.ts`（88 处）
- [ ] `packages/ui/src/i18n/locales/en-US.ts`（91 处）
- [ ] `apps/zcode-cli/packages/i18n/src/locales/zh-CN.ts`（7 处）
- [ ] `apps/zcode-cli/packages/i18n/src/locales/en-US.ts`（7 处）

典型待改 key：`welcome.title`（Welcome to ZCode）、`login.title` / `login.description`、`startup.global.*`（正在启动 ZCode）、`titleBar.menu.help.about`（关于 ZCode）、`logout.confirm.title`、`occupationOnboarding.*`、`conversationShare.*`

**注意**：只改**文案值**，不改 i18n key 名，避免牵连组件引用。

#### 1.1.1 主进程菜单是独立的文案源（2026-09-29 补齐）

主进程菜单不走 UI 的 i18n locales，而是 `packages/shared/src/desktopMenu.ts` 的 `desktopMenuMessages`（消费方：`packages/desktop/src/main/desktopTray.ts` 托盘、`desktopApplicationMenu.ts` 应用菜单）。UI 侧改完后这里仍是旧文案，表现为托盘悬浮提示「ZCode」、托盘菜单「打开 ZCode」与「关于 ZCode」。

- [x] `packages/shared/src/desktopMenu.ts`：两个 locale 的 `tray.tooltip`、`tray.menu.openZCode`、`titleBar.menu.help.about` 改为 Reactor；key 名与 id 常量不变。
- 有意保留：`titleBar.menu.help.zcodeEndpoint`（「ZCode Endpoint」）只在 `ZCODE_ENV === "test"` 的测试构建里出现，且指向官方端点切换（P5 决策保留），未改。

### 1.2 Web 外壳

- [ ] `packages/web/index.html`：L15 `<title>ZCode</title>`、base64 内嵌 favicon、**L161-201 内嵌 SVG logo 副本（易漏改）**
- [ ] `packages/web/src/main.tsx`：L99 `"ZCode - Sign In"`、L124 `"ZCode 会话分享"`、L449 `"ZCode - Web + Server"`
- [ ] `packages/web/src/share/ConversationShareLandingPage.tsx`：L95 `brand`、L126 `"下载 ZCode"`

### 1.3 Logo（需替换为 Reactor 标记）

品牌素材见 [brand/README.md](../brand/未完成-README.md)：主标记为**八片风车（叶轮）**，配「Reactor + 数智堆脑」字标，色板已提取。

- [ ] `packages/ui/src/components/ui/ZCodeAboutLogo.tsx`：`ZCodeAboutLogo`（图标 + wordmark）与 `ZCodeWordmarkLogo` 的 SVG path 是**硬编码的 Z/C 字母字形**，需换成 Reactor 风车标记与字标的矢量路径。
- 被引用于：`WelcomeScreen.tsx`、`OnboardingWelcomeView.tsx`（L22 `aria-label`）、关于页
- ⚠️ **前置依赖**：现有素材是带底色的 JPEG，需先产出风车标记与字标的**矢量源（SVG）**才能替换 —— 见 brand/README 的「待补齐的生产资产」。
- [x] `packages/ui/src/v4/ConversationDraftEmptyState.tsx`：草稿空态水印由 ZCode 线框 Z（浅色内联 SVG + 深色 `assets/Z.svg`）换成 Reactor 标记（`ReactorLogo` / `assets/reactor-mark.png`），低透明度居中垫在问候语后面；`data-v4-draft-logo` 标记保留在包裹层上，背景主题开启时的隐藏规则（`styles.css`）继续命中。深色资产 `assets/Z.svg` 随之删除。

### 1.4 图标资产（纯替换）
- [ ] `packages/desktop/build/`：`icon.icns`、`icon.ico`、`icon.png`、`icons/`（16–1024 全尺寸）、`icon_installer.icns/ico/png`、`icon_windows.png`
- [ ] `packages/desktop/build/dmg_background.png` 与 `@2x`（macOS 安装盘背景，含 ZCode 字样）
- [ ] `public/logo/icons/`（全套 + icns/ico）、`public/icon_512@2x.png`
- [ ] `packages/web/public/favicon.ico`
- [ ] 托盘图标：`packages/desktop/build/icon.ico` → 打包为 `resources/tray_icon.ico`（electron-builder L612-621）

### 1.4.1 品牌色接入（与 P4 视觉一并进行）

brand/README.md 已提取完整色板，核心取值：

- 品牌蓝 `#0061AF`（字标主色）
- 深蓝底 `#032D73` / `#02174B`
- 青（主强调）`#2FE0F9`
- 紫（次强调）`#B384E8`

### 1.5 版本号统一为 1.0.0

上游版本号全部清出产品面：根 `package.json`（驱动设置页「应用信息」、`build-meta.json`、
CLI `--version` 与 mock-cdn 开发目录名）与 `packages/desktop/package.json`（缺 version 时
`app.getVersion()` 回退成 Electron 运行时版本，关于对话框因此显示 `41.0.3`）都落到 `1.0.0`；
`apps/zcode-cli/package.json` 与 `server/` 工作区各包同值。

**有意不改**（会破坏缓存路径 / 上游追踪）：

- 插件版本 `packages/zcode-cua`(0.6.3)、`browser-use-plugin`(0.5.1)、`superpowers-plugin`(5.1.0)、
  `zcode-guide-plugin`(0.2.0)、`node-repl-host`(0.6.0) 与 `official-plugin-definitions.ts` 的同名字段：
  它们追踪上游 runtime / marketplace 条目，改动会让插件 UI 展示、缓存路径与 marketplace 三方错位。
- 协议版本（`SERVER_REMOTE_PROTOCOL_VERSION` 等）、schema 版本、依赖版本：与产品版本无关。

连带注意：自动更新源仍是官方端点（P5 决策保留），版本降到 `1.0.0` 后「检查更新」会把
上游新版本一律判为可更新——这是预期，不是回归。

### 1.6 验证

```bash
pnpm typecheck
pnpm lint
pnpm dev:desktop   # 肉眼确认界面文案与图标
```

## 二、P2 产品身份（与官方版平行共存）

> **状态：已完成**（2026-09-21）。身份单一事实源、运行时应用名、electron-builder 消费方、安装器、Linux 集成、CLI 双 bin 均已落地。
>
> **已定值**：appId `com.cnpe.reactor`（Preview 为 `com.cnpe.reactor.preview`）、productName `Reactor` / `Reactor Preview`、Linux 包名与可执行名 `reactor` / `reactor-preview`、开发态 AUMID `com.cnpe.reactor.dev`。
>
> **⚠️ 待替换的占位值**（对外发布前必须替换，已在代码中留 TODO）：
> - `electron-builder.config.js` 的 `homepage` → 现为 `https://example.com`
> - `author.email` / `maintainer` → 现为 `dev@example.com`
> - `author.name` / `maintainer` → 现为 `China Nuclear Power Engineering Co., Ltd.`（据 appId 推断，待确认）
> - `about.ts` 的版权主体 → 现为占位 `Reactor`
>
> **仍沿用旧名的部分**（有意保留，见下方各条）：CLI 产物文件名 `zcode.cjs`、CLI 发行包目录 `dist/zcode/` 与 tarball 名、`ZCODE_*` 环境变量、`@zcode/*` 包名。
>
> **打包验证状态**：代码验证全部通过（typecheck 0 错、lint 0 error、架构检查 0 违规），身份解析经脚本确认。实际打包在 Windows 上**被环境阻塞**：electron-builder 解压 `winCodeSign` 工具集时因 Windows 符号链接权限不足失败（7z 报 `Cannot create symbolic link`），该步骤同时负责写入 exe 的版本信息与图标、以及后续签名，因此 `signApp` 未能完成，NSIS 安装包未产出。
> **解除方法**：开启 Windows 开发者模式（设置 → 系统 → 开发者选项）或以管理员身份运行终端，然后重跑 `pnpm bundle:desktop -- --os win --arch x64`。注意此时 exe 的「属性 → 详细信息」（ProductName / 版权）与图标才会被写入；工具链就绪前，产物仍是 Electron 的默认元数据。



### 2.1 单一事实源

- [ ] `packages/desktop/scripts/desktop-product-identity.mjs` L8-24
  - `appId: "dev.zcode.app"` → 你的 appId
  - `productName: "ZCode"` → `"Reactor"`
  - `linuxExecutableName` / `linuxPackageName`：`zcode` → `reactor`
  - L17-24 Preview 身份同步；L87 开发态 AUMID `cn.aminer.zcode` → 自有

### 2.2 Electron 运行时身份

- [ ] `packages/desktop/src/main/desktopRuntimeEnv.ts` L61-63：`runtimeApplicationName`（`ZCode Dev`/`ZCode Preview`/`ZCode` → Reactor 系列）
  - 该值经 `index.ts` L261 `app.setName()`、L274 `process.title` 生效，并决定 L75 的 `userData` 目录

### 2.3 electron-builder 消费方（消费身份，非定义方）

- [ ] L459 `homepage: "https://zcode.z.ai"` → 自有站点
- [ ] L460 `author: { ... "ZCode <dev@zcode.z.ai>" }`（deb/fpm 校验）
- [ ] L649-656 **协议双注册**：`schemes: ["zcode", "reactor"]`
- [ ] L167 `WINDOWS_INSTALL_MANIFEST_NAME = ".zcode-install-manifest"` → `.reactor-install-manifest`
- [ ] L703 `maintainer: "ZCode <dev@zcode.z.ai>"`（Linux）

### 2.4 安装器与 Linux 集成

- [ ] `packages/desktop/build/installer.nsh` L4-27：安装器日志名 `ZCode-installer.log` / `ZCode-uninstaller.log`、清单名
- [ ] `packages/desktop/src/main/desktopLinuxDeepLinkRegistration.ts` L11-13：`zcode.desktop` 文件名、`x-scheme-handler/zcode`（需同时注册 reactor）
- [ ] `packages/desktop/src/main/desktopLinuxAppImageIcon.ts`：hicolor 图标名

### 2.5 CLI 身份（双 bin，零回归）

- [ ] `apps/zcode-cli/packages/cli/package.json` L6-8：`bin` 增加 `reactor`，保留 `zcode`（指向同一 `./dist/zcode.cjs`）
- [ ] `packages/zcode-server-cli/package.json` L4-6：同上双 bin
- [ ] `apps/zcode-cli/packages/cli/src/process-name.ts`：`CLI_COMMAND_NAME`（新增 reactor 展示名）

**关键约束**：桌面端 spawn 的是**固定路径** `resources/glm/zcode.cjs`（electron-builder L624-628，由 `prepare:agent-bundle` 生成）。因此**产物文件名 `zcode.cjs` 不动**，只增加命令别名，避免改动桌面启动链路。

### 2.6 验证

```bash
pnpm bundle:desktop
# 检查：安装包名 / 应用名 / 图标 / zcode:// 与 reactor:// 是否都注册
```

## 三、P3 数据路径与运行时

> **状态：已完成并提交**（2026-09-21，`f2dfbfa`，37 个文件 = 34 改 + 3 新增）。
>
> 实现方式与本节原先设想的"逐处改成 `.reactor`"不同：**先把目录名收口成单一事实源常量** `USER_DATA_DIR_NAME`（`packages/shared/src/user-data-dir.ts`），再让全仓用户级路径跟随。收口时本机 `~/.reactor` 还被一个旧项目占着，故常量值先取 `.reactor-ds`；该占用解除后（旧目录已改名为 `~/.reactor---old` 留档）已改回正式名 **`.reactor`**——改名成本最终只有三处常量值（shared 一处 + telemetry/debug 各一份同值副本，那两个包刻意不依赖 `@zcode/shared`）加一次 `mv`。
>
> **常量值含前导点**，与磁盘目录名一致，使每个引用点都是从 `.zcode` 到常量的 1:1 替换。早期写成不含点的 `reactor-ds` 会让应用创建出非隐藏目录 `~/reactor-ds`。
>
> **工作区内的 `.zcode`**（`AGENTS.md`、`agents/`、`workflows/`、`config.json`、`plans/`）是项目配置的产品语义，按设计保持字面量，不在本次范围。
>
> **未收口的部分已收口**（2026-09-21 补充提交，见 `docs/已完成/已完成-data-directory-contract.md` 的契约与「有意保留」清单）。上一轮遗留的这几类现在全部改用常量：
>
> - `packages/services/src/storage/adapters/rootsResolver.ts` 的受管存储根（原先仍解析到 `~/.zcode`，而 session store 已走新目录——同一份数据两个来源）。
> - `packages/desktop/src/main/desktopDataBaseDirBootstrap.ts` 与 `desktopChromiumHardwareAccelerationBootstrap.ts` 启动期读的 `setting.json`（原先与 `desktop/src/main/index.ts` 读不同目录）。
> - settings-sync / skills / subagents / mcp-sync / commands / hooks 的 user 目录段；`zcode-server-cli` 的 server 根（原先与 `providerRuntimeResolver` 找的 `~/.reactor/server/agents` 不一致）；`zcode-agent` 的用户 cli 目录与 `storage.dir` 兜底。
> - `adapters/src/{commands,skills}/roots.ts`：**按作用域分别取目录名**——`user` 用常量、`project` 保持 `.zcode`。原先两者共用一个字面量，用户级会读回官方版的旧目录。`.agents` 兼容目录（跨工具约定）保持原样。
> - 远端部署：`packages/server/src/remote/*` 的 `~/.zcode/server` 收口到 `deployShared.ts` 的 `REMOTE_BASE` / `REMOTE_BASE_SHELL`（原先 `connect.ts` 与 `zcodeAgentBundleWrapper.ts` 各自硬编码，绕过唯一所有者）。
> - 全局 saved-workflow 根 `SAVED_WORKFLOW_GLOBAL_DIR`（原先与已迁移的 legacy 用户 workflow 根分叉，而两者本应"同一处"）、CLI 的 `DEFAULT_BASE_DIR`、`DefaultRuntimeConfig.storage`、信箱根、用户级 AGENTS.md 的提示文案与 UI 回退显示、`skillSourceFilter` 的路径匹配、桌面端「清除所有数据」的用户可见文案。
>
> **仍有意保留**（不算漏改，改动会破坏既有功能或越界）：工作区内所有 `.zcode`；`mcpUserDirectory/legacy.ts` 里作为**导入来源**的官方版 `appData/ZCode`、`appData/ai.z.zcode`；`~/.agents/**`、`~/.claude/**` 跨工具约定目录；`scripts/zcode-distribution/installer.mjs` 的 `$HOME/.zcode/runtime`（那是**安装树**不是用户数据，迁移需先决定用哪个目录名并处理已装 shim 的指向，属独立决策）。

### 3.1 业务数据根（改一行，全仓生效）

- [x] `packages/services/src/paths.ts`：`getZCodeDataRootDir()` 返回 `{dataBaseDir}/.zcode` → `{dataBaseDir}/{USER_DATA_DIR_NAME}`
  - 连带生效：`getAppConfigDir()`（`{用户数据根}/v2`）、`getConversationWorkspaceDir()`、`copyDataDirectory()`

### 3.2 其他硬编码 `.zcode` 路径

- [x] `packages/services/src/node.ts`：`ZCODE_HOME || ~/.zcode`、`~/.zcode/cli/config.json`（CLI/MCP/插件配置）
- [x] `packages/services/src/device/deviceMid.ts`：`~/.zcode/v2/telemetry-state.json`
- [x] `packages/services/src/telemetry/telemetryCore.ts`：同上
- [x] 另有 CLI 侧 15 处、桌面端 4 处、adapters 侧 9 处，合计 34 个文件，详见 `f2dfbfa`

### 3.3 环境变量策略（建议）

全仓 `ZCODE_*` 去重约 352 个，无集中定义点，且渗入部署脚本与用户 shell。

- [ ] 新增 `REACTOR_*` 为主名，**保留 `ZCODE_*` 读取别名**（读取时先查新名再回退旧名）
- [ ] 集中在 `packages/shared/src/env.ts`、`packages/services/src/paths.ts`、`packages/desktop/src/main/desktopRuntimeEnv.ts` 三处加兼容层

**注意**：Electron `userData`（`appData/ZCode`，由 `runtimeApplicationName` 决定）与业务数据（`~/.zcode`，由 `paths.ts` 决定）是**两套独立路径**，归属不同文件，都要改。

- [x] Electron `userData` 侧：`desktopRuntimeEnv.ts` 的 `runtimeApplicationName` 已随 P2 改为 `Reactor` / `Reactor Dev` / `Reactor Preview`，`userData` 随之落到 `appData/Reactor`。
- [ ] 业务数据侧：目录名已改（见上），但 `ZCODE_*` 环境变量仍是唯一名，未加 `REACTOR_*` 别名。

### 3.4 验证

```bash
pnpm typecheck   # exit 0（提交前于 P3 工作树实测）
pnpm lint        # 0 error / 70 warning。P3 触及且出现在 warning 列表里的两个文件
                 #（desktop/src/main/index.ts、services/src/node.ts）与 P3 前逐文件对比
                 # warning 数一致（各 10 条），即 P3 未新增 warning
ls -d ~/.reactor && ls ~/.zcode/v2 | wc -l   # 新目录已建；官方版 ~/.zcode/v2 仍为 34 个文件不变
```

## 四、P4 界面视觉（"界面也要改"的实质）

> **状态：已完成**（2026-09-21，`bb76c46`）。
>
> 只改**承载品牌语义的 token**（`packages/ui/src/styles.css`）：`.theme-zai-light` 的 `--color-brand` / `--color-primary` 由纯黑 → `#0061af`、`--color-accent` → `#e6f4fa`；`.theme-zai-dark` 的 brand/primary 由纯白 → `#2fe0f9`、`--color-primary-foreground` → `#082b45`、`--color-accent` → `#062a45`。
>
> **基座 `:root` / `.dark` 刻意不动**——它们本来就是蓝色 brand（`--color-sky-500`），只有 `.theme-zai-*` 才故意覆盖成单色，所以改这两块既改到点子上，又不波及未走主题切换的表面、边框、终端 ANSI 与轨迹语义色。
>
> 8 组配色经 WCAG 相对亮度对比度实测全部达标（如浅色品牌蓝对背景 5.94:1、深色青字对深藏青 9.12:1）。同时修掉 `openWorkspacePageThemeHero.tsx` 里写死的旧 accent 值（`#ebf4ff` / `#001d3d`），以及 `forceUpdatePrompt.ts`（独立窗口的内嵌 HTML，品牌色 + 文案一起改）。
>
> **未改**：`zai-light` / `zai-dark` 主题标识符与 localStorage key `zcode-theme` 保持原样。对外只显示"浅色/深色"，改名零用户可见收益，却需要写一份持久化值迁移。

文案之外，产品观感来源于 CSS 变量主题。

- [x] `packages/ui/src/useTheme.ts`：`Theme` 联合类型的 `zai-light`/`zai-dark` 是**默认主题**（默认 `zai-dark`）——标识符按上述决策保留
- [x] `packages/ui/src/styles.css`：`.theme-zai-light` / `.theme-zai-dark` 的 `--color-brand`、`--color-primary`、`--color-primary-foreground`、`--color-accent` → Reactor 品牌色
- [x] `packages/web/index.html`：localStorage key `zcode-theme` 保持原样（属保留项）；启动闪屏已换成 Reactor 方形标记

**强制约束（`DESIGN.md`）**：UI 字号只能使用 `text-ui-xl/lg/base/caption/sm/xs`；禁止 `text-sm`/`text-xs`/`text-[13px]` 或内联 `font-size`；禁止通过改 `html.fontSize` 实现字号缩放（只能改 `--ui-font-size`）。违反视为设计系统缺陷。

## 五、P5 服务解耦（后续，多数无需改码）

`packages/shared/src/zcodeEndpoint.ts` 已支持环境变量整体改指向，届时优先配 `.env` 而非改码：

| 耦合点 | 位置 | 切换方式 |
| --- | --- | --- |
| 官方端点 | `zcodeEndpoint.ts` L3-7 | `ZCODE_BASE_URL` / `ZCODE_ENDPOINT_ORIGIN` |
| OAuth | `services/src/oauth/providers/{zai,bigmodel}ProviderConfig.ts` | `ZAI_OAUTH_ORIGIN` / `ZAI_BUSINESS_BASE_URL` / `ZAI_OAUTH_CLIENT_ID` |
| 内置模型 | `config/provider/zcode-builtin.json` | `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` |
| 插件市场 CDN | `packages/shared/src/plugin-marketplaces.ts` L37（`cdn-zcode.z.ai`） | 需自建 |
| 更新源 | electron-builder L756 `publish` | 需自建 |
| 遥测 | ARMS RUM + OTLP | 运行时环境提供 |
| 反馈/社群 | `config/default.json` | 直接改配置 |

> **状态（2026-09-22）：更新源已落地，其余仍未动。**
>
> **更新源改成"自己发"而不是"改指向"**：桌面端的自更新只认服务端 manifest
> （`/api/v1/releases/electron/manifest`，打包后连 `ZCODE_UPDATE_FEED_URL` 覆盖都会被 `app.isPackaged`
> 分支忽略），所以"改向某个第三方更新源"这条本就走不通。现在由 Reactor 服务端承担：
> `server/packages/server/src/updates/`（产物登记 + manifest + 带 Range 的下载）
> 与管理台「系统 → 软件更新」页配套使用（登记 → 上传 → 上线/灰度）。
> 客户端侧只需把 `ZCODE_ENDPOINT_ORIGIN` 指向本服务对外地址，无需改码。
> 该判断来自 `packages/desktop/src/main/manifestUpdateProvider.ts` 与 `autoUpdater.ts` 的实际读法，
> 不是推测；契约细节与部署注意见 `server/README.md` §2.1。
>
> 仍然待办（都需要先有资源或决策，不是代码问题）：
>
> - **插件市场 CDN**：默认源硬编码在 `plugin-marketplaces.ts` L37，要自建一份 marketplace.json 或删掉该默认市场；
> - **反馈/社群链接**：`config/default.json` 里现在指向智谱飞书表单与 Discord，需要 Reactor 自己的目标地址（或确认清空）；
> - **遥测**：实际闸门是 `ZCODE_TELEMETRY_ENABLED && ZCODE_ARMS_RUM_ENDPOINT`（端点来自环境变量、构建产物不内嵌），
>   不配端点即不上报，因此无需改码；`ZCODE_TELEMETRY_ENABLED = true` 是常量，要"显式关"才需要改一行。

### 5.1 官方服务入口下线（2026-09-21）

官方账号服务（ZCode 账号 / Z.ai / BigModel 及其 Coding Plan）在 Reactor 界面不再提供入口。
本次只下线**入口**：`account:*` provider、权益轮询、购买 webview 等内部实现仍在代码中，
彻底删除会牵动 services / provider / 数据库迁移，属独立改造，另行评估。

| 入口 | 位置 | 处理 |
| --- | --- | --- |
| 账户菜单「升级 / 续费」 | `packages/ui/src/WorkspaceSidebarFooterUsageSummary.tsx` | 删除菜单项与入口态计算；`onUpgradeClick` 属性链原样保留，避免牵动上层调用方 |
| 设置 → 模型供应商 →「智谱」预置分组 | `packages/ui/src/settings/model-provider-section/useModelProviderNavigation.ts` | 删除 `preset` 分组与 Coding Plan 导航项，侧栏只剩「自定义供应商」 |

有意保留（不属于「官方账号服务」，本次未动）：

- 「添加供应商」模板选择页的「智谱」模板分组（`ProviderTemplatePicker.tsx`）：用自有 API Key 接第三方模型的模板，不是官方套餐。
- 账户菜单「使用统计」与头像旁的套餐徽标：本次只删「升级」一项。
- 供应商详情的 Coding Plan 卡片与连接方式 UI：侧栏已不再暴露入口，代码留待后续清理。

## 六、必须避开的坑

1. **OAuth 回调绑定 `zcode://`**：`zaiProviderConfig.ts` L27 与 `bigmodelProviderConfig.ts` L22 的 `redirectUri: "zcode://oauth/callback"` 已在 Z.ai 服务端注册。改 scheme 会断登录 → 采用**双注册**，OAuth 继续走 `zcode://`。
2. **改 bin 名牵连桌面端**：桌面 spawn 固定路径 `resources/glm/zcode.cjs` → 采用**双 bin**，产物名不变。
3. **appId/productName 改动导致与 ZCode 互不升级**：electron-updater 视其为两个产品。与"全新目录不迁数据"的决策一致，接受平行共存。
4. **不要全局替换 `zcode`**：`window.zcode`、`@zcode/*`、`ZCodeStore` 等是代码标识符，改动会破坏 API 与构建。可在产品稳定后按包逐个重构。

## 七、合规（Apache-2.0）

- [ ] 保留 `LICENSE`、`NOTICE.md`、`THIRD-PARTY-NOTICES.md`
- [ ] 保留原版权声明；不得声明原创
- [ ] 商标（ZCode 名称/Logo）不在 Apache 授权范围，去品牌化本身即合规必要动作

# Desktop 开发运行时目录

## 规则与所有者

- macOS 开发启动脚本 `packages/desktop/scripts/dev.mjs` 指定仓库根目录下的
  `.zcode-runtime/desktop-dev` 为 Electron 开发副本目录。
- `prepareDevElectronAppBundle` 通过现有 `runtimeRoot` 参数接收目录，并负责创建、
  校验和复用 `<Electron 版本>-<架构>/ZCode Dev.app`。
- 副本保留现有应用身份与 `zcode` 协议声明；Windows、Linux 和打包版本的启动逻辑不变。
- `.zcode-runtime/` 是可重建的本地产物，必须由 `.gitignore` 忽略。

## 切换与失败边界

启动脚本只使用新目录，不自动迁移或删除旧缓存。新目录不存在时，现有准备函数创建
副本；创建失败时沿用现有错误传播行为，不回退到旧目录。

## 开发模式下的 App 重启（RelaunchApp）

登录切换数据命名空间后，UI 通过 `DesktopCommandIds.RelaunchApp` 要求重启 App。
打包版由 `app.relaunch()` 直接拉起新进程；开发模式下这条路会破坏 dev server：

1. `app.relaunch()` 拉起的新 Electron 不受 `scripts/dev.mjs` 监管；
2. 旧 Electron 退出后 `dev.mjs` 随之退出；
3. `concurrently -k` 检测到 `dev.mjs` 退出，连 `vite`、`tsup` 一起终止；
4. 新窗口加载的 `http://localhost:5174` 已不存在 → `chrome-error://chromewebdata/`，表现为灰屏。

因此 dev 启动脚本通过 `ZCODE_DEV_RELAUNCH_EXIT_CODE` 环境变量向 Main 注入一个约定退出码
（当前 `75`）。Main 在未打包且读到该变量时改用 `app.exit(约定码)` 退出；`dev.mjs` 捕获
该退出码后原地重新 spawn Electron，保留 `vite`/`tsup`。打包版没有该环境变量，行为不变。

验收：dev 模式下触发 RelaunchApp 后，`dev.mjs` 日志出现
`[dev] Electron requested relaunch, restarting Electron only...`，5174 端口持续监听，
新窗口正常进入工作区。

## 验收

1. 启动脚本传入的目录与 `.gitignore` 中的目录一致。
2. 路径仍按 Electron 版本和架构隔离，准备函数的缓存复用和协议声明逻辑不变。
3. 通过脚本语法检查、类型检查、Lint 和架构检查。

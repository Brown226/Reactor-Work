# Computer Use 官方运行时资产随仓库固化

## 背景

开源导出树中的 `packages/zcode-cua` 是 fail-closed 占位包，`@zcode/node-repl-host` 的本地构建
产物也是占位版 `server.js`。此前真机验证发现：只有临时把官方 ZCode 安装目录中的
`node-repl-host/dist/mcp/server.js`、`zcode-cua-plugin` 与 `resources/tools/cua-helper` 手工复制进
预览包，原生电脑控制才能启动。正式 `pnpm build` / `bundle:desktop` 会重新生成占位产物，存在
再次退回占位实现的风险。

## 固化内容

官方 Windows x64 运行产物已纳入 `third-party/zcode-cua-runtime/`：

- `node-repl-host/dist/mcp/server.js`（5,086,776 B，SHA-256
  `27aa89b463770059a0f3e2cd131748fd019d4f1bc369d4c015b26346fd8aefef`）与
  `build-identity.json`（`pipeline-372686-87f28184`）
- `zcode-cua-plugin/` 0.6.6（SDK / docs / skills，已同步到
  `apps/zcode-cli/packages/zcode-cua-plugin`）
- `win32-x64/cua-helper/` 0.6.6（`windows-helper.js` + `ax_native.node` + express/sharp 运行时闭包，
  runtime-manifest electron 44.7.0）

来源与校验值记录在 `third-party/zcode-cua-runtime/manifest.json`，使用说明见同目录 `README.md`。

## 构建链接入

| 环节 | 行为 |
| --- | --- |
| `stage-agent-bundle.mjs` | 暂存 `node-repl-host` 后用 vendored `server.js` / `build-identity.json` 覆盖占位产物（dev 与打包共用） |
| `prepare-agent-node-bundle.mjs` | `stageOfficialPlugins` 再次覆盖 vendored server；`stageSharpForNodeReplPlugin` 检测到 vendored Helper 时，从 Helper 的 `node_modules` 向 `node-repl-host`、`browser-use-plugin`、`zcode-cua-plugin` 暂存 sharp 闭包 |
| `prepare-runtime-assets.mjs` / `prepare-windows-cua-helper.mjs` | 没有闭源 producer 时，校验并暂存 vendored `cua-helper` 到 `bundled-tools/win32-x64/cua-helper` |
| `electron-builder.config.js` | 检测到 vendored Helper 时随包 `tools/cua-helper`，并在 afterPack 校验 manifest / SHA-256 / PE 架构 / 运行依赖闭包；sharp 校验新增 `packages/node-repl-host` |
| `stage-dev-cua-plugin-runtime.mjs` | `build-desktop-agent-cli` 后为 dev 的 staged node-repl-host 与 CUA 插件暂存 sharp |

## 升级方式

1. 从新版官方 ZCode 安装目录整体替换 `third-party/zcode-cua-runtime/` 中对应文件；
2. 更新 `manifest.json` 的版本与 SHA-256；
3. 同步替换 `apps/zcode-cli/packages/zcode-cua-plugin/`，并更新
   `official-plugin-definitions.ts`、`sea-official-plugin-assets.mjs`、
   `node-repl-host/package.json`、`tool-contract.ts` 与 `packages/zcode-cua/package.json` 中的版本号；
4. 运行 `pnpm --filter @zcode/desktop prepare:runtime-assets` 和正式打包后在真机里用
   native / auto 两种引擎做一次“查看当前前台窗口标题”回归。
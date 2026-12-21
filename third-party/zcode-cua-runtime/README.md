# ZCode Computer Use 官方运行时资产（Windows x64）

本目录是 Reactor-Work 桌面安装包使用的官方 Computer Use 运行产物快照，用于替换开源导出树中
`packages/zcode-cua` 的 fail-closed 占位实现。资产来自本机安装的官方 ZCode 0.7.2 安装目录：

- `resources/glm/packages/node-repl-host/dist/mcp/server.js`
- `resources/glm/packages/node-repl-host/dist/build-identity.json`
- `resources/glm/packages/zcode-cua-plugin/`（不含 `node_modules`）
- `resources/tools/cua-helper/`（manifest 0.6.6，`win32`/`x64`，electron 44.7.0）

## 目录

```
third-party/zcode-cua-runtime/
├── manifest.json
├── node-repl-host/dist/            # 官方 node_repl MCP server bundle + build identity
├── zcode-cua-plugin/               # 官方 computer-use 插件 SDK/docs/skills（已同步到仓库插件目录）
└── win32-x64/cua-helper/           # 官方 Helper 运行时（含 express/sharp 原生闭包）
```

## 构建接入

- `packages/desktop/scripts/stage-agent-bundle.mjs`：暂存 node-repl-host 时用本目录的
  `server.js` / `build-identity.json` 覆盖本地占位构建产物。
- `packages/desktop/scripts/prepare-agent-node-bundle.mjs`：打包暂存同样覆盖，并从
  `win32-x64/cua-helper/node_modules` 暂存 sharp 闭包到 `node-repl-host`、`browser-use-plugin`、
  `zcode-cua-plugin`。
- `packages/desktop/scripts/prepare-windows-cua-helper.mjs`：没有闭源 producer 时从本目录的
  `win32-x64/cua-helper` 校验并暂存到 `bundled-tools/win32-x64/cua-helper`。
- `packages/desktop/electron-builder.config.js`：检测到本目录时把 `tools/cua-helper` 打进
  安装包，并在 afterPack 校验 manifest / SHA-256 / PE 架构 / 运行时依赖闭包。

## 升级方式

从新版官方 ZCode 安装目录整体替换上述文件，更新 `manifest.json` 的版本与哈希，并同步更新
`apps/zcode-cli/packages/zcode-cua-plugin`、`official-plugin-definitions.ts` 与 `package.json`
中对应版本号后重新打包。
# DeskDive 桌面控制引擎二进制（Windows x64）

本目录是 Reactor-Work 桌面安装包内置的 DeskDive 0.4.1 发布产物快照（`MIT OR Apache-2.0`），
用于让安装包在未单独安装 DeskDive 的机器上也能直接启用桌面控制引擎。

来源：`https://github.com/lymvista/DeskDive/releases/tag/v0.4.1`
归档：`deskdive-x86_64-pc-windows-msvc.zip`
归档 SHA-256：`17aafd418e6fd279a26078e4aff93f73de8f506dd3487e52297969a61e2df9fa`

## 目录

```
third-party/deskdive/
├── manifest.json
└── win32-x64/
    ├── deskdive.exe              # 0.4.1（SHA-256 d6ca5276…fe34d）
    ├── LICENSE-APACHE
    ├── LICENSE-MIT
    ├── NOTICE
    └── THIRD_PARTY_LICENSES/
```

## 构建接入

- `packages/desktop/scripts/prepare-deskdive.mjs`：校验本目录 `manifest.json` 与二进制
  SHA-256，暂存 `deskdive.exe` 与许可文件到 `packages/desktop/bundled-tools/win32-x64/deskdive/`。
- `packages/desktop/scripts/prepare-runtime-assets.mjs`：Windows x64 打包前自动执行
  `prepare:deskdive`。
- `packages/desktop/electron-builder.config.js`：把 `tools/deskdive` 打进安装包
  `resources/tools/deskdive/`，并在 `afterPack` 校验 `deskdive.exe` 存在。
- `packages/desktop/src/main/desktopRuntimeEnv.ts`：打包态/开发态解析内置 exe，注入
  `REACTOR_DESKDIVE_PATH` 给 Host / Agent。
- `apps/zcode-cli/packages/bootstrap/src/app/deskdive-runtime.ts`：查找顺序里也支持从
  `zcode.cjs` 所在 `glm` 目录回溯到 `resources/tools/deskdive/deskdive.exe`。

## 升级方式

下载并校验新版 `deskdive-x86_64-pc-windows-msvc.zip`，解压覆盖 `win32-x64/` 下的
`deskdive.exe` 与许可文件，更新 `manifest.json` 的 `version` / 哈希，跑
`apps/zcode-cli/packages/bootstrap/tests/deskdive-runtime.test.ts` 与桌面打包准备脚本后重新打包。

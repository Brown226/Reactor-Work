# 预装工具链（内网改造）

## 状态

- 阶段：代码就绪，制品已获取并 staged
- 上游对齐：v4.0.0 `a4b44451` 的 `preinstalled-tools`（131 个文件）
- **本地改造**：运行时 CDN 下载 → 构建期随包分发

## 上游原设计

文档插件（documents / pdf / presentations / spreadsheets）依赖 Python、Poppler、Pandoc、
qpdf、LibreOffice。用户机器上不一定有，所以 ZCode 在后台准备：

1. 预装版本已就绪且开关打开 → Agent 用预装版本
2. 否则 → Agent 用本机已有的程序
3. 都没有 → 插件提示，由用户选择等待或按 `setup.md` 自行安装

上游从 `https://cdn-zcode.z.ai/zcode/preinstalled-tools` **运行时下载**归档。

## 本地改造：构建期随包分发

本仓库是纯内网部署，安装环境访问不到该 CDN。改造点只有一处：

| 环节 | 上游 | 本地 |
| --- | --- | --- |
| 归档来源 | 运行时从 CDN 下载 | **构建期打进安装包，运行时本地拷贝** |
| 完整性校验 | sizeBytes + SHA-256 | **不变**（随包与 CDN 走同一套校验） |
| 回退 | 多 CDN 候选 | **随包未命中/校验失败时仍回退 CDN**（联网环境可自愈） |
| 安装时改写二进制路径 | `rewrite-bytes.ts` | **不变** |
| Windows 入口 shim（C） | `windows-preinstalled-entry-shim` | **不变** |

### 数据流

```text
[有网环境，人工一次]
  node scripts/prepare-preinstalled-tools-assets.mjs --fetch
    .tmp-preinstalled/<resourceId>.tar.gz   (从 CDN 下载 + 校验)

[构建期]
  pnpm prepare:runtime-assets
    → prepare:preinstalled-tools
      .tmp-preinstalled/<resourceId>.tar.gz
        → packages/desktop/bundled-tools/<platformKey>/bundled-preinstalled-tools/
      electron-builder extraResources
        → <安装包>/resources/bundled-preinstalled-tools/

[运行时]
  resolvePreinstalledArchiveRoot()          按 resourcesPath 找目录
    → download.ts 先查 findBundledArchive
      命中 → 本地拷贝 + 校验 → 完成（不走网络）
      未命中/校验失败 → 回退 manifest.downloadUrls（CDN）
```

## 制品清单（Windows x64）

| 工具 | 压缩 | 解压 | 入口 |
| --- | --- | --- | --- |
| python 3.12.16 | 101 MB | 274 MB | `zcode-python`（专用） |
| pandoc 3.13 | 40 MB | 228 MB | `pandoc`（抢先） |
| poppler 26.10.0 | 29 MB | 75 MB | `pdftoppm` 等（抢先） |
| qpdf 12.4.2 | 4 MB | 12 MB | `qpdf`（抢先） |
| libreoffice 26.8.1 | 529 MB | 1531 MB | `zcode-soffice`（专用） |
| **合计** | **0.69 GB** | **2.12 GB** | |

**代价**：Windows 安装包增大约 0.69 GB。已与用户确认接受（2026-11-26）。

## 入口方式

- **抢先入口**：入口名与系统命令同名（如 `pdftoppm`）。`bin/` 排在 Agent PATH 最前，
  所以 Agent 先找到预装版本。
- **专用入口**：名字带 `zcode-` 前缀（如 `zcode-python`）。只有插件显式调用时才用到，
  不改变用户自己的 `python3`。

## 关键约束

1. **catalog 的 `resourceId` 内容不可变**。内容变化必须用新 `resourceId`，否则随包归档与
   CDN 归档会静默不一致。
2. **随包归档也要校验**。不做「本地可信」的例外——安装包可能被截断或损坏，损坏的归档比
   缺失更难排查。
3. **随包校验失败要回退 CDN，不是直接失败**。联网环境可自愈；纯内网由后续 CDN 失败暴露。
4. **清单只属于预装进程**。`loadPreinstalledToolsCatalog` 异步读取，不能成为 Host 或聊天的
   启动屏障。
5. **`tools: null` 与空列表语义不同**。null 表示清单不可用，预装进程据此**不按 catalog
   回收任何入口或目录**——否则装配失败会被当成「全部工具移出 catalog」，删掉已安装资源。

## 与 office LibreOffice 集成的关系

`documents/pdf/presentations/spreadsheets` 四个插件的 `scripts/zcode_libreoffice.py` +
`libreoffice-profile/` 宏模板是**下游**，依赖本链提供 `zcode-soffice` 与 `zcode-python`。
本链就绪后它们才有意义。

## 相关文件

| 路径 | 作用 |
| --- | --- |
| `packages/shared/src/preinstalled-tools/` | 契约、validation、`rewrite-bytes.ts`（安装时改二进制内路径）、`node.ts` |
| `packages/desktop/src/preinstalled-tools/` | catalog、coordinator（队列）、download、archive、entries（入口脚本）、installation |
| `packages/desktop/src/preinstalled-tools/bundledArchive.ts` | **本地新增**：随包归档查找与拷贝校验 |
| `packages/desktop/src/main/desktopRuntimeEnv.ts` | `resolvePreinstalledEntryShimPath`、`resolvePreinstalledArchiveRoot` |
| `packages/ui/src/preinstalled-tools/` | 设置页卡片（`PreinstalledToolsDialog.tsx`） |
| `scripts/prepare-preinstalled-tools-assets.mjs` | **本地新增**：构建期 staging（含 `--fetch`） |
| `packages/desktop/native/windows-preinstalled-entry-shim/` | Windows 原生入口 shim（C） |

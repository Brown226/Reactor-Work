# WordCraft 作为 docx 编辑引擎接入

> 日期：2026-11-25
> 状态：草案，待评审；**范围限定 Windows x64**，已完成上游实测与真实 docx 编辑闭环
> 关联：
> - [内置文档插件查看面板规格](./2026-10-15-office-viewer-builtin-panels-spec.md)
> - [documents 插件说明](../../apps/zcode-cli/packages/documents-plugin/README.md)
> - [Office 文件预览](../ui/office-file-preview.md)
> - [ADR-0005 桌面 Office 编辑器内核与嵌入方式](../adr/0005-desktop-office-editor-embedding.md)
> - 外部草案：`wordcraft-headless-docx-editing-spec.md`（2026-11-23，本文件在其基础上重定方案）

## Feature Summary

| 字段 | 内容 |
| --- | --- |
| 变更 | `docx` 技能的「编辑已有文档」路由接入 WordCraft CLI 作为命令级引擎，替换手工 OOXML 手术 |
| 用户入口 | 对话中要求修改已有 `.docx`；不新增面板、不新增插件、不改文件树路由 |
| 状态所有者 | 编辑会话由 CLI 进程内存持有；工作区文件仍由技能既有「新文件 + 备份」语义唯一落盘 |
| 范围外 | `.xlsx`/`.pptx` 编辑、PDF 内容编辑、可视化编辑器、实时协作、`documents` 面板改造、**macOS / Linux 分发** |
| 依赖 | `wordcraft-cli 0.18.1`（**仅 Windows x64**，随桌面包分发，构建期获取） |

## 1. 背景

四件套当前分工：`documents`/`spreadsheets`/`presentations`/`pdf` 四个内置插件负责**只读查看**（MCP 面板，`DocumentOwner` 独占查看状态、从不写盘），四套生产技能负责**生成新文件**。缺的一层是：拿到一份别人给的 `.docx`，在原排版上改，并让人能审阅改了什么。

现有 `docx` 技能并非没有编辑能力——`skills/docx/routes/edit.md` 走的是 unzip → 改 XML → zip，产出 `<stem>_updated.docx`，显式要求原地改时先复制 `<stem>_backup.docx`。这条路的问题是**格式保真靠手写 XML 兜**：编号、样式继承、域、分节、图片锚点都容易在重打包时降级，且没有修订记录——人看不出 AI 改了哪一句。

WordCraft 提供纯 Rust 引擎、671 条命令级 API、原生修订/批注、headless CLI 与 stdio MCP，正好补这一层。它是 alpha 阶段项目（v0.18.1，2026-11-12 发布），所以本方案按「固定版本 + 默认产出副本 + 保留备份」设计，不接管默认生成路径。

## 2. 上游实测结论（2026-11-25）

全部数据来自本地实测，命令与产物留痕见 §10。

| 项 | 结论 |
| --- | --- |
| 版本 | `wordcraft-cli 0.18.1`，release 发布于 2026-11-12 |
| 许可证 | 仓库 `MIT OR Apache-2.0`；包内附 `LICENSE-APACHE`、`LICENSE-MIT`、`NOTICE`、`ATTRIBUTION.md` 与 13 个 `OFL-*.txt`（含 Noto Sans CJK SC、LXGW WenKai Lite 等），合计 17 个文件 |
| 命令面 | `commands --json` 实测 **671** 条；README 的 422 已过时。`parity --markdown`：**509/521 = 97.7%** |
| MCP 工具 | 实测 **18** 个：`list_commands`、`execute`、`insert_table`、`batch`、`new_document`、`open_document`、`save_document`、`type_text`、`select_text`、`get_text`、`inspect_document`、`render_page`、`list_documents`、`parity`、`screenshot`、`click`、`key`、`ui_inspect` |
| 仅桌面可用 | `screenshot`、`click`、`key`、`ui_inspect`（描述中标注 desktop app only），headless 下无意义 |
| Windows 包结构 | `portable.zip` 解压后含两个 exe：`wordcraft-cli.exe` **95,034,736 B**（CLI）与 `wordcraft.exe` **139,851,632 B**（GUI）。**只提 CLI，GUI 丢弃可省 140 MB** |
| 中文 | `convert --strict --markup` 导出含中文正文与中文批注的 PDF 成功（exit 0）；`render` 出图中文正常 |

实测编辑闭环（真实 37 KB docx，2 页 19 段含表格）：

```text
input.docx (37,139 B, sha256 未变)
  │  run --script { file.setAuthor → review.trackChanges → select.text → text.insert → review.newComment }
  ▼
redline.docx (43,358 B)
  ├─ word/document.xml 含 2 处 <w:ins w:author="Reactor AI" w:date="…">
  ├─ word/comments.xml 含 1 条批注
  ├─ info: comments=1，正文已变为 "15 percent"
  └─ convert --strict --markup → out.pdf (56,993 B, exit 0)
```

**结论：`wordcraft-cli run --script` 一条命令即可完成「打开 → 开修订 → 改 → 加批注 → 另存」，作者可注入，原文件零改动。** 这直接决定了接入形态。

## 3. 决策：CLI 引擎，不做独立 MCP 插件

被否方案（外部草案原方案）：新建 `wordcraft` 官方插件，包一层 MCP shim，注入根目录与作者、过滤工具、拦截保存类命令、实现写盘守卫（hash 基线 / staging / 原子替换 / 冲突报错），把 14 个工具暴露给 Agent。

否决理由：

1. **shim 的三项核心职责，CLI 原生已具备。** `--automation-read-root/--automation-write-root` 做路径收束；`--author` 注入修订作者；`--save <新文件>` 天然不碰原文件，写盘守卫要防的「误改原件」在默认路径上不存在。
2. **白名单的实际安全边界很薄。** `execute` 是万能命令入口，拦得住 `file.save` 字面量，拦不住等价操作序列。把 671 条命令里 13 条暴露为工具、再拦其中 4 条，收益主要在审计与提示，不在隔离。
3. **会产生第二套编辑入口。** 现有 `edit.md` 的语义已经是「默认 `<stem>_updated.docx` + 备份」，与本方案的 `redline_copy`/`in_place` 完全同义。另起插件后 Agent 要在两套入口间选，路由错误是必然的（外部草案 §12 也把它列为风险）。
4. **工程面小一个量级。** 不需要 manifest、工具白名单、shim 单测、MCP smoke、官方 definition/seed/SEA 四处版本一致性。

MCP 路线保留为后续选项：需要「工具级审计 + 面板内实时预览 + 结构化权限提示」时再评估，届时 CLI 仍是同一内核，不构成沉没成本。

保留的边界：**不引入 WordCraft GUI，不引入 egui 编辑器**，不做 `WebContentsView` 嵌入。ADR-0005 讨论的是编辑器内核与嵌入方式，本方案不替代它——headless 编辑与可视化编辑是两条线，后者仍按 ADR 现状推进或另行裁定。

## 4. 接线：作为 `docx` 技能 edit 路由的引擎

唯一入口仍是 `docx` 技能。`routes/edit.md` 的执行段从「unzip → 改 XML → zip」改为「调 WordCraft CLI」，其余语义不动：

| 现有语义 | 接入后 |
| --- | --- |
| 默认产出 `<stem>_updated.docx`，不碰输入 | 不变。`run --script` 的 `save` 指向 `<stem>_updated.docx` |
| 显式要求原地改时先复制 `<stem>_backup.docx` | 不变。技能先复制备份，再把 `save` 指向原路径 |
| 输入文件只读 | 不变。CLI 读入后不写回，除非 `save` 明确指向它 |
| 无修订 | 改为默认开 `review.trackChanges` + `file.setAuthor`，产出可审阅的 redline |

```mermaid
flowchart LR
  A[Agent 收到改 docx 请求] --> B[docx 技能 edit 路由]
  B --> C{引擎可用?}
  C -->|是| D[wordcraft-cli run --script]
  C -->|否 ENGINE_UNAVAILABLE| E[回退 unzip 改 XML 旧路径]
  D --> F[<stem>_updated.docx 带修订]
  D --> G[可选 convert --strict 出 PDF]
  F --> H[documents 面板只读复核]
  E --> H
```

引擎不可用时的回退是**技能内**的，不是产品级降级：`wordcraft-cli` 缺失时按现有 `env_check.sh` 报缺件、走旧路径并提示保真度降低，不阻断任务。这与四件套面板「不可用则回退 Preview Pane」是两种不同层的回退，不要混用。

`documents` 面板刷新无需改动：解析缓存键已是 `${size}:${mtimeMs}`（`office-runtime/src/adapters/files.ts:116`），文件变了重新 `open_document` 即拿到新解析，不需要文件监听。

## 5. 资产与平台矩阵

### 5.1 实测资产（仅 Windows x64）

**范围决定：只支持 Windows x64。** macOS / Linux 不进矩阵——没有实测过的平台不写进配置，
避免出现「配置在、实际没验证」的半成品。其他平台跑 staging 脚本会直接报错；技能检测不到
引擎时回退到 OOXML 手术路径，任务不中断。要扩平台时的做法见 §11。

压缩包（hash 取自上游 `SHA256SUMS.txt`，本地已复算）：

| 平台 | 资产名 | 压缩包字节 | 压缩包 SHA-256 |
| --- | --- | ---: | --- |
| Windows x64 | `wordcraft-0.18.1-windows-x64-portable.zip` | 117,973,734 | `257f670514057cb14967b88c85ac82d165da43ee7671e185acead61420af0389` |

解包后 CLI 二进制（本地实测）：

| 平台 | 文件名 | 解包后字节 | 二进制 SHA-256 |
| --- | --- | ---: | --- |
| Windows x64 | `wordcraft-cli.exe` | 95,034,736 | `30981622793de8ef7e1bda4aa577cef104527107b1f9fc89719208ab20081211` |

> 体积口径容易混：**117.97 MB 是压缩包**，**95.03 MB 是解包后的 CLI**，同一压缩包里还有
> 139.85 MB 的 GUI `wordcraft.exe` 被排除。引用时不要互相替代。

**校验源选择**：压缩包以上游 release 页 `SHA256SUMS.txt`（5,076 B，另有 `.asc` 签名）为事实源，
脚本内置压缩包 hash 校验下载物。**不采用「首次 `--record` 一次就固化」**——自记录只能防后续
漂移，防不住首次抄错。

### 5.2 解析顺序

沿用 `file-tools`/`ripgrep` 的只读资产模式：

```text
packages/desktop/bundled-tools/win32-x64/wordcraft/     （.gitignore 排除，构建期生成）
  wordcraft-cli.exe
  LICENSE-APACHE   LICENSE-MIT   NOTICE   ATTRIBUTION.md   OFL-*.txt
        │ electron-builder extraResources（仅 win32 分支）
        ▼
<app resources>/tools/wordcraft/                        （打包态）
```

解析顺序：

1. `ZCODE_WORDCRAFT_CLI_PATH`（测试 / IT 覆盖）
2. `<process.resourcesPath>/tools/wordcraft/wordcraft-cli.exe`（打包态）
3. `packages/desktop/bundled-tools/win32-x64/wordcraft/wordcraft-cli.exe`（开发态）
4. 都没有 → `ENGINE_UNAVAILABLE`，技能走旧路径

`extraResources` 必须挂在 `targetPlatform.os === "win32"` 分支里：无条件加会让 macOS/Linux
打包因 `from` 目录不存在而失败。`ripgrep` 的映射是写法样例（`to: "tools/ripgrep"`）。

注意现状：`office-engines` 虽有 `prepare-office-engines-assets.mjs`，但**尚未在
`extraResources` 接线、脚本也无调用方**，本地 `bundled-tools/win32-x64/` 下无该目录。本方案
不复用这条半成品链路，直接按 `ripgrep` 的完整链路做。

**运行时注入（必须，否则功能不可用）**：`resources/tools/wordcraft` 不在系统 PATH 里，
技能里写的裸命令 `wordcraft-cli` 解析不到。由
`packages/services/src/runtime-tools/wordcraftEnv.ts` 的 `buildWordcraftEnvPatch()` 负责：
按上面的候选链找到 CLI 后，注入 `ZCODE_WORDCRAFT_CLI_PATH` 并把其目录并入 `PATH`，
再由 `runtimeCommandEnv.ts` 的 `buildRuntimeProcessEnvPatch()` 合并进 agent 进程环境。
找不到资产时不注入任何变量（技能回退旧路径）。

```text
ZCODE_WORDCRAFT_CLI_PATH（显式）
  > ZCODE_SERVER_RUNTIME_ROOT/tools/wordcraft/wordcraft-cli.exe
  > <resourcesPath>/tools/wordcraft/wordcraft-cli.exe      ← 打包态
  > bundled-tools/<platformKey>/wordcraft/wordcraft-cli.exe ← 开发态
  > null → 不注入，技能回退
```

不扩 `RuntimeToolId`：那张表被 `REMOTE_RUNTIME_TOOL_RUNTIME` 用
`satisfies Record<RuntimeToolId, …>` 约束，加一个 id 等于往远程部署表塞进一个永不使用的
条目。`officeEngines` 走的是同一套独立 patch 的路子，这里保持一致。

### 5.3 内网构建约束（外部草案缺失项）

本仓为纯内网部署，**运行时不得访问公网**。资产获取发生在**构建期**：

- 脚本默认从 release URL 下载 → 仅限有外网的构建机；
- 内网构建机用 `--asset-dir <dir>` 从本地预置包读取，校验 hash 后同样产出资产树；
- 两种来源产出完全一致，hash 不符即失败，不允许跳过校验；
- 不引入运行时下载、不引入按需安装。

## 6. 编辑会话与写盘

不做自建写盘守卫，靠「默认产出新文件 + CLI 不写回输入」保证安全，边界如下：

| 关注点 | 处理 |
| --- | --- |
| 基线冲突 | 技能记录输入文件 `size + mtime + sha256`，写入前复算；不一致则重新读取后再生成，不覆盖 |
| 备份 | 原地模式先复制 `<stem>_backup.docx`（现有 `edit.md` 步骤，不新增机制） |
| 原子性 | CLI 的 `save` 写新文件，不经临时文件替换；原地模式由技能先备份再覆盖，失败可从备份恢复 |
| 并发 | 同一路径在单次技能执行内串行。跨进程不设锁，靠基线冲突检测。**不引入超时掩盖**（AGENTS.md 约束） |
| 清理 | 中间产物放会话工作目录，随任务结束清理；备份按现有技能策略保留 |

作者名：默认 `Reactor AI`，可由 `ZCODE_WORDCRAFT_AUTHOR` 覆盖（组织名/用户名拼接由设置项决定，见 §10 未决 3）。

## 7. 严格 PDF

`convert <in> <out>.pdf --strict`：按上游文档，无法绘制字符、图片缺失或无法解码时**不写文件**，
exit 3，stderr 输出一行 JSON 报告（缺字形码点与数量、缺图 part、是否截断）。

> ⚠️ 本地只验证了**通过分支**（含中文正文与批注，exit 0）。拿 Tifinagh 构造的缺字样本仍被
> 字体回退兜住、照常出件，**拒绝分支未复现**（见 §9.2）。在补上反向用例之前，不要把
> 「缺字必拒」写进对外说明或技能提示。

与现状对比：`edit.md` 的 Step 5 用 `libreoffice --headless --convert-to pdf`，缺字会静默产出
不完整 PDF。接入后：

- 默认仍可用 LibreOffice（速度快、对复杂对象兼容好）；
- 交付场景要求严格出件时用 `--strict`：失败不写文件、给出缺什么，由技能决定重试
  （换字体/随包字体）还是转人工。

`render <in> <out.png> --page N [--strict]` 同时给出分页图，可作为「改完自检」的手段，补上现在只能读文本或截图的空缺。

## 8. 许可与合规

- 随包分发的必有：`LICENSE-APACHE`、`LICENSE-MIT`、`NOTICE`、`ATTRIBUTION.md`、13 个 `OFL-*.txt`（实测合计 17 个文件）。
- 这些文件已实测存在于 Windows 包的根目录，提取时与 CLI 一并复制到 `bundled-tools/win32-x64/wordcraft/`。
- 只分发 CLI，不分发 GUI，不涉及 WordCraft 的应用名、图标与界面素材；不修改二进制。
- 本仓库包装代码（脚本、技能文档）沿用 Apache-2.0。

## 9. 验收

### 9.1 已完成（2026-11-25，Windows x64）

| 项 | 结果 |
| --- | --- |
| 压缩包 hash | `257f6705…0389` 复算一致 |
| CLI 二进制 hash / 体积 | `30981622…1211` / 95,034,736 B 与上游发布一致 |
| `--version` | `wordcraft-cli 0.18.1` |
| 命令面 | 671 条；parity 509/521 = 97.7% |
| MCP 工具 | 18 个，4 个 desktop-only |
| 真实文档编辑 | 37 KB docx → 43 KB redline；`w:ins` ×2 作者正确；批注 1 条；原文件 sha256 未变 |
| 严格 PDF | 含中文正文与中文批注，exit 0 |
| 渲染 | 1224×1584 PNG，标题/表格/列表/中文正常 |
| 资产 staging | 下载与 `--asset-dir` 两条来源均产出 91 MiB 树 + 17 个许可证；GUI 已排除 |
| 运行时注入 | `buildWordcraftEnvPatch()` 开发态命中 `bundled-tools/win32-x64/wordcraft`；显式 env 优先于内置资产；无资产时不注入 |
| 平台门禁 | 传 `--platform linux-x64` 等非 Windows 值直接报错，不产生资产 |

### 9.2 待补

- **缺字拒绝未复现**：用 Tifinagh（U+2D30…）构造的文档在 `--strict` 下仍然出件（exit 0）——
  引擎走了字体回退。说明 `strict` 的判定比预期宽松，需要更极端的样本（真·无字体可替换）
  才能验证拒绝分支。**在验证前不要在文档里承诺「缺字必拒」。**
- 复杂对象降级样本：编号、域、分节、图片锚点、脚注、邮件合并域。
- Windows 中文路径与长路径下的 CLI 行为（本次 fixture 用英文文件名，未覆盖）。
- 密码保护文档的行为（CLI 支持 `password` 透传，未实测）。

### 9.3 门禁

- 定向 `oxlint`（脚本 + 测试 + builder 配置 + services 新文件）：0 error / 0 warning。
- `pnpm test:engineering packages/desktop/test/prepare-wordcraft-assets.test.ts`：8 用例全过。
- `pnpm test:engineering packages/services/test/wordcraftEnv.test.ts`：5 用例全过
  （含「开发态已 staging 时应命中 bundled-tools」这条端到端候选链断言）。
- `tsc -p packages/services/tsconfig.json --noEmit`：0 error。
- `pnpm lint` 全仓：**45 error / 2597 warning 存在**，全部落在本次未触碰的文件
  （`ToolCallBlocks.tsx` 等），属基线问题，未掩饰。
- `pnpm typecheck` 全仓：默认 2 GB 堆会 OOM，加 `--max-old-space-size=8192` 可跑完，
  报 24 个错误，**全部在本次未改动的文件**，抽查确认是基线缺失导出
  （`QuickInputStatePayload`、`CredentialSafeStorageAdapter` 在源码中不存在，
  `MicrophoneAccessResetResult` 有定义但未从 index 导出，`resolveUniquePluginItemByName`
  已改名为 `…Listing…`）。本次改动不引入新错误。
- 新测试文件不在任何 tsconfig 的 `include` 内（`tsconfig.e2e.json` 只管 `test/e2e`），
  与 `prepare-native-search-tools.test.ts` 同待遇，由 vitest 执行。

## 10. 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 上游 alpha、命令语义漂移（两个月到 0.18.1） | 升级后行为变化 | 固定 0.18.1；`commands --json` 快照进仓库做契约测试；升级前跑 fixture |
| 复杂 Word 对象降级或损坏 | 用户文档失真 | 默认产出副本 + 备份；复杂对象先 `inspect` 比对；降级时明确告知 |
| Windows 安装包增量 ~95 MB | 体积上涨 | 只提 CLI（丢弃 140 MB GUI）；后续评估可选组件 |
| 与 LibreOffice 功能重叠 | 维护两套转换 | 严格场景用 WordCraft，普通场景保留 LO；不删除 LO（xlsx recalc/pptx 仍依赖） |
| 中文字体依赖 | 严格 PDF 缺字 | 已有 `OFL-noto-sans-cjk-sc` 等随包字体许可；必要时给 CLI 指定字体目录 |
| 技能内两套路径并存 | 维护成本 | 旧 unzip 路径降为回退，主路径唯一 |
| Windows 文件锁 | 目标被 Word 占用时保存失败 | 失败即报错并提示关闭占用程序，不自动重试 |

## 11. 未决

1. 严格 PDF 是否取代 LibreOffice 成为 docx 默认导出，还是只在交付场景启用。
2. 作者名格式：固定 `Reactor AI`，还是 `Reactor AI（<用户名>）`。
3. 是否把 `wordcraft-cli` 同时用于 `.odt`/`.rtf` 的读写（CLI 支持，但四件套面板不覆盖这两种格式，需先定路由）。
4. 是否在同一资产树下给 `spreadsheets`/`presentations` 预留引擎位（当前无候选，不做预留）。

**扩平台时怎么做**（本轮明确不做，记录方法）：先在目标平台解包、量 CLI 体积与 SHA-256、
跑一遍 §9.1 的闭环，再把 `PLATFORM_ASSETS` 加一行、`extraResources` 条件改成 `win32` 或
`darwin`/`linux` 三分支、并同步 `wordcraft-assets.json`。顺序不能反——先加配置后验证，
就是本轮否决的「半成品」。

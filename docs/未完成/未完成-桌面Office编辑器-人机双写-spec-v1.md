# 桌面 Office 编辑器与人机双写

> 状态：已取消（用户决策，2026-11-27 复核）。当前树无 GenOffice 子进程与 `DocumentEditService` 实现，仅保留 Office 预览（`previewPaneOfficeDocxContent.tsx`）；本 spec 不再推进。

## Feature Summary


| 字段    | 内容                                                                          |
| ----- | --------------------------------------------------------------------------- |
| 变更    | 桌面端对话旁打开本机 Office 文件，人直接编辑；AI 修改同一份文件，Word 改动记成修订，冲突由人选择                    |
| 用户入口  | 工作区文件树、对话文件卡片、文件链接、`@file` 提及                                               |
| 编辑器内核 | GenOffice（Apache-2.0；`ee/` 目录除外），桌面端以本地子进程运行，Main 用 `WebContentsView` 承载    |
| 状态所有者 | 文件内容版本、编辑租约、备份与冲突归 `DocumentEditService`；编辑器缓冲区归编辑器进程；对话归现有 session/runtime |
| 范围外   | Web/多用户服务端容器版、实时多人协同、移动端编辑、跨设备同步、Office 宏与复杂对象全保真                           |


关联决策：[ADR-0005 桌面 Office 编辑器内核与嵌入方式](../adr/0005-desktop-office-editor-embedding.md)。

---

## 背景与目标

KnowWork v0.1.2 验证了「人机双写」的体验：对话和文档并排，人直接改同一份，AI 也改这一份，Word 改动记成修订、冲突由人拍板。Reactor 是桌面优先产品，文件本来就在用户工作区，编辑器可以随安装包分发，不需要服务端每人一个容器。因此复刻体验，但不复刻它的 Web 容器架构。

目标：

- **G1 同一份文件**：人、AI、外部程序看到的是工作区里的同一个文件，不产生「报告（1）」「报告（2）」。
- **G2 AI 改动可审查**：Word 的 AI 改动是修订，署名「用户名（AI）」，可逐条接受/拒绝；Excel/PPT 可撤销。
- **G3 冲突不静默**：AI 改过、人也有未保存改动时，必须由人选择保留哪一份。
- **G4 离线可用**：编辑、保存、转换、AI 工具调用默认不依赖外网；只允许模型调用出网。
- **G5 可回退**：编辑器打不开、崩溃或格式不支持时，退回只读预览，不阻塞对话。

---

## 非目标

- 不做 Web/多用户服务端容器版（每人一个编辑器容器、独立端口、网关按人转发）。
- 不做实时多人协同编辑（CRDT/OT）；同一文件同一时间只允许一个编辑器租约。
- 不保证 Word 复杂对象（脚注、域、SmartArt、嵌入 OLE、宏）完全保真；不支持时降级并提示。
- 不做移动端编辑；手机远控仍只读预览。
- 不接管 GenOffice 内置 AI 面板；产品只保留 Reactor 对话一个 AI 入口。

---

## 核心决策

1. **编辑器内核复用 GenOffice，不自研。**
  - 上游 Apache-2.0，`ee/` 目录为企业许可，构建时排除。
  - 上游已具备：原生 `.docx`/`.xlsx`/`.pptx` 读写、字节保真保存、修订与 diff、`genoffice docs compare` 生成 redline、CLI、MCP stdio/HTTP 服务。
  - 上游没有 web/嵌入式运行模式，外部 MCP 命令默认也不记修订；复用 KnowWork 的 Apache-2.0 补丁（web 模式、嵌入式运行、MCP `track`/`author`、host-owned AI），rebase 到锁定版本。**补丁是嵌入体验的硬依赖，不是可选优化。**
  - GenOffice 与 Genspark 名称/Logo 是 Mainfunc, Inc. 商标；Apache-2.0 不授予商标权，分发必须换品牌并移除其名称/Logo。
2. **桌面嵌入用 Main 管理的** `WebContentsView`**，编辑器跑本地子进程。**
  - 编辑器进程绑定 `127.0.0.1` 随机端口，独立 session partition；不复用主 renderer 的 iframe。
  - 文档属于不受信任内容；编辑器 renderer 禁止 Node、禁止导航/弹窗，外链走受控回调。
  - 复用 browser-use 的 view 创建、bounds 同步、焦点与销毁模式。
3. **唯一写入者是** `DocumentEditService`**（Host Workbench Services）。**
  - 编辑器保存、AI 修改、另存为、外部改动检测都经它落盘。
  - 按 `workspaceIdentity + 工作区相对路径` 加编辑租约；租约内只有一个写入者。
  - 保存采用「临时文件 + 原子替换」；写前保留备份。
   - **方案A（已实现，2026-11 落地）**：物理字节既可由服务直接原子写（传 `bytes`），也可由服务指令编辑器把实时缓冲区写回其自身文件（MCP `open_documents save`），随后服务读回字节登记备份/版本/快照。后者的"物理写"由编辑器引擎执行，但**只有服务能触发**（`DocumentEditorPorts.flushBufferToDisk`），版本/备份/冲突仍由服务独占，满足"单一逻辑写入者"。为避免与编辑器打开的文件句柄抢写，服务在该路径下**不再 writeAtomic 覆盖**，只按写回后的字节重算版本并登记快照。
4. **AI 修改分两条路。**
  - 文档开着：经 GenOffice HTTP MCP 直改打开中的文档——`run_docx_tool`（docx-agent-tools；入参 `{ tool: <docx 工具名>, input, track: true, author }`，工具名走 spec「AI 工具」的 `docx_tracked_edit`）改写实时文档，Word 记修订；随后 `open_documents save` 把缓冲区写回其自身文件，由 `DocumentEditService` 读回字节登记备份/版本/快照（见核心决策 #3 方案A）。上游 MCP bridge 默认直接改文档、不生成修订，`track`/`author` 依赖 KnowWork 补丁 3。旧的 `create_session`/`read_document`/`replace_blocks`/`apply_ops`/`save_session` 是 GenOffice 会话工具面，本实现改走 `run_docx_tool` 直改打开文档 + `open_documents save` 落盘。
  - 文档没开：走 `genoffice docs read/apply/compare` 或我们的 OOXML 工具离线修改，生成修订后原子写回；下一轮对话与预览看到新版本。
5. **选区→对话用结构化位置。**
  - Word：块索引 + 稳定锚点/文本哈希；Excel：工作表名 + A1 区域；PPT：页索引 + 元素 ID。
  - 发送时带上文件 `@路径`、位置、选中原文；复用现有输入框/队列/草稿链路，不另造聊天。
6. **冲突显式交给用户。**
  - 发下一句前自动保存编辑器未保存改动。
  - 轮末检测「AI 改过 + 人有未保存」→ 提示「载入 AI 改过的版本 / 保留我的」。
  - 编辑器崩溃、关闭或空闲回收前先落备份；重开时提示恢复。

---

## 状态所有权与事件顺序


| 状态 / 事实            | 展示 owner     | 权威 owner              | 持久化             |
| ------------------ | ------------ | --------------------- | --------------- |
| 编辑器内文档缓冲区、未保存改动    | 编辑器 renderer | 编辑器子进程                | 进程内；关闭/崩溃前备份到本地 |
| 文件内容、版本号、内容哈希      | 对话文件卡片 / 文件树 | `DocumentEditService` | 工作区文件 + 本地版本快照  |
| 编辑租约、打开会话          | 侧边面板 tab     | `DocumentEditService` | 进程内 + 本地租约文件    |
| 冲突状态（AI 改过 / 人未保存） | 编辑器上方提示      | `DocumentEditService` | 进程内；事件驱动        |
| AI 修改操作与幂等键        | 工具卡片 / 运行详情  | `DocumentEditService` | 本地操作日志（可清理）     |
| 对话、轮次、消息           | 对话时间线        | 现有 session/runtime    | 现有存储            |
| 选区、编辑器 UI 状态       | 编辑器 renderer | 编辑器 renderer          | 不落业务库           |
| 侧边面板 tab、布局        | 现有 UI store  | 现有 UI store           | 现有持久化           |


事件顺序（打开 → 人改 → AI 改 → 保存）：

```text
用户打开文件
  → DocumentEditService.open()
  → 获取租约、记录基线版本/哈希、写备份
  → 启动/复用编辑器进程，把文件副本放入编辑器工作目录
  → 返回 editorUrl + sessionId + version
  → Main 创建/复用 WebContentsView，加载 editorUrl

人编辑
  → 编辑器缓冲区变脏
  → 定时自动保存 / 手动保存
  → DocumentEditService.save(sessionId, expectedVersion)
  → 版本冲突？→ 返回 conflict，不写盘
  → 无冲突 → 原子写盘、生成版本快照、通知文件树/对话卡片

AI 修改
  → 工具调用带 turnId + callId
  → 文档开着：DocumentEditService.applyAiEdit() 经编辑器 MCP 修改
  → 文档没开：离线 OOXML/GenOffice CLI 修改后原子写盘
  → 记录 author、位置、diff 摘要、版本号
  → 返回 changed / diff / version

轮末
  → DocumentEditService.changes(sessionId)
  → AI 改过且人未保存 → 冲突提示
  → 人选择：载入 AI 版本（discardEdits + reload）或保留我的
  → 人选择后清除冲突，回到可继续状态

关闭 / 崩溃 / 回收
  → 先落未保存备份
  → 释放租约
  → 重开时提示恢复备份
```

---

## 接口契约

### DocumentEditService

```ts
interface DocumentEditService {
  open(input: {
    workspaceIdentity: string;
    workspacePath: string;
    filePath: string; // 工作区相对路径，posix
  }): Promise<{ sessionId: string; leaseId: string; editorUrl: string; version: string }>;

  close(sessionId: string): Promise<void>;

  save(input: {
    sessionId: string;
    expectedVersion: string;
    bytes?: Uint8Array; // 不传时：先尝试编辑器导出缓冲区，失败再 flushBufferToDisk（MCP open_documents save 写回自身文件后读回）
  }): Promise<{ version: string; conflict?: 'external' | 'stale' }>;

  applyAiEdit(input: {
    sessionId: string;
    operations: DocumentOperation[];
    idempotencyKey: string; // turnId + callId
    author: string; // 展示名；Word 写成「名字（AI）」
  }): Promise<{ changed: boolean; diff: DocumentDiff; version: string }>;

  selection(sessionId: string): Promise<SelectionRef | null>;

  changes(sessionId: string): Promise<{ changed: boolean; unsaved: boolean; diskVersion: string }>;

  discardEdits(sessionId: string): Promise<void>;

  recover(sessionId: string): Promise<{ backupPath: string; savedAt: string } | null>;
}
```

约束：

- `filePath` 必须是工作区相对 posix 路径；拒绝绝对路径、`..`、符号链接逃逸、附件只读目录。
- `expectedVersion` 不匹配时返回 `conflict: 'stale'`，不写盘；磁盘哈希变了返回 `conflict: 'external'`。
- `applyAiEdit` 幂等：同 `idempotencyKey` + 同操作返回上次结果；同键不同操作拒绝。
- `applyAiEdit` 落盘（方案A）：改动先落到编辑器缓冲区并置未保存，随后 `flushBufferToDisk` 把缓冲区写回文件、服务读回字节登记备份/版本/快照并清未保存；落盘失败保留未保存状态、由轮末冲突处理，不丢缓冲区。
- 所有写盘原子：同目录临时文件 + `rename`；保留最近 N 个版本快照（N 可配置，默认 20）。
- 备份目录与版本快照不进入工作区可见文件树，放在应用数据目录。

### 编辑器 bridge 消息

```ts
type EditorMessage =
  | { type: 'editor:ready' }
  | { type: 'editor:saved'; version: string }
  | { type: 'editor:disconnected'; reason?: string }
  | {
      type: 'editor:selection';
      text: string;
      word?: { blockStart: number; blockEnd: number; anchor?: string };
      sheet?: { name: string; range: string };
      slide?: { index: number; elements: string[] };
    }
  | { type: 'editor:ai-busy'; ranges?: BusyRange[]; cells?: BusyCell; slide?: BusySlide }
  | { type: 'editor:agent-edited' };

type HostMessage =
  | { type: 'host:ai-busy'; ranges?: BusyRange[]; cells?: BusyCell; slide?: BusySlide }
  | { type: 'host:reload' }
  | { type: 'host:discard-edits' }
  | { type: 'host:save'; requestId: string };
```

约束：

- 只接受来自当前 `WebContentsView` 且 origin 匹配的消息；形状不符丢弃。
- 位置以稳定 ID/锚点优先，索引只作提示；索引失效时回退文本匹配。
- `editor:agent-edited` 在 AI 改动真正落进文档后发送；UI 收到后立即收掉「AI 正在改」标记。

### AI 工具

```ts
interface DocumentOperation {
  kind: 'replace' | 'insert' | 'delete' | 'format';
  target: SelectionRef;
  content?: string;
  format?: Record<string, unknown>;
  tracked?: boolean; // Word 默认 true
}
```

- `docx_tracked_edit`：按段落/选区插入、删除、替换；生成 `w:ins` / `w:del` / `w:delText`，作者 `displayName（AI）`，日期 ISO。实际经 GenOffice `run_docx_tool` 调用：`{ tool: "docx_tracked_edit", input: { kind, content?, blockStart, blockEnd, anchor?, sheet, range, slideIndex, elements, format? }, track: boolean, author, document }`。`track` 为布尔开关（补丁 3 即使 Track Changes 关闭也记修订），`author` 为署名，`document` 指定打开中的目标文件。改完由 `flushBufferToDisk`（MCP `open_documents save`）落盘并由服务登记版本。
- `xlsx_edit_range`：按工作表/区域读写、公式重算；一次 AI 批量算一步撤销。
- `pptx_edit_elements`：按页/元素改文本、位置、样式；一次批量算一步撤销。
- 工具输出统一带 `changed`、`diff`、`author`、`version`；供 UI 展示与审计。
- AI 文档写入属于现有工具权限体系：遵守当前 permission mode、审批与命令/路径限制；不新增绕过通道。

---

## 边界决策


| 边界           | 决策                                                                          | 原因                                               |
| ------------ | --------------------------------------------------------------------------- | ------------------------------------------------ |
| 编辑器内核        | GenOffice，构建排除 `ee/`，换品牌                                                    | Apache-2.0 可商用；上游已有原生格式、修订、CLI、MCP；`ee/` 与企业商标除外 |
| 编辑器 web 模式   | 复用 KnowWork web/embedded 补丁并 rebase；不自己改 shell                              | 上游没有 web/嵌入模式；补丁已在 KnowWork 验证可嵌入                |
| MCP 修订       | 调用带 `track: true` + `author`；依赖 KnowWork 补丁 3                               | 上游 MCP bridge 默认直接改文档，不生成修订                      |
| 嵌入方式         | Main 管理 `WebContentsView` + 本地子进程 + 独立 partition                            | 文档不可信，必须与主 renderer 隔离；复用已有 view 管理              |
| 文件写入         | 只有 `DocumentEditService` 写盘                                                 | 避免编辑器、AI、文件树多写入路径；租约/版本/冲突只有一个 owner             |
| AI 修改打开文档    | 走编辑器 HTTP MCP 会话工具                                                          | 改动实时可见，Word 修订由编辑器引擎生成                           |
| AI 修改未开文档    | 走 GenOffice CLI/OOXML 离线修改                                                  | 不要求编辑器常开；下一轮预览/对话看到新版本                           |
| Word 修订作者    | `displayName（AI）`；日期用当前时区 ISO                                               | 人和 AI 的改动可区分，可逐条接受/拒绝                            |
| Excel/PPT    | 不生成修订；一次 AI 批量一步撤销，保留 diff 日志                                               | 两类格式没有统一的修订模型；撤销 + 日志是可用折中                       |
| 冲突           | 只做打开、保存、轮末三个检查点；不自动合并                                                       | 实时协同成本高；显式选择更安全                                  |
| 只读预览         | 编辑器打不开、格式不支持、远程/移动端时回退只读预览                                                  | 保持现有能力，不阻塞对话                                     |
| 远程 workspace | 本期只支持本地 workspace；SSH/WSL/Docker/Web 回退只读预览                                 | 远程文件 IO 与子进程边界不同，另立项                             |
| 编辑器内置 AI     | 隐藏/禁用；所有 AI 走 Reactor 对话                                                    | 避免两个 AI 入口、两套上下文与权限                              |
| 包体积          | 按平台拆分；Phase 0 实测后决定随包还是可选组件下载                                               | 编辑器可能数百 MB，不能无脑塞进安装包                             |
| 品牌           | 分发内移除 GenOffice/Genspark 名称与 Logo；保留 Apache-2.0 LICENSE/NOTICE 与第三方 notices | 商标条款要求 forks 使用自己的品牌                             |


---

## Domain Scope


| Domain                      | 是否包含 | 说明                                |
| --------------------------- | ---- | --------------------------------- |
| Desktop main / host         | 是    | 编辑器子进程、`WebContentsView`、IPC、崩溃恢复 |
| UI shell / side pane / i18n | 是    | 编辑器 tab、并排布局、冲突提示、中英文文案           |
| File / workspace service    | 是    | 工作区相对路径、租约、版本、原子写、备份              |
| Permission / approval       | 是    | AI 文档写入遵守现有权限模式；人工编辑不额外审批         |
| Document toolchain          | 是    | GenOffice CLI/MCP、OOXML 工具、格式转换   |
| Packaging / third-party     | 是    | 按平台打包、许可证 notices、体积预算            |
| Session / realtime protocol | 部分   | 选区→对话复用现有输入链路；不新增会话实时状态           |
| Web / remote runtime        | 否    | 本期只读预览；服务端容器版另立项                  |
| Mobile                      | 否    | 手机远控保持只读                          |


---

## Candidate Combinations


| ID    | 文件 / 环境                | 操作           | 预期结果                             | 状态       |
| ----- | ---------------------- | ------------ | -------------------------------- | -------- |
| DE-01 | 本地 `.docx`             | 从文件树打开       | 编辑器 tab 打开；对话与编辑器并排；文件未被复制到工作区外  | accepted |
| DE-02 | 本地 `.xlsx` / `.pptx`   | 从文件树打开       | 对应编辑器打开；可切换 sheet / 页            | accepted |
| DE-03 | 已打开的 `.docx`           | 人编辑并保存       | 工作区文件更新；版本递增；对话文件卡片看到新版本         | accepted |
| DE-04 | 已打开的 `.docx`           | 选中一段 → AI 修改 | 选中内容、位置、`@文件`进入输入框；AI 改动实时出现在编辑器 | accepted |
| DE-05 | 已打开的 `.docx`           | AI 修改        | 改动是修订，作者「用户名（AI）」；可接受/拒绝         | accepted |
| DE-06 | 已打开的 `.xlsx` / `.pptx` | AI 修改        | 区域/元素正确修改；一次批量一步撤销               | accepted |
| DE-07 | 人有未保存改动 + AI 改了同一文件    | 轮末           | 提示「载入 AI 改过的版本 / 保留我的」；不静默覆盖     | accepted |
| DE-08 | 文件被外部程序修改              | 编辑器开着        | 提示重载/冲突；本地未保存不丢                  | accepted |
| DE-09 | 编辑器崩溃 / 被结束            | 重新打开         | 提示恢复备份；恢复后内容与崩溃前一致               | accepted |
| DE-10 | 文档未打开                  | AI 修改        | 离线 OOXML/CLI 修改；生成修订；预览可见        | accepted |
| DE-11 | 工作区外路径 / `..` / 符号链接逃逸 | 打开           | 拒绝，不读不写                          | accepted |
| DE-12 | 远程 workspace / 手机远控    | 打开 Office 文件 | 回退只读预览                           | accepted |
| DE-13 | 同一文件重复打开               | 再次打开         | 聚焦已有编辑器 tab，不创建第二个租约             | accepted |
| DE-14 | 多人同时打开同一文件（同机不同窗口）     | 打开           | 第二个打开者只读或提示已被占用；不产生双写            | accepted |
| DE-15 | 实时多人协同编辑               | —            | 不提供                              | pruned   |
| DE-16 | Web/服务端每人容器            | —            | 不提供                              | pruned   |
| DE-17 | 宏、OLE、SmartArt、域等复杂对象  | 打开/保存        | 不支持时降级并提示；不静默丢内容                 | accepted |


---

## Accepted Cases


| Case ID | Setup                        | Action      | Assertions                                   | Evidence | 自动化状态   |
| ------- | ---------------------------- | ----------- | -------------------------------------------- | -------- | ------- |
| DE-01   | 本地工作区含 `报告.docx`             | 文件树打开       | 编辑器 tab 出现；对话仍在左侧；路径严格相对化；无工作区外副本            | 待实现      | planned |
| DE-03   | 编辑器已打开 `报告.docx`             | 输入文字并保存     | 文件字节更新；版本号递增；文件树/对话卡片刷新；备份存在                 | 待实现      | planned |
| DE-04   | 编辑器已打开，选中一段                  | 点「AI 修改」并发送 | 输入框出现 `@报告.docx` + 位置 + 引用原文；发送后该段显示「AI 正在改」 | 待实现      | planned |
| DE-05   | AI 完成修改                      | 打开修订窗格      | 修订作者为「用户名（AI）」；接受/拒绝逐条生效；拒绝后原文恢复             | 待实现      | planned |
| DE-06   | 已打开 `.xlsx`                  | AI 改一片区域    | 单元格值与公式正确；一次批量一步撤销；diff 日志可查                 | 待实现      | planned |
| DE-07   | 人改未保存，AI 也改了                 | 轮末          | 出现冲突提示；选「保留我的」不丢本地；选「载入 AI 版本」重载后显示 AI 修订    | 待实现      | planned |
| DE-08   | 编辑器开着，外部程序改文件                | 等待/保存       | 提示外部改动；不静默覆盖；可选重载或另存                         | 待实现      | planned |
| DE-09   | 编辑器崩溃                        | 重开文件        | 恢复备份提示；恢复后内容一致；租约释放                          | 待实现      | planned |
| DE-10   | 文档未打开                        | AI 改文件      | 离线修改成功；Word 生成修订；预览/下一轮看到新版本                 | 待实现      | planned |
| DE-11   | 路径为 `../secret.docx` 或符号链接逃逸 | 打开          | 拒绝并提示；不读不写                                   | 待实现      | planned |
| DE-13   | 同一文件已打开                      | 从文件树再次打开    | 聚焦已有 tab；租约数仍为 1                             | 待实现      | planned |
| DE-14   | 同机第二个窗口打开同一文件                | 打开          | 第二个窗口只读或提示占用；不产生第二个写租约                       | 待实现      | planned |


---

## Implementation Contract

- 编辑器 renderer 必须运行在独立 `WebContentsView`/session partition：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`；禁止 `window.open`、导航到非编辑器 origin、下载与文件选择器。
- 文档内链先走白名单（`http:`/`https:`/校验过的 `#anchor`）；其余协议拒绝。外链走受控回调，不直接交给 `shell.openExternal`。
- Renderer 不得直接读写文件、不得引用 Node/LibreOffice/本地绝对路径；所有文件操作经 `DocumentEditService` 与 `IPlatformService`。
- `DocumentEditService` 是唯一写入者；编辑器保存、AI 修改、另存为、外部改动检测共用同一租约与版本校验。
- 所有写盘原子；写前备份；版本快照数量与保留期可配置；备份/快照目录不进入工作区文件树。
- 路径必须严格工作区相对化；拒绝绝对路径、`..`、符号链接逃逸、附件只读目录。
- AI 修改必须带 `turnId + callId` 幂等键；同键不同操作拒绝；重复调用返回上次结果。
- Word 修订使用 `w:ins`/`w:del`/`w:delText`，作者 `displayName（AI）`，日期 ISO；人工编辑作者为 `displayName`。
- Excel/PPT 不做修订；一次 AI 批量一步撤销，保留 diff 日志。
- 同一文件同一时间只有一个写租约；第二个打开者只读或提示占用。
- 编辑器内置 AI 入口隐藏/禁用；所有 AI 交互走 Reactor 对话，避免双 AI 上下文与双权限。
- 文件树、对话文件卡片、预览在保存后刷新；不要求用户手动重开。
- 编辑器崩溃/关闭/空闲回收前先落备份；恢复失败时保留备份并提示路径。
- UI 文案中英文；主题遵守 `DESIGN.md`；日志使用 `packages/ui/src/logger.ts` 或对应服务 logger，不使用 `console`。
- 分发物保留 Apache-2.0 LICENSE/NOTICE 与第三方 notices；移除 GenOffice/Genspark 名称与 Logo；排除 `ee/`。

---

## Verification

- Desktop E2E：`packages/desktop/test/e2e/ui-shell/panels/document-editor-open-save.test.ts`、`.../document-editor-dual-write.test.ts`；新交互先在 `manual-review/pending` 跑，人工评审后转正。
- 手动运行时：`pnpm dev:desktop:test` 走 DE-01/03/04/05/07/09/11。
- 打包：`pnpm bundle:desktop`；检查 `Resources/THIRD-PARTY-NOTICES.md`、LICENSE/NOTICE、安装包体积。
- 门禁：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`；涉及 React 组件/hooks 时复核 `react/exhaustive-deps` 与 `react/rules-of-hooks`。
- 安全：编辑器 renderer 的 Node/导航/弹窗/外链/文件选择器负向用例必须覆盖；文档内恶意链接不得进入主 renderer。
- 跨平台：Windows 先跑通，macOS 跟进，Linux 记录依赖（xvfb/字体）与已知限制。

---

## 分期


| 阶段  | 交付                                         | 退出门禁                       |
| --- | ------------------------------------------ | -------------------------- |
| P0  | 本 spec + ADR + GenOffice 构建/嵌入/修订/体积验证     | 许可证通过（已完成）；嵌入与修订 spike 通过  |
| P1  | `DocumentEditService` + 租约/版本/备份/冲突 + 模块注册 | 服务契约与 E2E 骨架通过             |
| P2  | 编辑器宿主 + 侧边面板 tab + 打开/保存/崩溃恢复              | DE-01/02/03/09/11/13/14 通过 |
| P3  | AI 编辑桥 + Word 修订 + Excel/PPT 工具 + 选区→对话    | DE-04/05/06/10 通过          |
| P4  | 双写冲突 + 轮末重载 + 自动保存 + 审计                    | DE-07/08 通过                |
| P5  | 打包、跨平台、E2E 转正、文档                           | 安装包与 notices 通过；正式 E2E 绿   |


---

## 风险与回退


| 风险                | 影响                        | 回退 / 缓解                                            |
| ----------------- | ------------------------- | -------------------------------------------------- |
| GenOffice 嵌入模式不可用 | 无法并排编辑                    | 复用 KnowWork 的 web/embedded 补丁（Apache-2.0）；或先独立窗口运行 |
| 包体积过大             | 安装包膨胀                     | 按平台拆分；可选组件下载；体积预算门禁                                |
| 修订保真度不足           | 复杂文档丢格式                   | 先支持正文/表格/批注；复杂对象降级并提示；保留原文件备份                      |
| 冲突语义复杂            | 用户数据丢失                    | 只做三个检查点；永不静默覆盖；写前备份                                |
| 跨平台差异             | Windows/macOS/Linux 行为不一致 | Windows 先交付；平台专属用例；Linux 记录依赖                      |
| 第三方升级             | 补丁漂移、回归                   | 锁定版本 + 补丁清单；升级独立验证；不自动跟随上游                         |
| 商标/许可             | 分发合规风险                    | 换品牌；排除 `ee/`；保留 LICENSE/NOTICE；法务复核                |


---

## 待决问题

1. 编辑器随包分发还是首次使用时下载？依赖 Phase 0 实测体积与目标客户离线要求。
2. 首批平台是否只做 Windows？建议 Windows 先行，macOS 紧随，Linux 按客户需求。
3. GenOffice 的 web/embedded 补丁集最小范围：只保留 web 模式 + host-owned AI，还是也保留 MCP 外部 Agent 补丁（上游已有 MCP 时可去掉）。
4. 版本快照保留策略与磁盘配额：默认 20 个/文件是否需要按文件大小动态调整。
5. 远程 workspace 的后续方案：SSH/WSL/Docker 下是否允许编辑器在远端运行，需另立 spec。

---

## Phase 0 结论（2026-11-21）

- GenOffice 上游许可证：**Apache-2.0**；`ee/` 目录为企业许可，构建排除。
- 商标：GenOffice/Genspark 名称与 Logo 为 Mainfunc, Inc. 商标；分发须换品牌。
- 上游能力：原生 `.docx`/`.xlsx`/`.pptx`、字节保真保存、修订/diff、`docs compare` redline、CLI、MCP stdio/HTTP（可见编辑器会话工具）。
- 上游缺口：没有 web/嵌入式运行模式；`apps/docs/src/renderer/mcp-bridge.ts` 调用 `executeTool` 时不传 `track`，外部 MCP 命令默认不生成修订。
- 补丁依赖：KnowWork 补丁 3 已提供 `track: true` / `author`（可在 Track Changes 关闭时强制记修订）；补丁 1/2/4 提供 web 模式、嵌入式运行、host-owned AI。补丁均为 Apache-2.0，需 rebase 到锁定版本。
- 本机环境：Node 24.14 可用；Rust 未安装。GenOffice 构建需要 Rust + 平台原生工具链，构建 spike 应在专用环境或 CI 执行。
- 首次 Docker 构建（KnowWork Dockerfile）失败：卡在 Docker Hub 拉取 `node:24.18.0-bookworm` 镜像层，exit code 1，未生成镜像；待镜像源/CI 重试。
- 结论：**许可证门禁通过；嵌入与修订 spike 的技术路径已明确，但尚未执行构建验证**。下一步验证补丁 rebase、WebContentsView 嵌入、包体积与复杂文档保真度。

---

## Phase 0 复测结论（2026-11-21 更新）

上文「Rust 未安装 / Docker 构建失败」已被实测取代，保留作为历史记录。

### 构建：Windows 原生路线已打通

- **不需要 MSVC / VS Build Tools**。llvm-mingw 便携版（152 MB，无需管理员权限）+ `RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-gnullvm` 即可编译两个 Rust sidecar。
- sidecar 只依赖 UCRT（`api-ms-win-crt-*`），无 `vcruntime140.dll`；`ucrtbase.dll` 是 Win10 系统自带。
- 打包必须在 `apps/shell` 目录执行 `electron-builder --win`；在仓库根执行会因根 `package.json` 无 `main` 而失败。
- 产物：`GenOffice Setup 0.13.0.exe`，161 MB，实测启动成功，sidecar 已打入包内且协议响应正常。

### web 模式：无需 KnowWork 补丁 1/2

**这是对上文「补丁是硬依赖」的重要修正。**

| 项 | 结论 |
| --- | --- |
| 正确基线 | `2a1735d`（PR #2283 头），**不是**上游 main |
| 上游 main | **没有** `apps/shell/src/web/` |
| 锁定 commit | **已有完整 web 模式**（13 个文件） |
| 启动方式 | `--web-server` 或 `GENOFFICE_WEB=1` |
| 默认端口 | 8931；MCP 默认 3093 |
| 鉴权 | 随机 token 强制启用，不可关闭 |
| 防护 | Origin 校验（防 DNS rebinding）+ token 校验 |

因此 Phase 0 的补丁需求缩小为：**仅补丁 3（MCP `track`/`author`）与补丁 4（host-owned AI）** 仍需评估；补丁 1/2（web 模式、嵌入式运行）已包含在 PR #2283 中。

### web 模式运行时验证（2026-11-21 实测通过）

在 `apps/shell` 下执行 `electron . --web-server`（或设 `GENOFFICE_WEB=1`），实测结果：

| 验证项 | 结果 |
| --- | --- |
| 服务启动 | ✅ 日志打印 `[web] GenOffice web UI: http://127.0.0.1:<port>/?token=…` |
| 无 token 访问 | ✅ `HTTP 401` |
| 带 token 首次访问 | ✅ `HTTP 302`，Set-Cookie `genoffice_web_token_<port>`（HttpOnly, SameSite=Strict） |
| 带 cookie 访问根路径 | ✅ `HTTP 200`，返回 launcher 页面 |
| 6 个编辑器挂载点 | ✅ `/docs` `/sheets` `/slides` `/pdf` `/markdown` `/html` 全部 `HTTP 200` |
| 编辑器 HTML 入口 | ✅ `<title>GenOffice Docs</title>`，注入 `/__web/client.js` 与 `/__web/preload-docs.js` |
| CSP 端口注入 | ✅ `connect-src 'self' ws://127.0.0.1:<实际端口>` 自动写入 |
| web preload 资源 | ✅ `client.js` 14,422 字节、`preload-docs.js` 65,079 字节，均 200 |

关键机制（来自 `apps/shell/src/web/static.ts`）：

- 打印的 `?token=` URL 只用于首次鉴权；校验通过后立即 302 到无 token 的干净路径，避免密钥进入历史与 Referer。
- token 经 Cookie 持久化，键名含端口（`genoffice_web_token_<port>`），避免同机多实例互相串用。
- 路由规则：`/<appName>` 挂载对应 renderer；`/__web/<name>.js` 提供 web preload 包。

**结论：web 模式在 Windows 上完全可用，WebContentsView 嵌入的技术前提已成立。**

### 补丁应用结果（2026-11-21 实测）

KnowWork 的 5 个补丁按顺序应用到 `2a1735d` 基线：

| 补丁 | 内容 | 应用结果 |
| --- | --- | --- |
| 0001 | web 模式与引擎修复 | ✅ 干净应用（30 个文件） |
| 0002 | 嵌入式运行（`--web-only`） | ✅ 依赖 0001，应用成功（累计 43） |
| 0003 | **MCP 让外部 Agent 编辑打开中的文档** | ✅ 依赖 0001/0002，应用成功（累计 75） |
| 0004 | 让嵌入页拥有 AI | 未应用（评估中） |
| 0005 | 转换修复 | 未应用 |

**关键发现：补丁有顺序依赖。** 单独 `git apply --check` 补丁 3 会报通过，但实际应用会失败——因为它引用了补丁 2 引入的 `../web/web-only` 和 `embedded-files`。必须 0001 → 0002 → 0003 顺序应用。

### 补丁 3 提供的修订能力（已核实源码）

```ts
// apps/docs/src/renderer/mcp-agent-commands.ts
track?: ExecuteToolArgs[3]
const track = access.track || forceTrack
  ? { author: named ?? access.track?.author ?? aiRevisionAuthor() }
  : undefined
```

- `track: true` **强制记修订**，即使文档的 Track Changes 开关是关的
- `author` 指定修订署名（Reactor 侧传「显示名（AI）」）
- 新增 MCP 工具：`list_docx_tools` / `run_docx_tool` / `list_xlsx_tools` / `run_xlsx_tool`
- 另含 `save_checkpoint` / `restore_checkpoint`（整文档回滚点）、`export_document`

### 补丁 3 运行时验证（2026-11-21 实测通过）

补丁 1/2/3 应用后 `npm run build:all` 通过（`REAL_EXIT=0`，0 error），web 与 MCP 服务均实测可用：

| 验证项 | 结果 |
| --- | --- |
| 完整构建 | ✅ 8 个包产物齐全，0 error |
| web 服务 | ✅ `/docs` 等挂载点 HTTP 200 |
| MCP 服务 | ✅ `127.0.0.1:<port>` LISTENING，协议握手返回 `serverInfo: GenOffice 0.13.0` |
| 工具总数 | ✅ 28 个 |
| **补丁 3 新增工具** | ✅ **7 个全部存在** |

补丁 3 新增的 7 个工具（实测 `tools/list` 返回）：

```
list_docx_tools    run_docx_tool      ← Word 原生工具
list_xlsx_tools    run_xlsx_tool      ← Excel 原生工具
save_checkpoint    restore_checkpoint ← 整文档回滚点
export_document                        ← 运行时转换
```

### 启动参数与设置（实测确认）

| 项 | 值 | 说明 |
| --- | --- | --- |
| web 模式 | `--web-server` 或 `GENOFFICE_WEB=1` | |
| 嵌入宿主 | `--web-only` 或 `GENOFFICE_WEB_ONLY=1` | **窗口不显示**，正是 Reactor 需要的 |
| web 端口 | `GENOFFICE_WEB_PORT` | |
| web token | `GENOFFICE_WEB_TOKEN` | 强制鉴权，不可关闭 |
| MCP 开关 | `userData/app-settings.json` 的 `mcpEnabled: true` | **默认关闭**，必须写设置 |
| MCP 端口 | 同文件的 `mcpPort` | 默认 3093 |
| 修订作者 | 同文件的 `authorName` | |
| 内置 AI 侧栏 | 同文件的 `aiPanelShowSidebar: false` | 关闭编辑器自带 AI |

**踩坑记录：开发模式下 userData 是 `GenOffice-Dev`，不是 `GenOffice`。** 写错目录会导致 MCP 不启动且无任何报错。

### Supervisor 实现与验证（2026-11-21 完成）

新增 `packages/services/src/document-editing/`：

| 文件 | 职责 |
| --- | --- |
| `editorSupervisor.ts` | 端口分配、spawn、健康检查、崩溃重启、整树停止、写编辑器设置 |
| `mcpClient.ts` | MCP over HTTP 客户端（initialize → initialized → tools/list/call） |
| `editorPorts.ts` | `DocumentEditorPorts` 实现，把 Supervisor 与 MCP 接到 DocumentEditService |

实测 13/13 通过：

```
PASS  ensure 返回端点
PASS  带 token 访问返回 302
PASS  无 token 访问被拒 401
PASS  /docs 可加载 200
PASS  设置写入 mcpEnabled / authorName / 关闭内置 AI
PASS  MCP 返回工具列表（28 个）
PASS  MCP 含 run_docx_tool / list_docx_tools / save_checkpoint
PASS  isRunning / stop 语义正确
```

#### 三个必须记住的坑

1. **开发模式 userData 走 `GENOFFICE_USER_DATA` 环境变量**。不传就落到 `%APPDATA%/GenOffice-Dev`，我们写的设置读不到，**MCP 静默不启动且无任何报错**。
2. **必须加 `--web-only`**，否则会弹出桌面窗口。
3. **打包版与开发模式启动方式不同**：打包版 `GenOffice.exe --web-server`；开发模式 `electron.exe <appPath> --web-server`。

#### 当前限制（未掩盖）

- `exportBuffer` / `selection` 依赖编辑器 control 通道，**尚未打通**，返回 null 并明确 warn，不假装成功。
- `applyOperations` 当前只接 Word（`run_docx_tool`）；Excel/PPT 的 `run_xlsx_tool` 参数形状不同，待接入。
- `reload` 由 Renderer 换 webview key 实现，Main 侧只记日志。

### webview 宿主实现（2026-11-21 完成）

| 模块 | 位置 | 层 | 内容 |
| --- | --- | --- | --- |
| `document-editor-main` | `packages/desktop/src/main/documentEditor/` | adapters | IPC 入口 + `will-attach-webview` 安全策略 |
| `document-editor-ui` | `packages/ui/src/document-editor/` | ui | `<webview>` 宿主组件 + 打开/关闭 hook |

安全策略实测 16/16 通过：

```
PASS  同 origin 放行 / 不同端口拒绝 / https 拒绝 / 外部域名拒绝
PASS  localhost 与 127.0.0.1 不等价 / about:blank 拒绝 / 非法 URL 拒绝
PASS  合法请求放行
PASS  关闭 nodeIntegration / 开启 sandbox / 开启 contextIsolation
PASS  禁止嵌套 webview / 清除 preload
PASS  非法 origin 被拒 / 分区不匹配被拒 / origin 未知时拒绝
```

关键设计（对齐 Reactor 既有 webview 模式）：

- **`<webview>` 而非 `WebContentsView`**：主窗口 `webviewTag: true`，browser-use 已在用；`WebContentsView` 需要 Main 自己管 bounds，Reactor 没有这套基础设施。
- **分区 `persist:document-editor-<appIdentity>`**：与内置浏览器、插件沙箱隔离；attach 时分区分流，互不干扰。
- **重载靠重挂**：Electron 的 `<webview src>` 只在首挂生效，用递增 `generation` 作 `key`。
- **fail closed**：origin 未知（编辑器未启动）时拒绝任何 attach。

### 装配完成（2026-11-21）

| 文件 | 职责 |
| --- | --- |
| `packages/services/src/document-editing/factory.ts` | `createDocumentEditingRuntime`：串起 storage + supervisor + editorPorts + service |
| `packages/desktop/src/host/documentEditorHostBridge.ts` | Host 侧桥接，把 Main 的 IPC 请求转给 `DocumentEditService` |

端到端实测 13/13 通过：

```
PASS  open 返回 sessionId / editorUrl / version
PASS  currentEditorOrigin 与 editorUrl 同源
PASS  编辑器根路径可达（HTTP 302，真实拉起进程）
PASS  changes 返回磁盘版本、初始无未保存改动
PASS  save 成功无冲突、磁盘内容真实更新
PASS  拒绝逃逸路径
PASS  close 后会话归零
PASS  dispose 后编辑器停止
```

实测证据：`open` 真实拉起 GenOffice（随机端口 56969），HTTP 302 响应，保存后磁盘字节真实变化。

### UI 接线（2026-11-21 完成）

| 文件 | 职责 |
| --- | --- |
| `packages/ui/src/document-editor/DocumentEditorPanel.tsx` | 面板单元：组合 hook 与 view，处理加载/失败/不支持三态 |
| `packages/desktop/src/renderer/src/document-editor/desktopDocumentEditorPlatform.ts` | 桌面端 `IPlatformService.documentEditor` 端口 |
| `packages/desktop/src/preload/index.ts` | 暴露 `documentEditorOpen` / `documentEditorClose` |
| `packages/desktop/src/renderer/src/desktopPlatform.ts` | 挂载 `documentEditor` 端口 |

会话管理语义实测 11/11 通过：

```
PASS  首次打开建立会话
PASS  换文档时先关旧会话
PASS  只保留一个活跃会话
PASS  close 释放会话 / 重复 close 不重复释放
PASS  卸载后到达的会话被释放（无租约泄漏）
PASS  无端口时降级为 unsupported
PASS  打开失败进入 failed 且不保留会话
```

React hooks 处理：**没有使用 `eslint-disable`**。把 `target` 对象拆成 `workspaceIdentity` / `workspacePath` / `filePath` 三个基本类型作为依赖，避免对象每次渲染换引用导致反复打开。

### webview 渲染验证（2026-11-21 实测通过）

用真实 Electron 44.7.0 跑最小宿主，`<webview>` 加载 GenOffice 并截图：

```
PASS  编辑器就绪 http://127.0.0.1:57658
PASS  webview attach 已放行并收紧: http://127.0.0.1:57658/?token=***
PASS  webview guest 已附着
PASS  宿主页面加载完成
PASS  webview dom-ready
PASS  截图已保存 editor.png (44341 bytes)
```

**截图内容确认**：GenOffice launcher 页面完整渲染，6 个编辑器入口（Docs / Sheets / Slides / PDF / Markdown / HTML）全部可见。

**结论：`<webview>` 承载 GenOffice 完全可行，核心假设成立。**

### 一个必须记录的自引入缺陷（已修复）

`document-editing` 依赖 `node:fs` / `node:path` / `node:child_process` 等 6 个 Node 内置模块。
我曾把它 `export * from "./document-editing/index.js"` 加到 `packages/services/src/index.ts`
（浏览器安全的入口），**这会让 renderer 依赖链加载 Node 模块并在求值阶段抛错，导致整个界面白屏**。

已改为只从 Node 入口 `packages/services/src/node.ts`（`@zcode/services/node`）导出，与 knowledge sidecar 同一规则。

### 一个必须记录的方向性纠错（已修复）

早期实现把「打开文档」设计成 `Renderer → Main IPC → Host`。核实代码后发现这与仓库架构不符：
Reactor 的 Renderer 通过 `connectViaMessagePort` **直连 Host 子进程服务**
（`packages/desktop/src/renderer/src/main.tsx:336`），`IFileService` / `IGitService` 全都如此。
Main 是独立进程，拿不到 Host 里的服务实例，`DocumentEditorHostBridge` 因此装配不起来。

已改为正确链路：

```
Renderer → useServices().documentEditingService → MessagePort → Host
Main 只保留：webview attach 时校验来源（origin 由 Host 经 parentPort 上报）
```

同时删除了 Main IPC handler、preload 暴露、`DocumentEditorOpen/Close` 频道与旧 bridge。

### 一个类型检查抓不到的运行时崩溃（已修复）

面板入口首次接线后，应用启动即报错并整块界面降级：

```
Cannot access 'handleOpenDocumentEditor' before initialization
```

根因：`handleOpenDocumentEditor` 定义在 `handleOpenCodeViewer` **之后**，但前者被后者在
依赖数组里引用。函数组件每次渲染都会求值 `useCallback(..., [handleOpenDocumentEditor])`，
此时该 const 仍处于暂时性死区（TDZ），于是抛 ReferenceError。

**为什么 `tsc` 没报**：这是运行期求值顺序问题，不是类型问题。TypeScript 只检查类型兼容，
不检查同一作用域内 const 的声明顺序。

**修复**：把 `handleOpenDocumentEditor` 的定义整体前移到 `handleOpenCodeViewer` 之前，
并在注释里写明这个顺序约束。

**复核方式**：扫描 `useAppPanels.ts` 全部 `const X = useCallback(` 定义，比对每个回调体内
引用的其它回调是否定义在其后。当前结果：无其它前向引用。

### 面板入口（已实现）

- 新增 `DocumentEditorSidePaneTab`（`type: "document-editor"`），按 `fileKey`（工作区身份 + 路径）复用 tab，
  同一文件不会多开编辑器，也就不会重复占用写租约。
- 入口路由：`handleOpenCodeViewer` 遇到 `.docx/.xlsx/.pptx` 且平台提供 `documentEditor` 端口时改开编辑器；
  否则回退既有 xlsx 插件查看器 / 只读预览。PDF 与 Markdown 不抢占。
- 渲染分支挂在 `AnimatedSidePanePanel`，平台不支持时 `onUnsupported` 关闭编辑器 tab 并回退只读预览。
- 工程测试：`packages/ui/test/documentEditorSidePaneTab.test.ts`（8 个用例，覆盖扩展名路由、fileKey 归一化、
  tab 复用、跨工作区不串用、激活语义）。

### 仍未验证

- **在 Reactor 应用里真实双击 docx 打开编辑器**：面板入口已接线，但尚未在运行中的应用里走完整用户路径。
- `run_docx_tool` 带 `track: true` 实际生成修订的效果。
- 修订保真度（表格/批注/脚注）。
- 打包：`web-preloads` 未打进 `resources`，`app-update.yml` 缺失，打包版启动失败。

### 已知的架构检查残留

`pnpm architecture:check --changed` 报 1 个违规：

```
unmanaged-new-file apps/zcode-cli/packages/bootstrap/src/app/engineering-runtime.ts
```

该文件不在 `origin/main` 中（`git cat-file -e` 确认），是工作区既有的未提交改动，与本任务无关。按规则只报告不触碰。

---

## P2 编辑器宿主设计（待实现）

### 进程模型

```text
Reactor Main
  └─ EditorProcessSupervisor（本模块新增，唯一 owner）
       ├─ 启动 GenOffice 子进程：--web-server --web-port <随机> --web-token <随机>
       ├─ 健康检查：轮询 GET /（带 token）直到 200
       ├─ 崩溃检测与重启（有上限，超限报错不静默）
       └─ 退出清理：Main 退出时终止子进程

Reactor Main
  └─ WebContentsView（每个文档一个）
       ├─ 独立 session partition：persist:document-editor-<appIdentity>
       ├─ 加载 http://127.0.0.1:<port>/?token=<token>
       ├─ webPreferences: nodeIntegration=false, contextIsolation=true, sandbox=true
       └─ 禁止 window.open、导航到非编辑器 origin、下载、文件选择器
```

### 端口选择

端口由 Main 分配（`listen(0)` 拿空闲端口后关闭），再传给子进程，避免固定端口冲突。token 由 Main 生成，不经命令行明文传递（改用环境变量）。

### DocumentEditorPorts 实现映射

| 端口方法 | 实现 |
| --- | --- |
| `ensureEditor` | Supervisor 确保进程存活，返回 `editorUrl` |
| `exportBuffer` | 经 MCP `save_session` 或编辑器 control socket 导出当前缓冲区 |
| `applyOperations` | 经 MCP `apply_ops`，带 `track: true` + `author` |
| `selection` | 经 control socket 查询选区 |
| `reload` | 向 view 发 `host:reload` |
| `dispose` | 关闭 view，释放 partition 资源 |

### 安全边界（沿用 pluginSandbox 契约）

- 文档内容不可信：编辑器 renderer 必须与主 renderer 隔离，不能放进主 renderer。
- 禁止 `window.open`、任意导航、下载、文件选择器；外链走受控回调，不直接 `shell.openExternal`。
- 每个 view 独立 partition；文档内脚本无法访问 Reactor 的 IPC。

### 未决

1. 编辑器进程是全局一个（多文档共享）还是每文档一个？**倾向全局一个**，按 sessionId 区分文档，节省内存。
2. 端口/token 如何传给子进程：环境变量优先（避免命令行可见）。
3. 崩溃恢复时，未保存缓冲区的备份从哪来（依赖 `DocumentEditService` 的备份）。

## 编辑器内 AI 修改入口改接 Reactor 对话（2026-11-21 决策并实现）

### 背景

GenOffice 的「对选中内容提出修改」气泡（`AiAskPopover`）提交后有两条路：`onSendNow`
（`setShowAi(true)` + `setAiPreset({autoRun:true})`，驱动它内置的 AI 面板）和
`onQueueAdd`（锚定编辑队列）。两条路都走 GenOffice 自己的 AI：需要 Genspark 登录，
改文档不经过 `DocumentEditService`，也用不上 Reactor 的 Agent、工具与权限。

Reactor 已有完整文档改写链路（`documents-plugin` 脚本 + MCP `run_docx_tool` 带
`track`/`author` 记修订）。因此气泡保留，只把「提交」的目标从内置 AI 改为 Reactor 对话。

### 决策

| 项 | 决定 |
| --- | --- |
| 气泡交互 | 保留「选中文字 → 浮出 AI 修改 → 输入要求」 |
| 提交目标 | Reactor 当前会话的对话输入框 |
| 发送时机 | **只注入草稿不自动发送**，由用户确认后回车 |
| 「加入队列」按钮 | **去掉**（Reactor 没有锚定编辑队列的执行者） |

### 链路

```
GenOffice webview 内气泡
  → preload 拦截提交（capture 阶段），阻止 GenOffice 自己的 onSendNow
  → ipcRenderer.sendToHost('document-editor-ai-edit', { instruction, selectedText })
  → Reactor renderer 的 <webview> 收到 ipc-message
  → 拼成引用块，requestComposerTextInsert(..., "append", sessionId)
  → 当前会话输入框出现「指令 + 选区原文」，用户回车发送
  → Agent 侧改文档走 MCP run_docx_tool（track/author 记修订）
```

### 为什么必须加 preload

GenOffice 已有的宿主桥 `apps/shell/src/web/shim/host-page.ts` 用
`window.parent.postMessage`，配合 `hostAiOrigin()` 要求 `window.parent !== window`
且 URL 带 `?host=` 参数。那是 KnowWork 的 iframe 嵌入模型。

Reactor 用 Electron `<webview>`：独立 webContents，`window.parent === window`，
`hostAiOrigin()` 返回 null，现有桥全部失效。webview 唯一的回传通道是
`ipcRenderer.sendToHost`，因此必须注入一个最小 preload。

安全边界不变：不调 `contextBridge`、不向页面暴露任何 API，只做单向上报；
`contextIsolation` / `sandbox` / `nodeIntegration=false` 全部保持。

### 选区的抓取时机

气泡打开后输入框获得焦点，ProseMirror 选区失活，`window.getSelection()` 指向
输入框内部。因此必须在**点浮标那一刻**（capture 阶段 `mousedown`）抓取选区文本；
抓不到时退回气泡摘要 `.ai-ask-pop-sub`（被截断到 60 字）。

### 已知限制

1. 注入的是纯文本引用块，不含结构化位置（ProseMirror 的 from/to）。Agent 需要靠
   原文匹配定位，模糊时需向用户确认。
2. 「加入队列」及已有队列项的编辑能力在 Reactor 侧不存在；气泡用 CSS 隐藏对应按钮，
   preload 再兜一层拦截。

&nbsp;
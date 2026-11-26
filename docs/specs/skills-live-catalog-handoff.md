# Skill 实时目录移植交接文档

- 交接日期：2026-11-25
- 仓库：`c:\Work\自建工作\Reactor-Work`
- 目标模块：`skill-live-catalog`（Skill 列表改为按实时目录只追加增量）
- 上游参考：commit `a4b4445141eb7d3b3e99eada9292775383bfc44e`
- 规格：[skills-live-catalog.md](./skills-live-catalog.md)

> 必读：上游该 commit **没有父提交**，无法 `git diff` 出本功能边界，且同一提交混入了大量无关改动（MCP 借端口、ToolSearch delivery、Finishing work 段落、工作流提示、Levenshtein 建议等）。**禁止整文件覆盖**，只按本文列出的点做三路合并。

---

## 1. 目标行为（验收口径）

1. 会话运行中新增/修改 Skill 文件后，下一次请求的 `skills_listing` 公告只追加变化项（按整行指纹去重）；删除不通知。
2. 冷恢复、rewind 不改写已持久化的列表公告，靠下一次增量补齐；升级前没有 `skillsListingDelta` 的旧记录按“未公告”处理，补一次全量。
3. `Skill` 工具读到的是同一份实时快照；未命中时先 `flush()` 全量重读再判定，仍找不到返回可预期失败（`Unknown skill`）。
4. 子代理只看到父会话目录过滤后的 skill；过滤后找不到与“不存在”同义。
5. 进程级共享 watch：同 key 配置路径共用一个句柄，最后一个会话释放时关闭 watcher。

---

## 2. 已完成并已提交

| 提交 | 内容 |
| --- | --- |
| `948ef93c` | Phase 1：`adapters/src/watch/*` 逐字移植；`adapters/src/plugins/live-inventory.ts` 按本地 API 适配；`chokidar@4.0.3`；watch 测试 17 项；spec |
| `41c7d664` | Phase 2：`adapters/src/skills/live/{catalog,contract,CONTRACT.md,contract.example.ts}`；contracts 增加 `SkillNotFoundError` 与 `SkillPort.currentCatalog?()`；`skills/index.ts` 导出扫描/读正文/匹配工具；`config-merger` 保留 `previousSkillOverrides`；skill-catalog 测试 14 通过 / 1 跳过 |

关键移植差异（已处理，不要改回上游写法）：

- `live-inventory.ts` 用本地 `readStandaloneAtomicFile`、`loadBundledOfficialPluginRoots`、`normalizeInstalledPluginsState`、`installedPluginPath`、`resolveAtomicReadPath`。
- 读项目配置后额外调用 `withoutProjectPluginDirs` 去掉 `plugins.dirs`（本地插件来源不同）。
- 插件名缓存 key 为 `${pluginId ?? ""}\0${resolvedRoot}`，插件改名必须跟随。
- `config-merger.ts` 必须保留 `previousSkillOverrides`，否则用户级与项目级 skill 开关互相覆盖。

---

## 3. 当前未提交的工作区（Phase 3 进行中）

### 3.1 新增

- `apps/zcode-cli/packages/core/src/skills/contract.ts`（`SkillsListingDelta`）
- `apps/zcode-cli/packages/core/src/skills/listing-metadata.ts`（`parseSkillsListingDelta` 严格校验）
- `apps/zcode-cli/packages/core/src/skills/listing.ts`（`collectSkillsListingAttachment`，只读内存无 IO）
- `apps/zcode-cli/packages/core/src/skills/module.ts`（id `skill-live-catalog`，requires `zcode-cli/shared/live-config-watch`）
- `apps/zcode-cli/packages/core/src/skills/{CONTRACT.md,contract.example.ts}`
- `apps/zcode-cli/packages/core/tests/skills-listing.test.ts`（此前 4/4 通过）

### 3.2 已修改

- `core/src/context/sections/skills.ts`：导出 `DEFAULT_SKILL_METADATA_BUDGET`、`buildSkillsContent`、`sortSkillsForListing`、`formatSkillLine`、`skillDisplayName`，保留 `buildSkillsSection`
- `core/src/agent/message-history.ts`：metadata 增加 `skillsListingDelta`；clone 先显式解构剔除再做校验，避免非法 delta 进入副本
- `core/src/runtime/methods/context.ts`：新增 `currentSkillCatalog(runtime)`；`getSkillCatalog` 优先 `skillPort.currentCatalog?.()`
- `core/src/runtime/methods/context-refresh.ts`：`collectSkillsListing` 改为增量；删除 `refreshRestoredAnnouncements` / `currentSkillsListing`；`appendRuntimeSkillsAnnouncement` 增加 `tools`
- `core/src/runtime/context-composition/preview.ts`、`methods/compact-active.ts`、`methods/turn-loop.ts`：传入 `tools`
- `core/src/runtime/methods/resume.ts`：删除 `refreshRestoredAnnouncements(this)` 调用及断掉的 import
- `core/src/runtime/methods/rewind-message.ts`：删除 import 与调用，只保留 `rebuildContextPrefix(this)`
- `architecture-policy.yaml`：`skill-live-catalog` roots 增加 `core/src/skills`，publicEntrypoints 增加 core 三个入口，layers 改 `{contract: contract.ts, app: .}`
- 删除 `apps/zcode-cli/packages/adapters/src/skills/live/module.ts`（module 由 core 声明；上游同样只在 core 有 `module.ts`）

### 3.3 临时文件

交接时已删除对照用的 `.tmp-upstream/`；需要时按第 8 节命令重新导出。

---

## 4. 剩余工作 Phase 3（core 接线，6 项）

> **2026-11-25 更新：Phase 3 已完成。** 4.1–4.5 全部按本文落地，`tsc --noEmit` 与
> `tests/skills-listing.test.ts` 通过。按新行为更新了三处过期断言：`context-builder.test.ts`
> 两处（builder 不再渲染列表）、`skill-tool.test.ts` 一处、`runtime-context-announcements.test.ts`
> 三处（恢复不再原位改写，改为追加增量）。下方原文保留作轨迹。

### 4.1 `core/src/context/builder.ts`

本地文件：`apps/zcode-cli/packages/core/src/context/builder.ts`
上游对照：`git show a4b444...:apps/zcode-cli/packages/core/src/context/builder.ts`

只做 5 处删除：

1. 删除 `import { buildSkillsSection } from "./sections/skills.js";`
2. 删除常量 `const SKILL_TOOL_NAME = "Skill";` 及其注释
3. 删除 `if (this.config.skills && this.skillToolAvailable()) { ... }` 整段（约 187-195 行），替换为上游注释：
   ```ts
   // 4. Skill 列表不在这里渲染：由 runtime 的 skills_listing 收集器按实时目录追加增量
   //（根目录 docs/skills-live-catalog.md）。这里曾按会话开始时的目录再渲染一份完整列表，
   // 改为增量后没有读取方，删除。
   ```
4. 删除私有方法 `skillToolAvailable()`
5. `buildMetaUserAttachments` 的 `sourceMap` 删除 `skills: "skills_listing"` 一行

保留 `this.config.skills`（session guidance 仍用它判断是否提示技能用法）。

**不要**移植该文件里上游同 commit 的 Finishing work / Memory notes / totalTokensReminder 改动。

### 4.2 `core/src/subagent/context-builder.ts`

本地文件：`apps/zcode-cli/packages/core/src/subagent/context-builder.ts`
（注意：上游路径是 `core/src/runtime/subagent/context-builder.ts`，本地在 `core/src/subagent/`）

- 删除 `import { buildSkillsSection } from "../context/sections/skills.js";`
- 删除 config 的 `skillMetadataBudget?: number;`
- 删除约 131-138 行 `const skillsSection = buildSkillsSection({...}); if (skillsSection) sections.push(skillsSection);`
- 删除约 171 行 `skillMetadataBudget: config.skillMetadataBudget,` 的透传
- 其余持久记忆、子代理契约逻辑保持不动

### 4.3 `core/src/agent/session-history-hydrator.ts`

在 `runtimeMessageMetadataFromPartMetadata`（约 780 行）增加：

```ts
if (source === "skills_listing") {
  // 通用分支只保留 source；冷恢复丢了指纹会把整份列表再发一次，所以单独解析增量。
  const delta = parseSkillsListingDelta(runtimeMessage.skillsListingDelta);
  return { source, ...(delta ? { skillsListingDelta: delta } : {}) };
}
```

并增加 `import { parseSkillsListingDelta } from "../skills/listing-metadata.js";`

**不要**移植该文件同 commit 的 `time` 字段、ToolSearch delivery、`is_error` 冷恢复等无关改动。

### 4.4 `core/src/tool/handlers/skill.ts`

本地文件：`apps/zcode-cli/packages/core/src/tool/handlers/skill.ts`

Phase 2 已让 `CatalogSkillPort.loadSkill` 在未命中时 `flush()` 后抛 `SkillNotFoundError`，因此 handler 必须捕获，不能把异常抛成系统故障。

最小改动（先与本地 `tool/types.ts` 的 `ToolHandlerFailure` 约定对齐）：

```ts
let loaded: SkillContent;
try {
  loaded = await skillPort.loadSkill({ ... }, { signal: context.abortSignal });
} catch (error) {
  if (!(error instanceof SkillNotFoundError)) throw error;
  return {
    result: false,
    errorCode: 2, // 本地已有同类错误码取值，按 types.ts 实际定义调整
    message: `Unknown skill: ${skill}`,
  };
}
```

- 上游同文件里的 `levenshteinDistance` 建议、`DYNAMIC_WORKFLOW_TOOLS_DEFERRED_*`、`validateSkillInput` 属于其他功能，**不要**一起移植。
- 若选择做“Did you mean”建议，需要新增 `core/src/tool/levenshtein.ts` 并调用 `skillPort.discoverSkills`；不做不影响本功能验收。
- 保留本地 `skillTrace` 内联写法或按需抽取，二者等价。

### 4.5 `core/src/runtime/methods/subagent.ts`

`FilteredSkillPort.resolveAllowedSkillRequestName` 未命中时当前抛 `ToolExecutionFailed("Skill is not allowed for subagent")`。
改为：

```ts
if (!resolvedName) throw new SkillNotFoundError(request.name);
```

并在 `@zcode/contracts` import 中加入 `SkillNotFoundError`。
理由：子代理看到的就是过滤后的目录，白名单之外与不存在是一回事，由 4.4 统一报 `Unknown skill`。
该文件其余 MCP 重构（`childMcpAccess.deps`、`resolveReferencedMcpServerNames` 等）与本功能无关，不要动。

### 4.6 验证 Phase 3

```powershell
# core 包类型检查
pnpm --dir apps/zcode-cli/packages/core exec tsc --noEmit

# core 相关测试（最少）
pnpm --dir apps/zcode-cli/packages/core exec vitest run tests/skills-listing.test.ts tests/context-builder.test.ts

# 若 context-builder.test.ts 仍断言 skills section 存在，按新行为更新测试
```

`compact-active.ts` 的 collectSkillsListing 三参调用已与上游一致，无需再改；只需编译验证。

Phase 3 提交建议：

```
feat(cli): Skill 实时目录 Phase 3（增量列表与 runtime 接线）
```

提交内容应包含第 3 节全部未提交文件 + 4.1~4.5 的改动，但**不包含** `.tmp-upstream/`。

---

## 5. 剩余工作 Phase 4（bootstrap 注入，3 项）

> **2026-11-25 更新：Phase 4 已完成。** 采用 5.1 的方案 B（`@zcode/adapters/skills/live`
> 子路径导出），并把 live 与 index 共用的读正文/扫描工具抽到 `adapters/src/skills/content.ts`，
> 由 `index.ts` 再导出，因此不再有 index → live → index 循环（`skill-catalog.test.ts` 等
> 39 项运行时测试通过）。`createAppSkillPort` 已建，registry 在协议入口创建、进程退出时关闭；
> 端口随会话 `close` 释放。宿主注入 `skillPort` 时不再另建目录源。下方原文保留作轨迹。
>
> 验证证据（2026-11-25 实际执行）：
> - `core` / `bootstrap` / `adapters` 三包 `tsc --noEmit` 均退出 0。
> - `adapters` 的 `skill-catalog` / `watched-source-directories` / `watched-source-failures` 共 31 通过 / 1 跳过。
> - `pnpm architecture:check --changed`：violations 0，new 0。
> - `pnpm lint`：0 error / 614 warning（与改动前一致）。
> - `core` 全量：39 文件 / 100 用例失败。用 `git stash` 隔离本次改动后重跑，同为 39 / 100，
>   即失败集合完全一致，本次无新增失败。失败集中在品牌文案（`cli-prefix.ts` 写死 `Reactor`，
>   测试期望 `ZCode`）、bash cwd 策略、PDF、memory 等既有问题。

### 5.1 先补 adapters 公开入口

- 本地 `apps/zcode-cli/packages/adapters/src/skills/index.ts` **没有**导出 catalog 相关函数。
- `adapters/package.json` 目前只有 `"./skills"` 子路径。
- 上游 `catalog.ts` 位于 `adapters/src/skills/catalog.ts`，本地在 `adapters/src/skills/live/catalog.ts`。

两种做法任选其一，推荐 A：

A. 在 `adapters/src/skills/index.ts` 追加：
```ts
export {
  createCatalogSkillPort,
  createSkillCatalogSource,
  createSkillCatalogSourceRegistry,
} from "./live/catalog.js";
export type {
  CatalogSkillPort,
  SkillCatalogSource,
  SkillCatalogSourceOptions,
  SkillCatalogSourceRegistry,
} from "./live/contract.js";
```
B. `package.json` 增加 `"./skills/live": { types: "./dist/skills/live/catalog.d.ts", import: "./dist/skills/live/catalog.js" }`。

注意：`live/catalog.ts` 当前从 `../index.js` 导入 `NodeSkillAdapter` 等，会形成 index → live → index 的循环。做 A 之前把 `NodeSkillAdapter` 的引用改为直接导入 `./index.js` 中实际不存在时所需的源文件（`./scan.js` / `./roots.js` / 本地读正文函数），或把 `live/catalog.ts` 需要的工具移到独立文件后双向引用。**循环导入是本阶段最大风险，tsc 通过不代表运行时通过，必须跑 skill-catalog 测试。**

### 5.2 新建 `bootstrap/src/app/dynamic-skill-catalog.ts`

上游源码 60 行，可直接 `git show` 取基线，但 imports 必须改用本地入口：

- `createCatalogSkillPort` / `createSkillCatalogSource` / `createSkillCatalogSourceRegistry` 从 5.1 的入口导入
- `resolvePath` / `ConfigResult` 从 `@zcode/adapters/config` 导入（本地已存在）
- `discoverWorkspaceHookConfigPathsAsync` 从 `@zcode/shared/workspace-hook-discovery` 导入，**先确认本地该包存在且签名一致**；不存在就改用本地项目配置路径发现函数（`resolveProjectConfigPath` 一类），不要新建上游模块
- `getPluginStorageRoot` 已存在于 `./paths.js`
- `DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS` / `OFFICIAL_VISUALIZE_PLUGIN_ID` 已存在于 `./official-plugin-definitions.js`，但本地是 vendored 版本，先核对这些常量名
- `collectDynamicWorkflowDisabledSkillPaths` 已存在于 `./dynamic-workflow-gate.js`
- `bundledSkillRoots` 由 `./bundled-skills.js` 的 `resolveBundledSkillRoots` 产出

`fixedDisabledPaths`、`excludedPluginIds`、`defaultEnabledPlugins` 三个语义必须保留（工作流关闭不提供内置 skill；非内联视图会话排除 visualize）。

### 5.3 `create-app.ts` 与 entrypoint 生命周期

本地与上游结构不同，**不要照抄上游行号**。当前本地 `create-app.ts` 使用：

```ts
skillPort: configResult.config.features.skill && configResult.config.skills.enabled
  ? (options.skillPort ?? createNodeSkillAdapter({ ... }))
  : undefined
```

需要改成：

1. 在解析出 `bundledSkillRoots`、`pluginOutcome`、`configResult` 之后，惰性启动 `createAppSkillPort(...)`，保存 Promise（上游 `skillCatalogPending` 模式），并挂 `.catch(() => undefined)` 防止未处理拒绝。
2. `skillPort` 取值改为 `options.skillPort ?? createCatalogSkillPort(await pending)`；会话关闭时调用 `port.close()` / 释放 view。
3. 进程级 registry 只建一份，放在 `zcode-protocol-entrypoint.ts`，进程退出时 `registry.close()`；`options.skillCatalogSourceRegistry` 允许测试注入。
4. 保留本地全部语义：
   - `configResult.config.skills.roots` → `additionalDirectories`（或 sourceOptions 对应字段）
   - `pluginOutcome.skillRoots` + `bundledSkillRoots` + `engineeringSkillRoots` → `bundledRoots` / `pluginRoots` 需要按新接口重新归类，**先读本地 `live/contract.ts` 的 `SkillCatalogSourceOptions` 字段**
   - `collectDisabledPaths(configResult.config.skillOverrides)` → `fixedDisabledPaths` 或等价字段
   - `dynamicWorkflowEnabled === false` 的禁用路径
   - `features.skill && skills.enabled` 开关
5. `types.ts` 增加可选 `skillCatalogSourceRegistry`；不做持久化，纯进程内。

验证：

```powershell
pnpm --dir apps/zcode-cli/packages/bootstrap exec tsc --noEmit
pnpm --dir apps/zcode-cli/packages/core exec tsc --noEmit
pnpm --dir apps/zcode-cli/packages/adapters exec vitest run tests/skill-catalog.test.ts tests/watched-source-directories.test.ts tests/watched-source-failures.test.ts
pnpm architecture:check --changed
```

Phase 4 提交建议：

```
feat(cli): Skill 实时目录 Phase 4（bootstrap 注入与会话生命周期）
```

---

## 6. 环境与已知坑

- Windows + PowerShell 5：不支持 `&&`、`||`、三元运算符；用 `;` 或 `if ($LASTEXITCODE -eq 0) { ... }`。
- 8GB 内存：全量 `pnpm typecheck`（尤其 UI）会 OOM。用包级 `tsc --noEmit`；UI 需要时 `NODE_OPTIONS=--max-old-space-size=4608`。
- `check-workspace-freshness.mjs` 需要联网 fetch，离线会失败，失败不阻塞本地开发。
- Git 会对 `apps/zcode-cli` 内文件提示 LF→CRLF，属正常；上游导出文件开头有 BOM，**不要**把 BOM 写回源码。
- adapters 全量测试有既存环境性失败（symlink、ENOTDIR、proxy env），与本次功能无关；只跑第 4.6/5.3 列出的子集。
- 根 `pnpm lint` 的 oxlint 忽略 `apps/zcode-cli`；adapters 需 `pnpm --dir apps/zcode-cli/packages/adapters lint`，存在既存 `src/fs/index.ts` max-lines 错误。
- 架构策略：managed 模块需 `module.ts`、`contract.ts`、`contract.example.ts`、`CONTRACT.md` 四件套；`module.ts` 的 `requires` 必须与 `architecture-policy.yaml` 完全一致。
- 旧会话没有 `skillsListingDelta` 时补一次全量是**预期行为**，不要“修复”成静默。
- 删除 skill 不发通知是预期；不要新增删除公告。

---

## 7. 文件清单

| 路径 | 状态 | 说明 |
| --- | --- | --- |
| `apps/zcode-cli/packages/adapters/src/watch/*` | 已提交 | 逐字移植 |
| `apps/zcode-cli/packages/adapters/src/plugins/live-inventory.ts` | 已提交 | 本地 API 适配 |
| `apps/zcode-cli/packages/adapters/src/skills/live/*` | 已提交 | catalog/port/registry/flush |
| `apps/zcode-cli/packages/core/src/skills/*` | 未提交 | 增量列表核心 |
| `apps/zcode-cli/packages/core/src/context/builder.ts` | 已改（未提交） | 4.1 |
| `apps/zcode-cli/packages/core/src/subagent/context-builder.ts` | 已改（未提交） | 4.2 |
| `apps/zcode-cli/packages/core/src/agent/session-history-hydrator.ts` | 已改（未提交） | 4.3 |
| `apps/zcode-cli/packages/core/src/tool/handlers/skill.ts` | 已改（未提交） | 4.4 |
| `apps/zcode-cli/packages/core/src/runtime/methods/subagent.ts` | 已改（未提交） | 4.5 |
| `apps/zcode-cli/packages/adapters/src/skills/content.ts` | 新增（未提交） | 共用读正文/扫描，断循环 |
| `apps/zcode-cli/packages/adapters/src/skills/index.ts` | 已改（未提交） | 公开入口（方案 B 子路径） |
| `apps/zcode-cli/packages/bootstrap/src/app/dynamic-skill-catalog.ts` | 已建（未提交） | 5.2 |
| `apps/zcode-cli/packages/bootstrap/src/app/create-app.ts` | 已改（未提交） | 5.3 |
| `apps/zcode-cli/packages/bootstrap/src/app/types.ts` | 已改（未提交） | 注入 `skillCatalogSourceRegistry` |
| `apps/zcode-cli/packages/bootstrap/src/zcode-protocol-entrypoint.ts` | 已改（未提交） | registry 生命周期 |
| `architecture-policy.yaml` | 未提交 | roots/入口/layers |
| `docs/specs/skills-live-catalog.md` | 已提交 | 规格 |

---

## 8. 快速恢复上下文

```powershell
cd c:\Work\自建工作\Reactor-Work
git status --short
git log --oneline -5

# 取任意上游文件
git show a4b4445141eb7d3b3e99eada9292775383bfc44e:apps/zcode-cli/packages/core/src/context/builder.ts

# 查本地是否还有已删函数引用
git grep -n "refreshRestoredAnnouncements" -- apps/zcode-cli/packages
git grep -n "buildSkillsSection" -- apps/zcode-cli/packages
git grep -n "skillsListingDelta" -- apps/zcode-cli/packages
```

完成后运行 `pnpm architecture:check --changed`，确认 `skill-live-catalog` 模块的 roots / publicEntrypoints / requires 与 `module.ts` 一致。

# 服务端驱动的草稿模型迁移

更新日期：2026-11-25

## 目标

运营在 `client/configs` 下发一条迁移规则。官方 Provider 下的新建草稿与新建默认值（Recent）
在下次打开时切到目标模型；规则带文案时，在模型按钮上弹一次气泡。每个草稿作用域各切一次；
每台设备每个规则版本只弹一次气泡。

## 规则

```jsonc
// /api/v1/client/configs → data.configs.draftModelMigration
{
  "revision": 3,
  "targetModelId": "model-b",
  "sourceModelIds": ["model-a"],
  "notice": { "zh-CN": "已为你切换到 model-b", "en-US": "Switched to model-b" },
}
```

| 字段             | 约束                 | 语义                                   |
| ---------------- | -------------------- | -------------------------------------- |
| `revision`       | 正整数               | 每次改规则必须递增；客户端只执行更大值 |
| `targetModelId`  | 非空字符串           | 按完整字符串精确匹配 Registry modelId  |
| `sourceModelIds` | 可选；非空字符串数组 | 只迁移这些模型；不配时迁移所有非目标   |
| `notice`         | 可选；语言 → 文案表  | 气泡文案的唯一来源；见“气泡文案”       |

- `revision`、`targetModelId`、`sourceModelIds` 任一非法时整条规则按 `null`，不影响其他公开字段。
- `notice` 逐条校验，非法条目只丢自己；整张表非法或没有合法条目时视为未配置，迁移照常。
- 删除规则只停止新的迁移，不回滚已迁移的选择；`revision` 变小不触发。
- 规则经 Host `ClientConfigService` 读取，刷新间隔沿用该服务的缓存策略。

### 运营约束

`client/configs` 不登录也能读，规则里的目标模型和文案一经下发即公开。规则与文案只能在目标模型
公开发布之后下发。客户端在目标模型不在可用列表时跳过，只为应对规则先于 Registry 生效的短暂窗口。

## 状态所有者

| 状态                            | 所有者                                                            |
| ------------------------------- | ----------------------------------------------------------------- |
| 公开配置快照（含迁移规则）      | Host `ClientConfigService`（`packages/services/src/client-config`） |
| 本次打开的来源与原选择          | `useDraftConfigControl` 的 `ComposerState.migration`              |
| 已判定 / 已提示（每设备）       | localStorage 标记（`draftModelMigration.ts`）                     |
| 草稿模型                        | `useDraftConfigControl`（`updateDraftConfig`，与菜单选模型同路径）|
| Recent 模型                     | `composerRecent.ts` 的 CAS 改写入口                               |
| 气泡待显示 / 已显示             | `useDraftConfigControl` 的 `migrationNotice`                      |

判定只读目标 Host 的 `ModelSelectionView`；标记不进 Session 或 Host 状态。

## 判定

```text
打开 Root 草稿（本次挂载 I，作用域 S，来源 src，初始选择 base）
  ├─ 读取一次 clientConfigService.getSnapshot()        失败 → 规则未知
  └─ 等待 ModelSelectionView ready（已对应当前选择）
        ▼ 两者都就绪后判定一次（每次挂载最多一次）
  skip    规则未知或无规则 · 当前选择已不是 base · 有效选择为空
          · 有效 Provider 没有目标模型 · 草稿已交给首发      → 不写标记，下次打开再判定
  settle  标记[S][src] ≥ revision · 非官方 Provider · 已是目标模型
          · 配了 sourceModelIds 且当前模型不在其中           → 写标记，不切换
  migrate 草稿按菜单选模型同一路径改为新选择；src=recent 时 CAS 改写 Recent
          写标记[S][src]；规则带 notice 且气泡标记 < revision 时挂起气泡
```

- 判定只看 View 对当前选择解析出的 `effectiveSelection`；账号套餐按当前连接重映射。
  当前选择失效时不迁移，保持既有“留空等用户重选”行为。
- 官方 Provider：有效 Provider 的 `config.access.type === "zhipu-account"`，或 `templateId`
  属于 `OFFICIAL_PROVIDER_TEMPLATE_IDS`（`zai-api`、`zai-standard-api`、`bigmodel-api`、
  `bigmodel-standard-api`）。
- 新选择：`{ 原 providerId, targetModelId, 档位 }`。目标模型支持原档位则保留，否则与菜单
  主动选模型相同取 `completeNewModelSelection` 的档位。
- 目标模型不在有效 Provider 的可用列表时不写标记，之后列表中出现时下次打开迁移。

## 作用域与来源

草稿作用域 `S = [clientNamespace, hostId, projectId]`（`composerScopeKey`）。只有 Root 新建草稿
参与；已有会话的后续草稿、编辑态、分享导入和模板等显式交接不参与。

| 来源        | 条件                         | 迁移时改写             |
| ----------- | ---------------------------- | ---------------------- |
| `rootDraft` | 打开时恢复了有文字的新建草稿 | 文字草稿的模型         |
| `recent`    | 无文字草稿，模型由 Recent 初始化 | 草稿模型 + Recent 模型 |
| 无          | Host 推荐值、导航交接等      | 不迁移                 |

## 存储（客户端 localStorage，每台设备一份）

| Key                                                 | 值                              | 写入时机       |
| --------------------------------------------------- | ------------------------------- | -------------- |
| `zcode-draft-model-migration:v1:<composerScopeKey>` | `{ rootDraft?: n, recent?: n }` | settle/migrate |
| `zcode-draft-model-migration-notice:v1`             | `{ revision: n }`               | 气泡真正显示时 |
| `zcode-composer-recent:v2:<composerScopeKey>`       | 仅替换 `modelSelection`         | migrate 且 src=recent |

- 标记按来源分开，文字草稿迁移不会让 Recent 漏迁；标记只前进不后退。
- Recent 改写是“Recent 只在接纳时写入”的唯一例外：只有存储值仍等于判定时的 base 才写，
  保留 `mode`、`order`、`modeOrder`；迟到的发送回执按原 order 规则覆盖，真实发送优先。

## 气泡

- 复用 `ModelConfigSelect` 的引导气泡（`guide` 属性），内容为服务端文案和关闭按钮。
- 显示条件：草稿未首发、模型按钮处于普通状态、菜单未打开、当前不是设置页、本设备语言能取到
  文案。条件不满足时待显示状态按草稿作用域保留，不写气泡标记。
- 显示过的气泡在离开该草稿（首发进入会话、切到其他作用域）后结束，再回来不再弹出；
  同一作用域重开和去设置页再回来都不算离开，未关闭时继续显示。
- 关闭：点关闭按钮、打开模型菜单、在气泡和按钮之外按下指针。
- 布局：气泡在按钮上方，优先右边缘与模型按钮右边缘对齐（向输入区内侧展开）；按钮左侧放不下
  时由碰撞处理向右平移。气泡与视口保持 8px 间距，宽度不超过 `min(28rem, 可用宽度)`，
  不越过输入框左右边缘；长文案自动换行，关闭按钮停在第一行右侧。

### 气泡文案

```mermaid
flowchart LR
  N["notice 表<br/>迁移时随气泡固定"] --> V{"逐条校验"}
  V -->|非法| X["丢弃该条"]
  V -->|合法| L{"按本设备语言取"}
  L -->|1. 精确语言 zh-CN| B["显示气泡"]
  L -->|2. 同语种 zh / zh-*| B
  L -->|3. 英文 en-US / en / en-*| B
  L -->|都没有| H["不显示气泡，不写气泡标记<br/>迁移与迁移标记照常"]
```

- 语言键大小写不敏感；同一级多条命中时先取与语种完全相同的键（如 `zh`），否则按服务端下发
  顺序取第一条。
- 文案去首尾空白后非空，最多 256 个 Unicode 码点，不得含换行符。纯文本原样显示。
- 文案随气泡在迁移时固定，之后的配置刷新不改变已挂起的气泡。

## 竞态与边界

| 场景                               | 结果                                                       |
| ---------------------------------- | ---------------------------------------------------------- |
| 判定前用户手动改了模型             | 当前选择不是 base，skip                                    |
| 判定前用户已输入文字               | 照常迁移；正文不变                                         |
| 判定前已开始首发（发送中或已接纳） | claim 清除来源，本次打开不再判定、不写标记、不弹气泡       |
| 预热 session 仍用旧模型            | 与菜单选模型相同；模型随 sendText 原子提交，不另发 CAS     |
| 规则读取慢或失败                   | 本次打开按规则未知处理，skip                               |
| 桌面 continuous / 手机 replayable  | 不改变投递与恢复边界；手机读取经 attachment 放行的配置     |

## 实现入口

- 规则与文案解析：`packages/shared/src/clientConfig.ts`；官方模板：
  `packages/shared/src/model-provider-types.ts`
- 判定、标记与文案语言选择：`packages/ui/src/v4/composer/draftModelMigration.ts`
- 接线：`packages/ui/src/v4/composer/useDraftConfigControl.ts`、`newTaskDraft.ts`、
  `packages/ui/src/lib/composerRecent.ts`
- 气泡：`packages/ui/src/ModelConfigSelect.tsx`、`ControlHintTooltip.tsx`、
  `v4/composer/V4ComposerToolbar.tsx`、`v4/ConversationComposer.tsx`、`v4/SessionPane.tsx`

## 验收

| ID     | 前置 → 操作                                                                    | 断言                                                                                     |
| ------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| DMM-01 | 项目 Recent 为官方模板 Provider + 源模型，规则 r1（带 `zh-CN` 文案）→ 新建草稿 | 按钮为目标模型；气泡显示服务端文案原文；Recent 改写且 mode 不变；首发用目标模型          |
| DMM-02 | 接 01 → 其他项目 / 任务分区新建                                                | 都切换，不再弹气泡                                                                       |
| DMM-03 | 完全自定义 Provider，同名模型                                                  | 不切换，标记为 settle                                                                    |
| DMM-04 | 文字草稿使用源模型 → 打开                                                      | 模型切换，正文不变                                                                       |
| DMM-05 | 迁移后改回源模型并发送 → 再新建                                                | 保持源模型                                                                               |
| DMM-06 | 规则升为 r2（文案只有 `zh`）→ 新建                                              | 再次切换；中文界面按同语种显示 `zh` 文案                                                 |
| DMM-07 | 读取失败                                                                       | 本次打开不迁移，下次打开再判定                                                           |
| DMM-08 | 删除规则或 revision 变小                                                       | 不触发，已迁移不回滚                                                                     |
| DMM-09 | 账号套餐 + 连接重映射                                                          | 按有效 Provider 判定并迁移                                                               |
| DMM-10 | 手机远控新建草稿（较长中文文案）                                               | 手机作用域独立迁移，气泡弹一次；文案换行，气泡在输入框内且距屏幕边 ≥ 8px                 |
| DMM-11 | 规则挂起时重启，恢复文字草稿后立即发送，再放行规则                             | 首发与新会话保持源模型；不写标记；下次新建再迁移并弹气泡                                 |
| DMM-12 | 规则只有当前语言、同语种和英文都没有的文案（如只有 `ja-JP`）                   | 照常迁移并写迁移标记；不弹气泡，不写气泡标记                                             |
| DMM-13 | 中文界面；`zh-CN` 含换行、某语言超过 256 字符，`en-US` 为长英文                | 非法条目被丢弃，回退显示英文；长文案换行，气泡右边缘与按钮对齐、不超出输入框、距视口 ≥ 8px |

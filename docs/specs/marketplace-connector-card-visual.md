# 连接器卡片视觉升级（品牌图标 + 描述 + 详情弹层）

## 背景

`docs/specs/marketplace-connector-tab.md` 把连接器视图做成了只读能力清单，但卡片只有
纯文本堆叠：产品名、接口、函数数、技能包、可执行路径、一句 hint。信息密度高，但
**扫读成本高**——没有图标锚点、没有动作入口、路径这种实现细节和产品名同权重。

用户给出目标形态：品牌图标 + 产品名 + 一行描述 + 右侧动作按钮，点开有详情弹层，
顶部有搜索框。本文定义这次视觉与交互升级的边界。

## 目标

1. 每张卡片有**稳定可辨的图标锚点**，一眼能认出是什么软件。
2. 卡片主信息从「六个字段平铺」收敛为「图标 + 名称 + 一行描述 + 状态」。
3. 加**详情弹层**：完整信息（接口、函数数、技能包、安装路径、注意事项、示例用法）在弹层里。
4. 加**搜索框**：按产品名 / 接口 / 技能包过滤。
5. 顶部加**自定义连接器**入口，跳到设置页 MCP 分区。

## 不做什么

- **不加「安装」按钮**。本仓连接器是只读诊断，没有安装动作。目标图的「+」在本仓语义是
  **打开详情**，不是安装。
- **不加「连接」按钮**。连接由 Agent 运行时按需发起（`connect_engineering_software` 工具），
  UI 不抢这个所有权。详情弹层的主操作是「在对话里使用」——预填技能 mention 到新会话草稿，
  与专家/技能弹层的既有通道一致，**绝不自动发送**。
- 不改诊断探测逻辑、状态机、`EngineeringCapability` 字段。
- 不改设置页 `EngineeringSection` 的语义（它继续用同一张卡片，但走 `compact` 变体）。

## 图标方案

### 已确认可用的 6 个（simple-icons，CC0 1.0 公共领域）

| 产品 | 图标 slug | 备注 |
| --- | --- | --- |
| AutoCAD | `autocad` | 直系品牌 |
| Rhino | `rhinoceros` | 直系品牌 |
| SketchUp | `sketchup` | 直系品牌 |
| Tekla Structures | `trimble` | 母公司 Trimble |
| STAAD.Pro | `bentley` | 母公司 Bentley |
| Abaqus | `dassaultsystemes` | 母公司 Dassault Systèmes（SIMULIA） |

许可：simple-icons 全部为 **CC0 1.0 Universal**（放弃著作权），可自由内置、商用、修改。
内联为 React 组件（不用 `<img>`）：simple-icons 的 path 无 fill，默认 `currentColor`，
内联才能按主题与品牌色控制。

### 用户提供的 2 个官方位图

| 产品 | server | 文件 | 尺寸 |
| --- | --- | --- | --- |
| BIMBase / PlantS | `bimbase` | `packages/ui/src/assets/engineering-icons/bimbase.png` | 256×256 |
| PKPM（建模内核） | `pkpmmcp` | `packages/ui/src/assets/engineering-icons/pkpm.png` | 64×64 |

来源：用户直接提供的官方应用图标（2026-11-27），授权由提供方负责。
位图自带完整配色，因此**铺满整块图标位**（`object-cover` + `rounded-xl` + 一圈 `ring-border`），
不像单色 path 那样只染 glyph、用中性面做底。

### 无图标的 3 个（回退首字母色块）

SAP2000、ETABS、MIDAS Civil/Gen NX 没有可用资产。
**不用厂商 favicon**：那是商标资产，打包进产品有授权风险，且 favicon 常是 16×16 位图，
放大后模糊。

回退方案：**产品名首字母/缩写 + 稳定语义色**（按 `server` 哈希取色，同一产品永远同色）。
视觉上与品牌图标同一尺寸与圆角，不显得是「缺图」。

### 为什么不用 SAP 的图标给 SAP2000

simple-icons 有 `sap`，但那是 **SAP SE**（企业 ERP 厂商），与 CSI 的 **SAP2000**
（结构分析软件）毫无关系。用错会误导用户，因此 SAP2000 走首字母回退。

## 卡片结构

```
┌─────────────────────────────────────────┐
│ [图标]  产品名                  [状态]  │  ← 状态：已安装(绿) / 未安装(灰)
│         接口：COM · 12 个函数           │  ← 一行元信息，超长省略
│         一句描述（hint）          [+]   │  ← 右侧动作：打开详情
└─────────────────────────────────────────┘
```

- 图标 40×40，圆角 `rounded-xl`，品牌色背景（8% 透明度）或首字母色块。
- 卡片整体是 `<button>`，点击打开详情；`+` 是视觉提示，不单独绑定事件（避免嵌套 button）。
- `compact` 变体（设置页用）：去掉 `+`，图标 32×32，元信息只留接口。

## 详情弹层

复用 `Dialog`（与 `ExpertDetailDialog` 同一套 primitive）。内容顺序：

1. 图标 + 产品名 + 安装状态
2. 一行描述（hint，无则用 note）
3. **在对话里使用**（主按钮）：预填技能 mention；未安装时禁用并说明「先安装该软件」
4. 元信息表：接口 / 可调用函数数 / 技能包 / 安装路径（可复制）
5. 注意事项（`note`，有则显示）
6. 「试试这样用」：hint 作为可点击的示例句，点击同样预填到新会话

**未安装时**：主按钮禁用，元信息只显示接口，安装路径显示「未检测到安装」，
不给假的安装引导（本仓不负责装软件）。

## 搜索

顶部输入框，按 `productName` / `bridge` / `skillDir` 做**大小写不敏感子串匹配**。
空查询显示全部。无匹配时显示「没有匹配的连接器」而不是「未检测到工程软件」——
两者语义不同：前者是过滤结果为空，后者是本机真没装。

## 自定义连接器入口

按钮跳设置页 MCP 分区。市场页当前没有设置跳转通道，需要由 Shell 注入
`onOpenMcpSettings`。**未注入时按钮不渲染**（Web / 手机远控没有设置页）。

## 状态所有者

| 项 | 所有者 | 说明 |
| --- | --- | --- |
| 能力数据 | `EngineeringCapability[]` | 唯一来源，不新建第二份 |
| 图标映射 | `connectorIcons.tsx` | 纯静态表：`server → 图标组件 \| undefined` |
| 搜索词 | `MarketPage` 局部 state | 不持久化、不进 store |
| 详情选中项 | `MarketPage` 局部 state | 与专家/技能弹层同构（存 server name） |

不新建 store，不缓存诊断结果到全局。

## 验收场景

1. 连接器视图每张卡片显示图标（位图 / 品牌 path / 首字母色块三选一）。
2. AutoCAD / Rhino / SketchUp / Tekla / STAAD.Pro / Abaqus 显示对应品牌 path。
3. BIMBase 与 PKPM 显示用户提供的官方位图（铺满图标位、圆角、一圈细边）。
4. SAP2000 / ETABS / MIDAS 显示首字母色块，且颜色稳定（刷新不变）。
4. 点卡片打开详情弹层，含接口、函数数、技能包、安装路径、注意事项。
5. 详情弹层「在对话里使用」预填技能 mention 到新会话，**不自动发送**。
6. 未安装软件的「在对话里使用」按钮禁用，并说明原因。
7. 搜索「com」只剩 COM 接口的卡片；搜索「Rhino」只剩 Rhino。
8. 搜索无匹配显示「没有匹配的连接器」，与「未检测到工程软件」区分。
9. 设置页「工程软件」的卡片仍是紧凑变体，无 `+`，语义不变。
10. 深浅两套主题下图标与首字母色块都清晰可辨。
11. `pnpm typecheck` / `pnpm lint` 通过；架构检查无新增违规。

## 相关文件

| 路径 | 作用 |
| --- | --- |
| `packages/ui/src/components/EngineeringCapabilityCard.tsx` | 卡片（新增 compact 变体 + 图标 + 详情入口） |
| `packages/ui/src/components/connectorIcons.tsx` | **新增**：位图 / 品牌 path / 首字母色块三级映射 |
| `packages/ui/src/assets/engineering-icons/` | **新增**：BIMBase、PKPM 官方位图（用户提供） |
| `packages/ui/src/marketplace/ConnectorDetailDialog.tsx` | **新增**：详情弹层 |
| `packages/ui/src/marketplace/MarketPage.tsx` | 搜索、详情选中项、自定义连接器入口 |
| `packages/shared/src/engineering.ts` | 加可选 `note` 字段（已存在于 registry，未投影） |
| `packages/services/src/engineering/mcp-link/capabilities.ts` | 投影 `note` |

## Bugfix 记录（2026-11-27）：已安装却显示「安装路径未检测到」

**现象**：AutoCAD 卡片显示「已安装」，详情弹层的「安装路径」却是「未检测到」。

**根因**（`capabilities.ts` 的 `capabilityOf`）：COM 系软件以 ProgID 注册为安装判据，
但那条分支**从不回填 `exePath`** —— 它只调 `isComProgIdRegistered`，然后直接返回。
于是「已安装」与「没有路径」同时成立，详情层如实渲染就成了自相矛盾的两句话。

**修复**（两层，缺一不可）：

1. **补数据**：ProgID 分支同时做两路 exe 定位，并行执行不额外增加等待：
   - `resolveComProgIdExe(progId)` — 读 `HKCR\<progId>\CLSID` → `CLSID\<clsid>\LocalServer32`，
     这是 COM 进程外服务器的**权威**路径（本机实测 AutoCAD 返回
     `C:\Program Files\Autodesk\AutoCAD 2021\acad.exe`）；
   - `resolveExecutable` — 环境变量 / 安装根 / 卸载表的通用回退。
   `installed` 仍只由 ProgID 决定，不用 exe 是否存在反推安装状态。
2. **补文案**：无路径时区分两种情形——未安装显示「未检测到」，已安装显示
   「已安装，未解析到可执行文件路径（由 COM 注册判定）」。
   仅补数据不够：InprocServer32 型 COM（如 WPS 的 Office 兼容层）本来就取不到 exe，
   这时仍要能如实说明「装了，但没有可展示的路径」。

**验收**：AutoCAD 详情弹层显示真实路径
`C:\Program Files\Autodesk\AutoCAD 2021\acad.exe`；InprocServer32 型软件显示
「已安装，未解析到可执行文件路径（由 COM 注册判定）」而不是「未检测到」。

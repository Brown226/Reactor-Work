# 市场页「连接器」视图

## 背景

市场页（`packages/ui/src/marketplace/MarketPage.tsx`）当前只有「专家 / 技能」两个视图。
工程软件能力（AutoCAD、SAP2000、ETABS、Rhino、Tekla、MIDAS、SketchUp、STAAD、Abaqus、
PKPM/BIMBase）已经存在于 `EngineeringCapability[]`，但只在设置页的
`EngineeringSection` 里出现，用户在市场页看不到本机能用哪些工程软件。

本次在市场页增加第三个视图「连接器」，把这份能力清单以卡片墙展示出来。

## 目标

用户打开市场页 →「连接器」，一眼看到本机装了哪些工程软件、走什么桥接方式、
可调用多少函数、对应哪个技能包、可以怎么开口。

## 范围

只做**只读展示**。本版不做：安装、配置、连接、启停、凭据填写。

## 数据源与所有权

| 项 | 所有者 | 说明 |
| --- | --- | --- |
| 能力数据 | `EngineeringCapability[]`（`packages/shared/src/engineering.ts`） | 唯一来源，不新建第二份 |
| 获取入口 | `IPlatformService.engineering?.diagnose`（`packages/shared/src/platform.ts`） | 桌面端 preload 注入 |
| 视图状态 | `MarketPage` 内 `view` state | 与现有 `expert` / `skill` 同级 |

不新建 store，不缓存诊断结果到全局，不复制 `EngineeringSection` 的探测逻辑。

## 视图与状态

`MarketView = "expert" | "skill" | "connector"`。

三个 tab 平级，同视觉语言（`role="tablist"` + `aria-selected` + 同一套 `cn(...)` 样式）。
`connector` 视图下不渲染分类 chips、搜索框、排序条、精选条——它们只属于专家/技能目录。

## 三档状态（必须区分）

| 状态 | 判据 | 展示 |
| --- | --- | --- |
| 仅桌面端可用 | `platform.engineering` 为 `undefined` | 说明文案，不渲染卡片 |
| 接口尚未接入 | 端口存在但 `diagnose` 缺失 | 说明文案，不渲染卡片 |
| 正常 | 有诊断报告 | 卡片墙；空数组时显示「未检测到工程软件」 |

未安装是**正常态**，用灰色，不用红色告警（沿用 `EngineeringSection` 的既定语义）。

## 验收场景

1. 市场页出现第三个 tab，`data-testid="marketplace-tab-connector"`，点击后 `view === "connector"`。
2. 切到 `connector` 后，专家/技能的分类 chips、搜索框、排序条、精选条全部不渲染。
3. `platform.engineering` 为 `undefined`（Web / 手机远控）时，显示「仅桌面端可用」，无卡片。
4. 诊断返回 11 个能力时，渲染 11 张卡片，每张含产品名、安装状态、桥接方式；
   有函数数、技能包、可执行路径时一并显示。
5. 未安装的卡片不出现红色告警样式。
6. `pnpm --dir packages/ui exec tsc --noEmit` 通过；`pnpm lint` 无新增 error。

## 组件复用

能力卡片从 `EngineeringSection` 内部函数抽成
`packages/ui/src/components/EngineeringCapabilityCard.tsx`，设置页与市场页共用同一实现。
抽取只搬移 JSX 与样式，不改任何展示语义；`EngineeringSection` 仅改 import 与删除本地副本。

## 不做

- 不改 `EngineeringSection` 的探测逻辑、状态机与文案。
- 不把 `EngineeringSection` 的「环境检查」明细搬进市场页，本版只展示能力卡片。
- 不给连接器页加搜索/筛选，等有明确需求再加。

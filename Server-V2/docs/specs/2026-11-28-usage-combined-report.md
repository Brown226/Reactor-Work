# Server-V2 组合用量报表

> 状态：已实现（2026-11-28）。范围：`reactor/platformops` 只读聚合与管理台
> `/admin/statistics/usage`。不新增事实表，不修改迁移 `000082`–`000085`。

## 1. 背景与目标

旧管理台的“用量与额度”页把部门、模型、用户、日期四种用量视图、日期范围、
搜索/筛选、额度阈值和 CSV 导出放在同一处。Server-V2 已有平台运营看板、模型/用户
明细、计费账户与额度、额度预警规则，但缺少可切换维度的组合报表。

本阶段新增一个只读报表，回答“谁/哪个分组/哪个模型/哪一天用了多少”：

1. `group_by=group|model|user|date` 四维切换；
2. 支持滚动 `24h|7d|30d` 与自定义日期范围；
3. 支持名称搜索、平台筛选、服务端分页；
4. 返回请求、Token、已结算积分、活跃用户、成功率、最近活动；
5. 管理台提供 `/admin/statistics/usage`，并链接既有额度预警和计费额度页面；
6. CSV 由当前页数据在前端导出，导出内容与页面当前筛选/页一致。

## 2. 数据源与唯一口径

只读事实来源：

| 数据 | 来源 | 口径 |
| --- | --- | --- |
| 请求数 | `model_calls` | `started_at >= from AND started_at < to` 的调用数 |
| Token | `model_calls` | `usage_known=true` 时 `input_tokens + output_tokens`；输入已包含缓存输入 |
| 成功率 | `model_calls` | `succeeded / (succeeded + failed + cancelled)`；`running` 不计入分母 |
| 已结算积分 | `billing_transactions` | `category='model' AND status='settled'` 的 `amount`；按 `COALESCE(completed_at, started_at)` 归窗 |
| 平台 | `sessions.client_type` | `desktop` / `web`；其余或空会话为 `untagged` |
| 用户 | `users` | 分组键为用户 UUID，名称为姓名，副标题为邮箱 |
| 模型 | `model_calls.model_id` | 名称优先取同窗口已结算模型交易的 `item_name`，否则显示模型 UUID |
| 分组 | `groups` + `group_users` | 见 §3 |

计费交易的时间窗使用与 `reactor-platformops` 既有平台费用一致的分区剪枝条件：
`started_at >= from - 7 days` 且完成时间落在窗口内。退款冲正没有独立业务交易，
因此本报表与既有平台运营“已结算积分”保持一致，不额外扣减退款。

不新增事实表，不把报表结果写回数据库，不修改 `model_calls` / `billing_transactions`
写入路径。

## 3. 多分组用户的主分组口径

Server-V2 的 `group_users` 是多对多关系，没有独立的“主部门”列。本报表选择
**单一主分组**，保证每个用户的事实只进入一个分组，因此分组行不会重复计算总量：

- 在用户的未删除、未移除成员关系中，按 `groups.created_at, groups.id` 选择第一个；
- 没有有效分组时归入根分组 UUID `00000000-0000-0000-0000-000000000000`，
  前端显示为“未分组”；
- 该规则与现有 `RootUserGroups` 的根分组直属判定一致，不引入新的归属状态。

注意：这是报表归属，不改变用户的真实多分组关系，也不代表计费账户继承的最优额度
分组。额度仍由既有 billing 账户/额度查询独立计算。

## 4. API 契约

路由：

```text
GET /api/admin/v1/metrics/usage
```

查询参数：

| 参数 | 规则 |
| --- | --- |
| `group_by` | `group`（默认）、`model`、`user`、`date` |
| `range` | `24h`、`7d`（默认）、`30d`；仅在未传 `from`/`to` 时生效 |
| `from` / `to` | 必须成对出现。支持 RFC3339，或 `YYYY-MM-DD` 日期 |
| `search` | 可选，最多 200 字符；匹配分组键、显示名称及用户邮箱 |
| `platform` | 空/`all`、`desktop`、`web`、`untagged` |
| `limit` | 默认 50，范围 1–500 |
| `offset` | 默认 0，≥0 |

自定义日期语义：

- `YYYY-MM-DD`：按 `REACTOR_METRICS_TZ` 解释；`from` 为该日 00:00，`to` 为结束日
  次日 00:00（即结束日整天包含在内）；
- RFC3339：`from` 含，`to` 不含；
- 自定义范围最长 366 天，且 `from < to`。

响应：

```json
{
  "generatedAt": "2026-11-28T12:00:00Z",
  "groupBy": "group",
  "range": "7d",
  "from": "2026-11-21T12:00:00Z",
  "to": "2026-11-28T12:00:00Z",
  "timeZone": "Asia/Shanghai",
  "total": 2,
  "limit": 20,
  "offset": 0,
  "items": [
    {
      "key": "uuid",
      "name": "研发部",
      "detail": null,
      "requests": 12,
      "tokens": 3456,
      "settledCredits": "1.250000",
      "activeUsers": 3,
      "successfulCalls": 10,
      "completedCalls": 11,
      "successRate": 0.9091,
      "lastActivityAt": "2026-11-28T11:30:00Z"
    }
  ]
}
```

- `groupBy=date` 的 `key`/`name` 为 `YYYY-MM-DD`，不按浏览器时区重新分桶；
- `groupBy=user` 的 `detail` 为邮箱；`groupBy=model` 的 `detail` 为模型 UUID；
- 空结果 `items=[]`、`total=0`；无活动时 `lastActivityAt=null`；
- 所有金额以 6 位小数字符串返回，避免 JavaScript 浮点漂移。

## 5. 阈值与额度复用

报表 API 不新建额度规则。管理台页面复用既有接口：

- 额度预警规则：`GET /api/admin/v1/quota-alert-rules`，显示已启用的 warn 阈值；
- 阻断/额度：链接到 `/admin/billing/settings` 与 `/admin/system/quota-alerts`；
- 阻断语义沿用 billing：余额不足时由计费交易拒绝，不另造报表级 block 规则。

## 6. 页面

`/admin/statistics/usage`，仅平台管理员可见与访问：

- 四个分组切换：分组、模型、用户、日期；
- `24h` / `7d` / `30d` 预设与自定义起止日期；
- 名称搜索、平台筛选、每页条数、服务端分页；
- 表格字段：分组、请求、Token、已结算积分、活跃用户、成功率、最近活动；
- CSV 导出当前页，文件名包含 groupBy 与导出时间；
- 空态、加载态、错误重试；
- 侧边栏“统计”组下入口，中英文 i18n。

## 7. 验收场景

1. 四种 `group_by` 均返回正确键、名称与聚合值；
2. 多分组用户只进入主分组；分组行请求/Token/积分相加等于总量，不重复；
3. 同一用户在多个模型/日期出现时，每行 activeUsers 独立去重；
4. `REACTOR_METRICS_TZ=Asia/Shanghai` 下 UTC 16:00 前后的调用落入不同本地日期；
5. 自定义日期按本地整日解释，结束日包含；
6. `platform=desktop|web|untagged` 过滤调用与积分；
7. 搜索、分页、offset 越界、空结果与非法参数；
8. Web typecheck、定向 ESLint；本页交互由浏览器验收补验。

## 8. 验证记录

2026-11-28 已执行：

- `go test ./reactor/platformops -count=1 -v`：通过（使用 `MONKEYAI_DATABASE_URL` 指向的
  本机 PostgreSQL，测试在独立 schema 内执行；所有测试 schema 在清理阶段删除）；
- `go vet ./reactor/platformops`：通过；
- `pnpm typecheck`：通过；
- `pnpm exec eslint src/pages/admin/usage-page.tsx src/lib/reactor-roles-ops-api.ts src/App.tsx src/lib/routes.ts src/components/app-sidebar.tsx src/i18n/locales/roles-ops-zh-CN.ts src/i18n/locales/roles-ops-en-US.ts`：通过；
- `pnpm exec prettier --check`（同一批文件）：通过；
- `pnpm build`：在 `tsc -b` 阶段被既有
  `src/pages/admin/experts-page.tsx:1033`、`:1128` 的 `string | null` 参数错误阻断，
  与本报表文件无关；未修改该页。

未执行浏览器验收：当前工作区无已启动的 V2 控制面，且 `pnpm build` 已被上述既有错误阻断。

## 9. 已知边界

- 分组归属按查询时的有效成员关系计算；用户调组后，历史调用会按新的主分组重新展示，
  不是写入时快照。需要历史快照时应另行设计，不能在本只读报表里伪造；
- 模型显示名优先取窗口内已结算交易的 `item_name`；没有模型交易时回退模型 UUID，
  不额外读取 `models` 目录表；
- 调用按 `model_calls.started_at` 归窗，已结算积分按交易完成时间归窗；跨窗口边界时两类
  指标可能分别落在相邻日期，这是计量事实时间不同，不做强行对齐；
- 搜索在聚合结果上执行，30 天全量分组仍受 20 秒请求超时保护；若数据规模继续增长，
  再评估投影或索引方案，而不是增加第二套事实表。

# Reactor 双平台运营看板（Server-V2）

## 1. 旧版事实

旧版 `server/packages/server/src/metrics/*` 与
`server/packages/admin/src/pages/PlatformOps.tsx` 提供：

- `/admin/metrics/platform/overview?range=24h|7d|30d`
- `/admin/metrics/platform/series?range=&metric=active|requests|tokens&interval=hour|day`
- `/admin/metrics/platform/heatmap?range=`
- `/admin/metrics/platform/presence?windowMinutes=15`
- `/admin/metrics/platform/sessions?range=&limit=&offset=&platform=&uid=`
- 平台维度固定为 `desktop` / `web` / `untagged`；
- 聚合时区默认 `Asia/Shanghai`，可用 `REACTOR_METRICS_TZ` 覆盖；
- 仅 `platform_admin` 可访问。

旧版平台归属依赖 `client_login`：用量按“窗口内该用户最近一次登录平台”近似。
Server-V2 没有 `client_login` / `usage_ledger`，但有更准确的会话级平台标记
`sessions.client_type`，因此本模块按每次调用所属会话归属平台。

## 2. 数据源与口径

| 指标 | 数据源 | 口径 |
| --- | --- | --- |
| 平台归属 | `model_calls.client_type` | 调用自带的来源（网关从 `X-MAI-Client-Type` 写入）→ desktop / web；`extension` / `mobile` / `runtime` / `unknown` → untagged；为空（历史数据）时回退到 `sessions.client_type` |
| 请求数 | `model_calls` | `started_at` 落在窗口内的调用数 |
| Token | `model_calls` | `usage_known = true` 时的 `input_tokens + output_tokens` |
| 成功率 | `model_calls` | `succeeded / (succeeded + failed + cancelled)`；`running` 不计入分母 |
| 费用 | `billing_transactions` | `category='model'` 且 `status='settled'` 的 `sum(amount)`；平台按同一交易的 `usage->>'client_type'` 归类，缺失时回退会话 |
| 活跃用户 | `sessions` + `model_calls` + `audits` | 每个用户按窗口内最后活动归属一个平台；Admin 审计活动归 web |
| 会话数 | `sessions` | 窗口内有开始、最近活动或模型调用的非删除会话 |
| 平均会话时长 | `sessions` | `last_active_at - started_at` 的均值（分钟） |
| 登录次数 | `browser_sessions` + `oauth_tokens` | web 浏览器会话创建数；desktop OAuth grant 数；mobile 归 untagged |
| 在线近似 | `endpoints.last_seen_at` + `sessions.last_live_report_at` + `browser_sessions` + `audits` | desktop 端点心跳或实时会话上报；web 最近登录或管理面审计活动 |
| 覆盖起点 | `sessions` / `model_calls` / `audits` | 三类事实最早时间 |
| 未打标占比 | `model_calls` | untagged 请求数 / 窗口内总请求数 |

不新增事实表。`000075` 只追加聚合查询所需索引；`000105` 给 `model_calls` 追加
`client_type` 列（写入路径由网关填充），不改动既有列。

## 3. 平台归属规则

```mermaid
flowchart LR
  H[X-MAI-Client-Type 请求头] -->|网关写入| MC[model_calls.client_type]
  MC -->|desktop| D[desktop]
  MC -->|web| W[web]
  MC -->|extension/mobile/runtime/unknown| U[untagged]
  MC -->|NULL 历史数据| S[sessions.client_type]
  S -->|desktop| D
  S -->|web| W
  S -->|其它或空| U
  BT[billing_transactions.usage.client_type] -->|desktop / web| D
  BT -->|缺失| S
```

同一用户在窗口内可能同时使用桌面端和 Web 端：

- 用量、费用、请求按每次调用自带来源归属，不把一个端的用量挪到另一端；
- 活跃用户按“最后活动平台”只归入一个桶，保证平台构成可相加；
- 旧版的“最近登录近似”不再用于用量归属，`approximation.usagePlatform` 现标注为
  `model-call-client-type`；历史数据（该列为空）仍回退 `session-client-type` 口径。

## 4. API

全部挂载在 `/api/admin/v1/metrics/platform`，由宿主 `RequireAdmin` 保护。

### 4.1 `GET /overview`

参数：

- `range`：`24h`（默认）、`7d`、`30d`；
- 不支持自定义时区参数，时区由 `REACTOR_METRICS_TZ` 决定并回显。

响应：

```json
{
  "generatedAt": "2026-11-28T10:00:00Z",
  "range": "7d",
  "from": "2026-11-21T10:00:00Z",
  "to": "2026-11-28T10:00:00Z",
  "timeZone": "Asia/Shanghai",
  "coverage": {"since": "2026-10-01T00:00:00Z", "untaggedRatio": 0.05},
  "approximation": {
    "active": true,
    "usagePlatform": "model-call-client-type",
    "presence": "recent-login-endpoint-or-live-session"
  },
  "desktop": {
    "activeUsers": 10,
    "logins": 12,
    "requests": 100,
    "tokens": 12345,
    "credits": "12.500000",
    "sessions": 8,
    "avgSessionMinutes": 32.4,
    "successfulCalls": 95,
    "completedCalls": 98,
    "successRate": 0.9694,
    "usageUnknownCalls": 0
  },
  "web": {},
  "untagged": {},
  "totals": {}
}
```

空库仍返回三个完整桶，数值为 0、`credits` 为 `"0.000000"`、
`coverage.since` 为 `null`，不返回 null 桶。

### 4.2 `GET /series`

参数：

- `range`：同上；
- `metric`：`active`（默认）、`requests`、`tokens`、`credits`（兼容别名 `cost`）；
- `interval`：`hour`、`day`（默认 `day`）。

响应按平台拆分：

```json
{
  "generatedAt": "...",
  "range": "7d",
  "from": "...",
  "to": "...",
  "metric": "requests",
  "interval": "day",
  "timeZone": "Asia/Shanghai",
  "coverage": {"since": "...", "untaggedRatio": 0.05},
  "desktop": [
    {"bucket": "2026-11-27T16:00:00Z", "label": "2026-11-28 00:00", "value": 12}
  ],
  "web": [],
  "untagged": []
}
```

- `bucket` 是本地日/小时起点对应的 UTC RFC3339 时刻；
- `label` 是 `REACTOR_METRICS_TZ` 下的可读时间；
- 没有数据的时段不补 0，前端按断点绘制；
- 空平台返回 `[]`。

### 4.3 `GET /heatmap`

参数：`range`。响应：

```json
{
  "generatedAt": "...",
  "range": "7d",
  "from": "...",
  "to": "...",
  "timeZone": "Asia/Shanghai",
  "coverage": {"since": "...", "untaggedRatio": 0.05},
  "desktop": [{"weekday": 0, "hour": 9, "value": 20}],
  "web": [],
  "untagged": []
}
```

`weekday` 固定周一=0 … 周日=6；`hour` 为 0–23。空数组不返回 null。

### 4.4 `GET /presence`

参数：`windowMinutes`，默认 15，范围 1–240。

```json
{
  "generatedAt": "...",
  "asOf": "...",
  "approx": true,
  "windowMinutes": 15,
  "desktop": 3,
  "web": 5,
  "basis": {
    "desktop": "endpoint-heartbeat-or-live-session",
    "web": "recent-login-or-admin-audit"
  }
}
```

`approx: true` 必须如实展示为“活跃（近似）”，不能写“在线连接”。

### 4.5 `GET /sessions`

参数：

- `range`：同上；
- `platform`：空 / `desktop` / `web` / `untagged`；
- `uid`：可选 UUID；
- `limit`：默认 50，1–500；
- `offset`：默认 0，≥0。

响应：

```json
{
  "generatedAt": "...",
  "range": "7d",
  "from": "...",
  "to": "...",
  "timeZone": "Asia/Shanghai",
  "coverage": {"since": "...", "untaggedRatio": 0.05},
  "total": 1,
  "limit": 50,
  "offset": 0,
  "items": [
    {
      "sessionId": "uuid",
      "uid": "uuid",
      "userName": "张三",
      "userEmail": "zhangsan@example.com",
      "deptPath": "总部 / 研发部",
      "platform": "desktop",
      "clientVersion": "1.2.3",
      "userAgent": null,
      "firstSeenAt": "2026-11-28T09:00:00Z",
      "lastSeenAt": "2026-11-28T09:30:00Z"
    }
  ]
}
```

Server-V2 的会话表不存 User-Agent，`userAgent` 固定为 `null`；不伪造。

### 4.6 `GET /models`

参数：`range`、`platform`、`limit`、`offset`。响应包含 `from` / `to` / `timeZone`。
按模型返回请求数、Token、费用、
成功率与最后调用时间。费用只聚合 `billing_transactions` 中已结算的模型交易。
`credit_ledger_entries` 的常规写入不落 `resource_id` / `session_id`，无法单独支撑
平台与模型维度，因此不作为费用归属来源。

### 4.7 `GET /users`

参数：`range`、`platform`、`q`（姓名/邮箱/ID 模糊搜索）、`limit`、`offset`。
响应包含 `from` / `to` / `timeZone`。
按用户返回请求数、Token、费用、会话数、成功率与最后活动时间。

## 5. 时区、边界与空数据

- 时区：`REACTOR_METRICS_TZ`，默认 `Asia/Shanghai`；服务启动后首次请求解析，
  非法值回退 `Asia/Shanghai` 并在响应中回显实际值。
- 窗口：`from` 含、`to` 不含；`to` 为服务端 `now()`。
- 日/小时桶：先按目标时区截断，再转回 UTC 时间点返回。
- 所有列表 `items`、平台趋势数组、热力图数组在空数据时必须是 `[]`，不能是 `null`。
- `coverage.since` 在完全没有事实数据时为 `null`。
- `untaggedRatio` 在窗口内没有请求时为 `0`。

## 6. 访问控制与越权边界

- 模块只实现 `RegisterAdmin`，不实现 `RegisterAgent` / shared reads；
- 宿主把 `RegisterAdmin` 路由挂在 `admin` 路由组，已有 `RequireAdmin`；
- Server-V2 当前是单租户 schema，没有 `tenant_id` 列，因此不存在按租户过滤的
  SQL 边界；访问边界是 `admin` 角色本身；
- 如果未来引入多租户，必须在所有聚合 SQL 的 CTE 入口统一追加租户条件，
  不能只在 handler 层过滤。

## 7. 集成点

`cmd/server/main.go` 的 control 角色 registrar 列表追加 `reactorplatformops.New()`。
模块实现 `extension.Module`：

- `Initialize`：只依赖 `extension.Services.Pool`；
- `RegisterAdmin`：注册 `/metrics/platform/*`；
- `RegisterAgent` / `RegisterPublic` / `RegisterAuth`：空；
- `Run` / `Close`：无后台任务。

## 8. 验收场景

1. 空库 overview 返回 desktop/web/untagged/totals 全零，`coverage.since=null`；
2. 一个 desktop 会话产生 2 次成功调用，desktop 桶请求=2、Token 正确、成功率=1；
3. 无 session 的 model_call 只进入 untagged，不并入 desktop/web；
4. 北京时间 00:00 前后的调用按 Asia/Shanghai 日桶分组；
5. series `hour` / `day` 与 heatmap weekday/hour 在边界数据上正确；
6. sessions 平台、uid、limit/offset 过滤正确，非法 uid 返回 400；
7. presence 非法 `windowMinutes` 返回 400，空库返回 0 和 `approx=true`；
8. models/users 分页与平台过滤不跨桶重复；
9. 非 admin 不经过本模块注册的 admin 路由（由宿主中间件保证）。

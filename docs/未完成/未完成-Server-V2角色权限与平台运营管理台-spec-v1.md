# Server-V2 角色权限与平台运营管理台 spec v1

> 状态：实施中（2026-11-28）
>
> 目标：把旧版管理台的「角色与权限」和「双平台运营」两页接到 Server-V2，
> 页面只消费 `/api/admin/v1` 的 Reactor 只读/权限策略接口，不复制身份事实。

## 1. 角色与权限

### 1.1 状态所有权

- `users.role` 与分组主管关系仍由 host 身份模块拥有。
- `role_permission_policy` / `role_permission_grant` 只保存固定角色到权限码的授权集合。
- 页面只编辑权限集合，不创建自定义角色，不修改用户角色。
- Agent 侧只读取 `/api/v1/me/permissions`，按有效角色投影权限。

### 1.2 页面

- 路由：`/admin/settings/roles`。
- 角色卡片：平台管理员、部门负责人、普通用户；显示数据范围、权限数、更新时间。
- 权限矩阵：按权限点分组展示三列勾选状态。
- 编辑：按角色勾选权限后整体提交；保留 `expectedRevision` 做并发冲突。
- 平台管理员必须保留 `admin:roles:read` 与 `admin:roles:update`，服务端拒绝锁死。
- 权限清单支持搜索；不展示未授权角色。

### 1.3 接口

- `GET /api/admin/v1/role-permissions`
- `PUT /api/admin/v1/role-permissions/{role}`，body `{permissions, expectedRevision?}`
- `GET /api/v1/me/permissions`

## 2. 双平台运营

### 2.1 事实边界

- 数据来自 `model_calls`、`sessions`、`browser_sessions`、`oauth_grants`、`billing_transactions`、`users`/`groups` 的只读聚合。
- 不新增运营事实表；不在页面端重新计算平台归属或金额。
- 历史数据没有平台标记时归入 `untagged`，页面明确提示不并入桌面/Web。
- 「活跃」是窗口内近似值，不等于实时在线；页面必须显示口径说明。

### 2.2 页面

- 路由：`/admin/statistics/platform`。
- 范围：24h / 7d / 30d。
- 顶部：桌面端、Web、未打标、总计的请求/Token/活跃/成功率和额度。
- 趋势：请求/Token/活跃 × 小时/天。
- 24×7 热度：桌面/Web 两张热力图。
- 明细：会话、模型、用户三个可筛选分页表。
- 空态明确区分「未到统计起点」与接口失败；404/未上线显示未上线，不伪造 0。

### 2.3 接口

- `GET /api/admin/v1/metrics/platform/{overview,series,heatmap,presence,sessions,models,users}`
- 公共参数：`range=24h|7d|30d`；趋势另有 `metric`、`interval`；明细有 `limit`、`offset`、`platform`、`uid`/`search`。

## 3. 验收

- admin 能读取并编辑三个固定角色的权限集合；并发旧 revision 返回 409；admin 锁死被拒绝。
- Agent 用真实 Bearer 调 `/api/v1/me/permissions`，普通用户只得到普通用户权限，分组主管得到部门负责人权限。
- 平台运营页在空库显示明确空态；有模型调用/会话时数值与 SQL 口径一致。
- 页面 typecheck、build、定向 lint 通过；后端 `go build ./...`、`go vet ./...`、相关测试通过。

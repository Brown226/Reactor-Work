# Reactor 角色与权限矩阵（Server-V2）

## 1. 旧版事实与可映射范围

旧版 `server/packages/server/src/identity/permissions.ts` 的结论是：

- 角色固定为 `platform_admin`、`dept_head`、`user` 三档，不开放自定义角色；
- 权限点从实际 Hono 路由表扫描，落 `permissions` 表；
- 角色到权限点的映射由代码固定，管理台 `Roles.tsx` 只做只读矩阵展示；
- 数据范围由角色决定：全公司 / 本部门及以下 / 本人。

Server-V2 现有身份事实是：

| 旧版 | Server-V2 事实 | 说明 |
| --- | --- | --- |
| `platform_admin` | `users.role = 'admin'` | 持久化角色，唯一平台管理员身份 |
| `dept_head` | `users.role = 'user'` + `group_users.is_supervisor = true` | 主管身份由分组模块动态投影，不写回 `users.role` |
| `user` | `users.role = 'user'` 且无有效主管分组 | 普通成员 |

因此本模块只补“角色 → 权限点”策略，不复制用户身份，不新增角色表，不写
`users.role`。有效角色仍由身份与分组模块决定。

## 2. 状态所有者

```mermaid
flowchart LR
  U[users.role] --> R[有效角色解析]
  G[group_users.is_supervisor] --> R
  R --> P[role_permission_policy]
  P --> GP[role_permission_grant]
  C[静态权限目录 catalog.go] --> P
  C --> E[Agent 有效权限响应]
  GP --> E
```

- `users.role`、`group_users.is_supervisor`：仍由 `internal/identity` / `internal/group`
  拥有，本模块只读。
- `role_permission_policy` / `role_permission_grant`：由 `reactor/rolepermissions`
  独占写入，迁移 `000074` 初始化默认值。
- 权限目录：代码常量，随模块版本发布；数据库只存角色授权集合，不存权限点定义。
- 不提供用户级、分组级权限覆盖，避免与 `users.role`、分组主管、资源授权三套边界交叉。

`resource_access_grants` 仍是资源模块独占的“某个模型/技能/规则/专家/连接器对谁可见、
是否可写”的事实，本模块不读不写。两者语义不同且需要同时满足：

- 角色权限点决定“这个角色能否执行某类管理动作”；
- `resource_access_grants` 与分组范围决定“这个用户能看到/操作哪些具体资源”；
- 任何一侧都不能替代另一侧，也不存在从角色权限直接推导资源授权的写入路径。

## 3. 角色解析规则

请求时按以下顺序解析，前一步命中即停止：

1. `users.role = 'admin'` → `admin`；
2. `users.role = 'user'` 且存在有效主管分组（`group_users.removed_at IS NULL`、
   `is_supervisor = true`、`groups.deleted_at IS NULL`）→ `group_admin`；
3. 其余 → `user`。

`group_admin` 只用于权限投影，不落库；撤销主管后下一次请求立即回到 `user`。

## 4. 权限标识

保留旧版权限码风格：`<路径段>:<动作>`，参数段归一为 `*`。与旧版重合的
`admin:users:*` 等权限码保持原值；V2 新增能力使用同一命名风格。每个权限点提供：

- `code`：稳定权限码；
- `legacyCode`：可精确对应的旧权限码（没有则为空）；
- `label` / `group` / `description`：管理台展示；
- `method` / `path`：V2 实际受保护接口的说明，不参与运行时路由匹配。

权限目录不自动扫描 V2 全量路由：`extension.Module` 只能看到自己注册阶段的路由，
且模块注册顺序由宿主决定。本模块采用显式目录 + 迁移默认值，避免“扫描时缺路由”
导致矩阵随启动顺序漂移。新增管理能力时同步更新目录和默认授权迁移。

## 5. 数据模型

```sql
role_permission_policy(
  role text primary key,          -- admin | group_admin | user
  revision bigint not null,
  updated_by_user_id uuid null,
  updated_at timestamptz not null
)

role_permission_grant(
  role text not null references role_permission_policy(role) on delete cascade,
  permission_code text not null,
  created_at timestamptz not null,
  primary key (role, permission_code)
)
```

不存角色显示名和数据范围：它们由代码固定，随版本演进，避免同一事实两处维护。

## 6. API

### 管理 API（挂在 `/api/admin/v1`，由宿主 `RequireAdmin` 保护）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/role-permissions` | 权限目录 + 三角色矩阵 |
| PUT | `/role-permissions/{role}` | 全量替换一个角色的权限集合 |

`GET` 响应：

```json
{
  "generatedAt": "2026-11-28T10:00:00Z",
  "catalogVersion": "2026-11-28.1",
  "permissions": [
    {
      "code": "admin:users:read",
      "legacyCode": "admin:users:read",
      "label": "查看成员",
      "group": "成员与组织",
      "description": "查看成员列表与资料",
      "method": "GET",
      "path": "/api/admin/v1/users"
    }
  ],
  "roles": [
    {
      "key": "admin",
      "legacyKey": "platform_admin",
      "label": "平台管理员",
      "scope": "all",
      "description": "全公司范围",
      "editable": true,
      "revision": 1,
      "updatedAt": "2026-11-28T10:00:00Z",
      "updatedBy": "uuid",
      "permissions": ["admin:users:read"]
    }
  ]
}
```

`PUT` 请求：

```json
{
  "permissions": ["admin:users:read", "admin:users:update"],
  "expectedRevision": 1
}
```

- `permissions` 必填，空数组表示清空；
- `expectedRevision` 可选；提供时与当前 revision 不一致返回 `409 revision_conflict`；
- 未知权限码返回 `400 invalid_permission_code`；
- 响应与 `GET` 相同，返回更新后的完整矩阵；
- `admin` 必须保留 `admin:roles:read` 与 `admin:roles:update`，否则返回
  `409 admin_role_lockout`，防止未来按权限表执法后失去恢复入口。

### Agent API（挂在 `/api/v1`，由宿主 `RequireAgent` 保护）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/me/permissions` | 当前用户有效角色与权限 |

响应：

```json
{
  "generatedAt": "2026-11-28T10:00:00Z",
  "catalogVersion": "2026-11-28.1",
  "user": {
    "id": "uuid",
    "role": "group_admin",
    "legacyRole": "dept_head",
    "scope": "groups",
    "roleSource": "group_supervisor",
    "supervisedGroupCount": 2
  },
  "permissions": ["admin:users:read", "agent:me:read"]
}
```

只返回当前登录用户；不接受 `uid` 参数，避免越权读取他人权限。

## 7. 集成点

`cmd/server/main.go` 的 control 角色 registrar 列表追加：

```go
reactorrolepermissions.New(),
reactorplatformops.New(),
```

模块自身实现 `extension.Module`：

- `RegisterAdmin`：`/role-permissions*`；
- `RegisterAgent`：`/me/permissions`；
- `Initialize`：只接收 `extension.Services.Pool`，无其他宿主依赖。

宿主现有的 `admin` 路由已挂 `RequireAdmin`，`agent` 路由已挂 `RequireAgent`；
本模块不重复实现登录、角色校验或用户身份写入。

## 8. 验收场景

1. 空授权更新后，`GET /role-permissions` 三角色均有 revision、权限数组非 null；
2. `group_admin` 更新后重启服务，授权仍为更新后的集合；
3. 两个并发更新携带同一 `expectedRevision`，只有一个成功，另一个 409；
4. 未知权限码、非法角色、非 JSON 请求返回 400；
5. `admin` 更新时移除角色管理权限返回 409，保留后成功；
6. 普通用户有效角色为 `user`，主管为 `group_admin`，管理员为 `admin`；
7. 撤销主管后同一用户下一次读取退化为 `user`；
8. 无身份上下文访问 Agent 接口返回 403；
9. 迁移 `up` 后默认矩阵与代码默认值一致，`down` 后两张表删除。

## 9. 非目标与风险

- 不替换现有 Admin/Agent 路由的 `users.role` 校验；本批只提供权限事实与读取接口。
  若要让权限表成为执法源，需要逐路由接入 `RequirePermission` 并先对齐数据范围语义。
- 权限目录是显式清单，新增 V2 管理能力时必须同步更新目录和默认授权迁移；
  迁移一致性测试会阻止目录与默认值漂移。
- 目录中的 `method` / `path` 是展示字段，不是运行时路由匹配依据；真正鉴权仍由
  Chi 路由和宿主中间件负责。

# Reactor 知识库协作工作流

## 背景

旧版服务端已经支持知识库广场、发布审核、加入申请与成员管理。Server-V2 的
`internal/kb` 只负责知识库事实、内容和授权判定，没有这些协作流程。本设计在
`backend/reactor/kbcollab` 中补齐流程，同时复用 Server-V2 已有的
`knowledge_bases`、`users`、`groups`、`resource_tags` 和
`resource_access_grants`。

## 状态所有权

| 事实 | 所有者 |
| --- | --- |
| 知识库名称、描述、所有者、启用状态 | `internal/kb` / `knowledge_bases` |
| 知识库内容、文档、检索 | `internal/kb` |
| 访问权限 | `resource_access_grants`（只通过 `resource.Grants` / `resource.SaveKbGrants` 读写） |
| 标签 | `resource_tags`（只通过 `resource.Tags` 读取） |
| 广场公开状态与审核状态 | `reactor_kb_publications` |
| 加入申请与审核结果 | `reactor_kb_join_applications` |

不存在第二套知识库成员表。成员列表由 `knowledge_bases.owner_user_id` 加
`resource_access_grants` 推导，成员增删和申请批准都复用 grants 服务。

## 数据模型

### `reactor_kb_publications`

| 列 | 含义 |
| --- | --- |
| `kb_id` | 主键，外键到 `knowledge_bases`，级联删除 |
| `is_public` | 当前是否在广场公开 |
| `review_status` | `none` / `pending` / `approved` / `rejected` |
| `pending_action` | 待审核动作：`publish` / `unpublish` / `NULL` |
| `submitted_at` | 本次待审核动作提交时间 |
| `reviewed_by_user_id` | 最近一次审核人 |
| `reviewed_at` | 最近一次审核时间 |
| `review_comment` | 审核意见 |
| `published_at` | 当前公开状态对应的发布时间；下架后置空 |

同一时刻最多只有一个待审核动作。`is_public` 与 `review_status` 分开保存：
审核下架期间知识库仍公开，只有审核通过后才变为私有。

### `reactor_kb_join_applications`

| 列 | 含义 |
| --- | --- |
| `id` | UUID 主键 |
| `kb_id` | 知识库 |
| `user_id` | 申请人 |
| `reason` | 申请说明，最多 300 个字符 |
| `status` | `pending` / `approved` / `rejected` |
| `reviewed_by_user_id` | 审核人 |
| `reviewed_at` | 审核时间 |
| `review_comment` | 审核意见 |
| `created_at` / `updated_at` | 申请与更新时间 |

部分唯一索引保证同一用户对同一知识库最多只有一个 `pending` 申请；被拒绝后
可以重新申请，历史申请保留。

## 状态机

```text
发布请求：
  private + none ──owner submit publish──▶ private + pending(publish)
  private + pending(publish) ──admin approve──▶ public + approved
  private + pending(publish) ──admin reject───▶ private + rejected

下架请求：
  public + none ──owner submit unpublish──▶ public + pending(unpublish)
  public + pending(unpublish) ──admin approve──▶ private + approved
  public + pending(unpublish) ──admin reject───▶ public + rejected

管理员直接发布/下架不进入 pending，直接写入 public/private 和 approved。
```

普通用户只有知识库 owner 才能提交发布/下架请求；平台管理员可以直接执行。
个人库的 owner 由 `ownership_type=user AND owner_user_id=当前用户` 判定，
系统库只有平台管理员可管理。

```text
加入申请：
  no access ──user apply──▶ pending
  pending ──owner/admin approve──▶ approved + read_only user grant
  pending ──owner/admin reject───▶ rejected（不创建 grant）
  approved + direct grant ──user leave──▶ no direct grant
```

owner 不能退出自己的知识库。删除成员、离开和申请批准都在同一事务内锁定
`knowledge_bases` 行后修改 grants，避免与 Server-V2 现有授权更新并发覆盖。

## 权限矩阵

| 操作 | 平台管理员 | 个人库 owner | 直接成员 | 其他登录用户 |
| --- | --- | --- | --- | --- |
| 广场列表 | 是 | 是 | 是 | 是 |
| 发布/下架请求 | 直接执行 | 提交审核 | 否 | 否 |
| 审核发布/下架 | 是 | 否 | 否 | 否 |
| 提交加入申请 | 是* | 否 | 否 | 已公开且无访问权限时是 |
| 查看自己的申请 | 是 | 是 | 是 | 是 |
| 查看某库收到的申请 | 是 | 是 | 否 | 否 |
| 审核加入申请 | 是 | 是 | 否 | 否 |
| 成员列表 | 是 | 是 | 有读权限时是 | 否 |
| 成员增删 | 是 | 是 | 否 | 否 |
| 离开知识库 | 否 | 否 | 是 | 否 |

\* 管理员具备管理能力，接口会返回已有权限，不进入申请流程。

## API

模块实现 `extension.Module`。下表路径相对于宿主挂载点：
用户接口挂 `/api/v1`，管理接口挂 `/api/admin/v1`。

### 用户侧

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/kb/square` | 已公开知识库广场，支持 `page`、`page_size`、`q` |
| GET | `/kb/datasets/{id}/publication` | 读取当前公开/审核状态 |
| POST | `/kb/datasets/{id}/publish` | 发布请求；管理员直接发布 |
| POST | `/kb/datasets/{id}/unpublish` | 下架请求；管理员直接下架 |
| POST | `/kb/datasets/{id}/apply` | 加入申请，body `{reason}` |
| GET | `/kb/applications` | 我的申请，支持 `status`、`kb_id` |
| GET | `/kb/applications/received` | owner 收到的申请，支持 `status`、`kb_id` |
| POST | `/kb/applications/{id}/approve` | owner/admin 批准，创建 read 授权 |
| POST | `/kb/applications/{id}/reject` | owner/admin 拒绝，body `{reason}` |
| POST | `/kb/datasets/{id}/leave` | 离开知识库，只移除直接 grant |
| GET | `/kb/datasets/{id}/members` | 成员列表，角色和来源来自 grants |
| POST | `/kb/datasets/{id}/members` | owner/admin 新增或调整直接成员 |
| DELETE | `/kb/datasets/{id}/members/{user_id}` | owner/admin 移除直接成员 |

### 管理侧

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/kb/square/reviews` | 待审核发布/下架列表 |
| POST | `/kb/square/review` | 审核发布/下架，body `{kb_id, approve, reason}` |
| GET | `/kb/datasets/{id}/publication` | 读取当前公开/审核状态 |
| POST | `/kb/datasets/{id}/publish` | 管理员直接发布 |
| POST | `/kb/datasets/{id}/unpublish` | 管理员直接下架 |
| GET | `/kb/applications` | 全部申请，支持 `status`、`kb_id`、`user_id` |
| POST | `/kb/applications/{id}/approve` | 批准申请 |
| POST | `/kb/applications/{id}/reject` | 拒绝申请 |
| GET | `/kb/datasets/{id}/members` | 成员列表 |
| POST | `/kb/datasets/{id}/members` | 新增/调整直接成员，body `{user_id, access_level}` |
| DELETE | `/kb/datasets/{id}/members/{user_id}` | 移除直接成员 |

兼容旧调用字段：请求中 `datasetId` 等价于 `kb_id`，`uid` 等价于
`user_id`，`role` 支持 `reader` / `writer`，响应同时提供 `user_id` 与
`uid`。

## 事件顺序与并发

```text
申请：
  HTTP → lock knowledge_bases → check public / existing access
       → INSERT pending application（partial unique）
       → commit

批准：
  HTTP → lock knowledge_bases → lock application FOR UPDATE
       → check manager + pending
       → UPDATE application approved
       → resource.Grants → resource.SaveKbGrants（read_only）
       → commit

离开/移除成员：
  HTTP → lock knowledge_bases → resource.Grants
       → resource.SaveKbGrants（删除直接 user grant）
       → commit
```

重复申请由部分唯一索引兜底；重复审批由知识库行锁加申请行锁兜底。批准、
拒绝和授权写入在同一事务内，不存在“申请已通过但权限未创建”的中间态。

## 验收场景

1. 同一用户重复申请返回冲突，数据库只有一个 pending。
2. 普通用户审核他人申请返回 403，申请和 grants 不变。
3. 批准后 Server-V2 的 `internal/kb` 读取路径可读到知识库；拒绝不创建权限。
4. 离开或移除成员后直接 grant 消失，`internal/kb` 读取路径返回 404。
5. 管理员申请列表可看到全部申请；owner 只看到自己库的申请；普通用户不能读取他人申请。
6. 两个管理员并发批准同一申请时只有一个成功，且只有一条直接授权。
7. owner 提交发布后广场不可见；管理员批准后可见；下架审核通过后不可见。

## 集成步骤

本任务不修改 `cmd/server/main.go`。正式接入时，由主代理在 control 角色的
Reactor 模块列表中加入：

```go
reactorkbcollab.New()
```

模块会按宿主现有规则自动挂载到 `/api/admin/v1` 和 `/api/v1`。迁移先执行
`000077`、`000078`，再启动新版本。


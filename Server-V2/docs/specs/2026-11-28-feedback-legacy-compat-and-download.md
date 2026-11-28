# 旧版反馈工单兼容与公开下载页

状态：已实现（2026-11-28）

## 1. 背景

旧版服务端（`server/packages/server/src/feedback`）的反馈工单有 9 个中文状态、
4 个类型、3 个严重度、模块/联系方式/环境/设备/负责人/未读/事件以及
`log`、`image`、`other` 三类附件。Server-V2 现有 `feedbacks` 只有 5 个内部状态，
附件表只允许图片，公开面只有 releases API。

本规格补齐两件事：

1. 旧版反馈工单的匿名提交、身份归属、历史查询、管理流转、事件和附件兼容。
2. 使用 Server-V2 `app_release` 数据渲染公开 `/download` 页面。

不修改 Web、不修改 `cmd/server/main.go`，也不修改 `feedback_messages` 消息事实表。

## 2. 状态所有权与映射

### 2.1 所有权

- `feedbacks.state` 是 Server-V2 内部状态，只允许
  `uploading/new/resolved/ignored/failed`，继续服务于现有消息线程和可见性规则。
- `feedbacks.legacy_status` 是旧版 9 态的真实持久值，只允许 9 个中文状态或 `NULL`。
  旧管理端流转、历史迁移和兼容详情都以它为准。
- 新 V2 工单不写 `legacy_status`；兼容 API 按内部状态派生一个稳定的旧版展示状态。
- 管理员通过旧版 API 改状态时，同一条 `UPDATE` 同时写 `legacy_status` 与派生 `state`。
  管理员通过 V2 核心 API 只改 `state` 时，数据库触发器把 `legacy_status` 同步为
  该内部状态的规范旧版状态；如果同一条 UPDATE 显式改了 `legacy_status`，触发器不覆盖。
- 状态事件写入 `feedback_events`；管理端请求审计继续由现有 admin audit 中间件负责。

### 2.2 9 态到内部状态

| 旧版状态 | 内部 `state` | 线程语义 |
| --- | --- | --- |
| `已提交` | `new` | 可读、可补充 |
| `信息不足` | `new` | 可读、可补充 |
| `已采纳` | `new` | 可读、可补充 |
| `开发中` | `new` | 可读、可补充 |
| `已解决` | `resolved` | 可读、默认关闭补充 |
| `已上线` | `resolved` | 可读、默认关闭补充 |
| `答复关闭` | `resolved` | 可读、默认关闭补充 |
| `已拒绝` | `ignored` | 可读、默认关闭补充 |
| `已归档` | `ignored` | 可读、默认关闭补充 |

内部状态到旧版展示状态的规范映射：

| 内部 `state` | 派生的 `legacy_status` |
| --- | --- |
| `uploading` | `已提交` |
| `new` | `已提交` |
| `resolved` | `已解决` |
| `ignored` | `已拒绝` |
| `failed` | `已提交` |

### 2.3 流转规则

- 旧版管理 API 接受 9 个状态中的任意一个作为目标状态，与旧版实现一致；
  每次变更记录 `from`、`to` 和派生内部状态。
- 不支持把旧版工单改成 `uploading/failed`。这两个是 V2 上传中间态，不属于旧版 9 态。
- 旧版状态变更不会删除消息、附件或事件；关闭态只影响默认回复规则。
- 用户补充消息、上传附件会写 `feedback_events` 并刷新 `unread`/`last_user_activity_at`。

## 3. 数据模型

### 3.1 `feedbacks` 追加兼容字段

- `user_id` 放宽为可空：匿名反馈没有 V2 用户。
- `title`、`legacy_status`、`legacy_type`、`severity`、`module`、`contact`、
  `environment`、`reporter_uid`、`reporter_display`、`reporter_dept`、`device_mid`、
  `assignee_id`、`assignee_display`、`unread`、`last_user_activity_at`、`locale`、
  `source`、`legacy_payload`、`legacy_ticket_id`。
- `legacy_payload` 保存旧行完整 JSON，任何无法映射的字段都不丢。
- `legacy_ticket_id` 对历史工单唯一，用于重复迁移幂等和旧消息/附件/事件关联。

### 3.2 兼容消息与事件

- `feedback_compat_messages`：仅承载旧历史评论和匿名用户的新补充消息。
  现有 `feedback_messages` 表结构、写入路径和事实语义不变。
- 管理员回复始终写入 `feedback_messages`，现有反馈线程继续可见。
- 兼容详情按 `created_at` 合并 `feedback_messages` 与 `feedback_compat_messages`。
- `feedback_events`：旧事件迁移、新建单、状态/负责人/严重度变更、用户补充、
  管理员回复都写事件。

### 3.3 附件

- 现有 `feedback_attachments` 追加 `kind`、`file_name`、`message_id`、
  `legacy_attachment_id`、`legacy_payload`。
- `kind` 只允许 `log/image/other`。
- 类型白名单（按文件后缀，服务端自行推导 MIME）：
  - `image`：`.png/.jpg/.jpeg/.webp/.gif`
  - `log`：`.txt/.log/.json/.md/.csv/.zip/.gz`
  - `other`：`.txt/.log/.json/.md/.csv/.pdf/.zip/.gz`
- 单附件默认上限 100 MiB，可用 `REACTOR_FEEDBACK_MAX_BYTES` 调整；
  图片另受 20 MiB 和像素上限约束。
- 对象存储未配置时明确返回 `501 feedback_attachment_storage_unavailable`，
  不静默丢弃附件。
- 旧附件元数据迁移后保留在 `feedback_attachments`，原文件可按旧
  `REACTOR_FEEDBACK_FILE_DIR`（默认 `data/feedback`）作为兼容回退读取；
  文件缺失时下载返回 404，不伪造内容。

## 4. API

### 4.1 公开/用户面

路径相对 `Server-V2` 根路由，公开面不强制 Bearer：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/feedback/ticket` | 旧字段提交；可选 Bearer 归属，支持 `X-Device-Mid` |
| `GET` | `/api/v1/feedback/ticket?mine=1` | 按当前 token 或设备查看自己的历史 |
| `GET` | `/api/v1/feedback/ticket/{id}` | 工单详情（可携带 token/设备做归属判断） |
| `POST` | `/api/v1/feedback/ticket/{id}/message` | 用户补充消息 |
| `PUT` | `/api/v1/feedback/ticket/{id}/attachment` | 原始字节附件上传，`kind` + `x-file-name` |
| `GET` | `/api/v1/feedback/ticket/{id}/attachments/{aid}` | 附件下载 |

兼容提交同时接受：

- 旧结构：`{title, content:{description,category,function,severity}, contact, environment, device_mid}`。
- 新版平铺字段：`category/content/rating/platform/client_version/title/severity/module/contact/environment`。
- `content` 为字符串时按新版正文处理；为对象时按旧版 `description` 处理。

可选 Bearer 验签失败按匿名处理，不阻断旧客户端提交。匿名提交的 `user_id` 为空，
身份只来自设备号；带有效 token 时写入 `user_id`、`reporter_uid`、`reporter_display`。

### 4.2 管理面

管理路由同时注册在 `/api/admin/v1/feedback/tickets`（V2 管理路由与审计中间件内）
和 `/api/admin/feedback/tickets`（旧版管理台前缀；独立挂载，不遮蔽
`/api/admin/v1/*`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/feedback/tickets` | 旧版列表形状，支持 status/type/severity/q/unread |
| `GET` | `/feedback/tickets/{id}` | 详情、消息、事件、附件；读取后清未读 |
| `PATCH` | `/feedback/tickets/{id}` | 9 态状态、severity、assignee 流转 |
| `POST` | `/feedback/tickets/{id}/messages` | 管理员回复 |
| `GET` | `/feedback/tickets/{id}/attachments/{aid}/download` | 管理员下载附件 |

旧版状态非法、状态/字段组合为空、未登录或非管理员均拒绝；管理写操作由现有
audit 中间件落审计，业务变更落 `feedback_events`。

## 5. 迁移

- `000079_reactor_feedback_compat_schema`：加字段、放宽匿名用户、兼容附件约束、
  创建事件/兼容消息表、状态同步触发器。
- `000080_reactor_feedback_compat_backfill`：把旧
  `feedback_ticket/feedback_comment/feedback_event/feedback_attachment`
  映射到 V2 结构；全部 `INSERT ... WHERE NOT EXISTS`，可重复执行。
- 旧 ID 为合法 UUID 且未冲突时复用；否则生成新 UUID，旧 ID 保存在
  `legacy_ticket_id`/`legacy_payload`。
- 旧状态按 §2.2 映射；无法识别的状态、类型、严重度保留在 `legacy_payload`。
- 旧附件字节不复制到对象存储；迁移保留元数据，下载时按兼容目录回退。

### 5.1 Dry-run 与回滚

迁移前先执行只读 dry-run，确认旧表存在性、9 态分布、ID 冲突和附件规模：

```bash
psql "$MONKEYAI_DATABASE_URL" \
  -f backend/migrations/dryrun/000080_reactor_feedback_compat_backfill.sql
```

回滚顺序（先备份；down 会删除迁移生成的兼容行/字段，旧 TS 表不删除）：

```bash
migrate -path backend/migrations -database "$MONKEYAI_DATABASE_URL" down 1  # 000080
migrate -path backend/migrations -database "$MONKEYAI_DATABASE_URL" down 1  # 000079
```

`000079` down 在存在匿名工单或非图片/超限附件时会明确失败并要求先导出清理；
不会静默截断数据。回滚后旧版 TS 服务仍使用原 `feedback_ticket` 等表。

部署注意：如果目标库的 `schema_migrations` 已经大于 80（例如被 `force 81` 过），
`golang-migrate up` 不会回补 79/80。此类库需要备份后先核对结构，再单独执行
000079/000080 的 up SQL，或在确认 79–80 已应用后修正迁移版本；不能直接假定
`version=81` 就包含本次兼容结构。

## 6. 公开下载页

- 路由：`GET /download`，公开、无鉴权。
- 数据来源：既有 `releaseStore.ListLatestPublished` 和
  `releaseStore.ListPublishedChangelog`，不新建发布表、不复制存储状态。
- 页面只渲染实际已发布且有产物的 release；无产物时显示明确空状态，不生成假下载链接。
- 下载链接复用 `/api/v1/releases/electron/files/{stored_name}`。
- changelog 只展示有发布说明的版本，内容由 `html/template` 自动转义。

## 7. 验收场景

1. 匿名提交旧字段：返回 201，数据库 `user_id IS NULL`，设备号/标题/类型/严重度正确。
2. 带有效 Bearer 提交：工单归属该用户，`reporter_uid/reporter_display` 正确。
3. 非管理员调旧管理状态接口：401/403，状态不变。
4. 9 个旧状态映射到内部状态，`legacy_status` 原值保留。
5. `000079/000080` 连续执行两次：记录数不增加，历史字段和状态不变。
6. `/download` 无产物：200，明确空状态；有产物：展示版本、changelog 和真实下载路径。
7. 现有 `/api/v1/feedback/{id}/messages` 反馈线程读写不受影响。

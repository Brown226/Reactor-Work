# Server-V2 功能补齐方案 v1

> 状态：进行中（2026-11-28）。目标：先把旧版 `server/` 已实现、Server-V2 缺失的能力补齐，
> 再按 P5 分步迁移桌面端到新版原生 API。
>
> 本方案只描述 Server-V2 的功能补齐，不改变桌面端现有旧接线；桌面端迁移在补齐完成后再开始。

## 1. 原则

- 优先使用 `extension.Module` / `extension.Bindings` / `AdminRegistrar`，不修改上游核心包。
- Reactor 专属逻辑放 `Server-V2/backend/reactor/`；必须改核心文件时登记 `Server-V2/REACTOR-PATCHES.md`。
- 迁移只追加，从 `000064` 开始；已发布的 `000063` 不改写。
- 所有管理台页面只通过 `/api/admin/v1/*` 访问；桌面/Agent 只通过 `/api/v1/*` 访问。
- 状态所有权单一：管理面写入、Agent 面只读下发、桌面端只缓存不反写。
- 每个批次先写 spec、再写 SQL/API、再写页面、最后做 backend build/test 与 web typecheck/build。

## 2. 功能盘点与批次

| 能力 | 旧版位置 | 新版目标 | 批次 |
| --- | --- | --- | --- |
| 标准清单 | `standards` 模块、`/admin/standards`、`/v1/standards/index` | `reactor/standards` + `/api/admin/v1/standards` + `/api/v1/standards/index` | 1 |
| 术语白名单 | `terminology` 模块、`/admin/terminology`、`/v1/terminology/index` | `reactor/terminology` + admin/agent API | 1 |
| 规范库 | `rule-libraries` 模块、`/admin/rule-libraries` | `reactor/rulelibraries` + admin/agent API | 1 |
| 界面模式权限 | `interface-mode` 模块、`/admin/interface-mode-policy` | `reactor/interfacemode` + admin/agent API | 1 |
| AD/LDAP 同步日志页面 | `SyncLogs` 页面、`/auth/sync/logs` | 复用已有 `/api/admin/v1/ldap/logs`，补管理台页面 | 1 |
| 软件更新/发版 | `updates` 模块、`/api/v1/releases/*` | `reactor/updates` + S3 + 管理页/下载页 | 2 |
| 桌面策略 | `/desktop/policy` | `reactor/desktoppolicy` + `/api/v1/desktop/policy` | 2 |
| 桌面审计/工具审批 | `/desktop/audit/batch`、`/desktop/audit` | `reactor/desktopaudit` + 批量上报/管理页 | 2 |
| 技能/Agent 市场、安装、收藏、启用 | `/me/skills*`、`/me/agents*`、`/me/bundles*` | `reactor/skillmarket` + 用户态表 + `/api/v1` | 3 |
| 反馈工单消息线程 | `feedback` ticket/messages | 在现有 `feedback` 上增加消息线程 | 3 |
| 额度预警 | `/admin/quota-alerts` | `reactor/quotaalert` + billing 读取 + 通知 | 3 |
| 角色/权限矩阵 | `/admin/roles`、`/admin/permissions` | 先映射到组主管/资源授权；不足再改核心 | 4 |
| `/v1/models`、`/v1/embeddings`、`/v1/rerank` | 旧 gateway | `reactor/gatewaycompat` 或改 `internal/proxy` | 4 |
| 双平台运营看板 | `metrics/platform` | 在 `internal/stats` 增加维度或 Reactor 统计模块 | 4 |
| 旧数据迁移 | 旧 PG 48+ 表 | 独立迁移脚本 + legacy mapping | 5 |
| 桌面端 P5 接口迁移 | `packages/services/src/reactor-server` | `packages/services/src/server-v2` | 5 |

不计入缺失：旧版“第三方应用”只是 Planned；旧版“工具管理”已移除。

## 3. 批次 1：Reactor 治理模块

### 3.1 目标

补齐旧版管理台的四个治理页面，以及 AD/LDAP 同步日志页面：

1. 标准清单：标准编号、名称、状态、分类、发布日期、实施日期、废止日期、替代信息。
2. 术语白名单：术语、分类、别名、内置标记；内置词不可删除。
3. 规范库：库（名称/描述/来源文件/状态/关联标准号）+ 条文（条文原文/判定 prompt/严重级别/强制级别/来源位置/幂等 hash）。
4. 界面模式权限：单行策略，控制哪些角色/分组/用户可用编程模式；管理员恒可用。
5. 同步日志：展示已有 `ldap_sync_logs`。

### 3.2 状态所有权

| 状态 | 所有者 | 存储 |
| --- | --- | --- |
| 标准清单 | control | `standard` |
| 术语白名单 | control | `terminology` |
| 规范库/条文 | control | `rule_library`、`rule_library_item` |
| 界面模式策略 | control | `interface_mode_policy` |
| LDAP 同步日志 | control | `ldap_sync_logs`（已有） |

管理面写入只走 `/api/admin/v1/*`；Agent 面只读，不下发未发布规范库。

### 3.3 数据模型

迁移文件：

- `000064_reactor_standards.up.sql` / `.down.sql`
- `000065_reactor_terminology.up.sql` / `.down.sql`
- `000066_reactor_rule_libraries.up.sql` / `.down.sql`
- `000067_reactor_interface_mode.up.sql` / `.down.sql`

标准清单：

```sql
CREATE TABLE standard (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  standard_no text NOT NULL,
  standard_name text NOT NULL,
  status text NOT NULL DEFAULT 'current'
    CHECK (status IN ('current','upcoming','abolished','unknown')),
  category text,
  publish_date date,
  implement_date date,
  abolish_date date,
  replace_info text,
  ident text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_standard_no_name ON standard (standard_no, standard_name);
CREATE INDEX idx_standard_status ON standard (status, standard_no);
CREATE INDEX idx_standard_category ON standard (category);
```

术语：

```sql
CREATE TABLE terminology (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  term text NOT NULL,
  category text NOT NULL DEFAULT '自定义',
  aliases text,
  is_builtin boolean NOT NULL DEFAULT false,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_terminology_term_category ON terminology (term, category);
CREATE INDEX idx_terminology_category ON terminology (category, term);
CREATE INDEX idx_terminology_updated_at ON terminology (updated_at);
```

规范库：

```sql
CREATE TABLE rule_library (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  description text,
  source_file_name text,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','published','archived')),
  standard_no text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_rule_library_name ON rule_library (name);
CREATE INDEX idx_rule_library_status ON rule_library (status);

CREATE TABLE rule_library_item (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  library_id bigint NOT NULL REFERENCES rule_library(id) ON DELETE CASCADE,
  rule_code text,
  rule_name text,
  category text,
  clause_text text,
  check_prompt text,
  severity text NOT NULL DEFAULT 'warning'
    CHECK (severity IN ('error','warning','info')),
  mandatory text NOT NULL DEFAULT 'mandatory'
    CHECK (mandatory IN ('mandatory','guidance')),
  source_location text,
  clause_hash text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_rule_library_item_hash ON rule_library_item (library_id, clause_hash);
CREATE INDEX idx_rule_library_item_library ON rule_library_item (library_id, enabled);
```

界面模式策略：

```sql
CREATE TABLE interface_mode_policy (
  id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  scope_kind text NOT NULL DEFAULT 'off'
    CHECK (scope_kind IN ('off','all','role','group','user')),
  scope_roles text[] NOT NULL DEFAULT '{}',
  scope_group_ids text[] NOT NULL DEFAULT '{}',
  scope_uids text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);
```

旧版 `dept` 在新版映射为 `group`；`scope_group_ids` 存新版 group UUID 字符串。

### 3.4 管理 API

全部挂在 `/api/admin/v1`，随 `RegisterAdmin` 注册；管理路由默认需要 admin。

标准清单：

- `GET /standards?page=&pageSize=&search=&status=&category=&sortField=&sortOrder=`
- `GET /standards/categories`
- `GET /standards/{id}`
- `POST /standards`
- `PATCH /standards/{id}`
- `DELETE /standards/{id}`
- `POST /standards/bulk-delete`
- `POST /standards/import`（JSON items，幂等 by `standard_no+standard_name`）
- `GET /standards/export`（首期 CSV；Excel 模板/导入在后续补）

术语：

- `GET /terminology?page=&pageSize=&search=&category=&sortField=&sortOrder=`
- `GET /terminology/categories`
- `GET /terminology/{id}`
- `POST /terminology`
- `PATCH /terminology/{id}`
- `DELETE /terminology/{id}`（内置项拒绝删除）
- `POST /terminology/bulk-delete`
- `POST /terminology/import`（JSON items，幂等）

规范库：

- `GET /rule-libraries?page=&pageSize=&search=&status=`
- `GET /rule-libraries/{id}`
- `POST /rule-libraries`
- `PATCH /rule-libraries/{id}`
- `DELETE /rule-libraries/{id}`
- `GET /rule-libraries/{id}/items?page=&pageSize=&search=&category=&enabled=`
- `POST /rule-libraries/{id}/items`
- `PATCH /rule-libraries/{id}/items/{itemId}`
- `DELETE /rule-libraries/{id}/items/{itemId}`
- `POST /rule-libraries/{id}/items/import`（JSON items，`clause_hash` 由服务端计算）
- `POST /rule-libraries/{id}/items/bulk-delete`

界面模式：

- `GET /interface-mode-policy`
- `PUT /interface-mode-policy`

同步日志：

- 复用 `GET /api/admin/v1/ldap/logs`（已有）。

所有写操作返回 400/403/404/409 的明确错误码；标准编号/术语/库名重复返回 409。

### 3.5 Agent API（只读）

挂在 `/api/v1`，随 `RegisterAgent` 注册：

- `GET /standards/index`：返回全部标准清单的精简字段（编号、名称、状态、分类、日期、替代信息）。
- `GET /terminology/index`：返回全部术语 + 别名数组 + 内置标记。
- `GET /rule-libraries/index`：只返回 `published` 库及 `enabled` 条文。
- `GET /interface-mode`：返回当前用户的 `{ allowed_modes, coding_allowed }`；管理员恒 `coding_allowed=true`。

Agent 面不返回管理审计字段、创建人等内部信息。

### 3.6 管理台页面

新增页面与路由：

- `/admin/governance/standards`：标准清单列表、筛选、分页、增删改、JSON/CSV 导入导出。
- `/admin/governance/terminology`：术语列表、分类筛选、增删改、内置项只读删除按钮禁用。
- `/admin/governance/rule-libraries`：库列表 + 库详情/条文表格、条文增删改、导入。
- `/admin/governance/interface-mode`：策略表单（off/all/role/group/user），角色/分组/用户选择。
- `/admin/system/sync-logs`：LDAP 同步日志表格。

页面使用现有 `DataTable`/`Dialog`/`Toast` 组件；新增文案至少补 `zh-CN`、`en-US`，其余 locale 走 fallback。

### 3.7 验收

- 空库执行 `000064`–`000067` up，再 down -all + up，能完整重建。
- 管理员能创建/编辑/删除标准、术语、规范库及条文；重复键返回 409；内置术语不可删除。
- 界面模式策略保存后，`/api/v1/interface-mode` 对普通用户按策略返回 allowed_modes，管理员恒可用。
- Agent index 接口只返回已发布规范库和启用条文。
- 管理台能查看 LDAP 同步日志。
- `go build ./...`、`go vet ./...`、受影响包 `go test ./...`；`pnpm typecheck`、`pnpm build`。

## 4. 批次 2：更新、桌面策略、桌面审计

### 4.1 软件更新

- 表：`app_release`（平台/架构/版本/渠道/文件名/存储名/大小/sha512/发布说明/灰度/是否发布/发布时间）。
- 产物落盘：`REACTOR_UPDATE_FILE_DIR`（默认 `data/updates`），流式写入，不把安装包读进内存；数据库只存元数据。
- 管理 API：
  - `GET/POST /api/admin/v1/updates/releases`
  - `GET/PATCH/DELETE /api/admin/v1/updates/releases/{id}`
  - `PUT /api/admin/v1/updates/releases/{id}/file`（原始字节流；`X-File-Name`、`Content-Type`）
- 公开 API（`RegisterPublic`，无 Authorization）：
  - `GET /api/v1/releases/electron/manifest?platform=&channel=&device_mid=`
  - `GET /api/v1/releases/electron/files/{name}`（支持 Range）
  - `GET /api/v1/releases/published`
  - `GET /api/v1/releases/changelog`
- manifest 字段与旧版一致：`version/releaseName/releaseDate/releaseNotes/releaseNotesByLocale/files[{url,sha512,size}]`；`sha512` 必须是 base64。
- 管理页：版本列表、创建草稿、上传产物、发布/下架、灰度百分比、发布说明。
- 关键：旧客户端切新服务端前必须先有这个模块，否则无法检查更新。

### 4.2 桌面策略

- 表：`desktop_policy` 单行 JSONB，字段：`defaultApprovalMode`、`commandBlacklist`、`egressAllowlist`、`quota.monthlyTokenLimit`、`quota.alertThresholds`、`productDocsUrl`、`updatedAt/updatedBy`。
- 管理 API：`GET/PUT /api/admin/v1/desktop-policy`。
- Agent API：`GET /api/v1/desktop/policy`，响应 `{policy:{...}}`；`allowedInterfaceModes` 复用界面模式模块计算；`policyVersion` 由策略更新时间 + 内容 hash 得出。
- 管理页：策略编辑 + 版本号/更新时间。
- 端侧 enforcement 属于 P5 桌面端改造，不在服务端批次内完成。

### 4.3 桌面审计

- 表：`desktop_audit_event`（`event_id` 唯一、用户/会话/动作/工具/目标/结果/审批/策略模式/模型/Token/费用/时间/`details` JSONB）。
- Agent API：`POST /api/v1/desktop/audit/batch`，单批最多 200 条；请求体只允许 `events`/`batchId`，禁止自带 `uid/deptId`；按 `event_id` 幂等。
- 管理 API：`GET /api/admin/v1/desktop-audit?page=&pageSize=&action=&uid=&from=&to=`；可加 `format=csv`。
- 管理页：审计列表/筛选/分页。
- 模型调用事实仍以 proxy 的 `model_calls` 为准；桌面审计只保存工具/审批/策略事件，不重复记账。

## 5. 批次 3：技能/Agent 用户态、套件、反馈工单、额度预警

### 5.1 技能/Agent 用户态与套件

迁移：`000071_reactor_skill_market.*`。

- `user_skill_state(user_id uuid, skill_id uuid, installed bool, enabled bool, favorited bool, used_at timestamptz, updated_at)`，主键 `(user_id, skill_id)`。
- `user_expert_state(user_id uuid, expert_id uuid, installed bool, favorited bool, used_at timestamptz, updated_at)`，主键 `(user_id, expert_id)`。
- `skill_bundle(id uuid, name text unique, description text, enabled bool, created_by_user_id uuid, created_at, updated_at)`。
- `skill_bundle_item(bundle_id uuid, skill_id uuid, position int, primary key(bundle_id, skill_id))`。
- 可见性沿用资源授权：本人资源、系统资源 + `resource_access_grants`（user/group/all_users）；管理员可见全部。
- Agent API：
  - `GET /api/v1/skills/catalog?search=&page=&pageSize=`：可见技能 + 当前用户 state。
  - `GET /api/v1/skills/state`、`/skills/installed`、`/skills/featured`（featured = favorited）。
  - `POST/DELETE /api/v1/skills/{id}/install`、`PUT/DELETE /skills/{id}/favorite`、`PUT/DELETE /skills/{id}/enabled`、`POST /skills/{id}/use`。
  - `GET /api/v1/experts/catalog`、`/experts/installed`、`/experts/featured`；`POST/DELETE /experts/{id}/install`、`PUT/DELETE /experts/{id}/favorite`、`POST /experts/{id}/use`。
  - `GET /api/v1/bundles`、`GET /api/v1/bundles/{id}`、`POST /api/v1/bundles/{id}/install`（只对可见技能写安装态）。
- Admin API：
  - `GET/POST /api/admin/v1/bundles`、`GET/PATCH/DELETE /api/admin/v1/bundles/{id}`、`PUT /api/admin/v1/bundles/{id}/items`（整体替换技能 ID 列表）。
- 管理台：新增 `/admin/resources/skill-bundles` 页面，管理套件及成员技能。

### 5.2 反馈工单消息线程

迁移：`000072_reactor_feedback_messages.*`。

- `feedback_messages(id uuid, feedback_id uuid references feedbacks(id) on delete cascade, author_user_id uuid references users(id), author_role text check ('user','admin'), body text check length<=4000, created_at timestamptz)`。
- Agent API：
  - `GET /api/v1/feedback/{id}/messages`：仅 feedback 所有者；`failed` 工单不可读。
  - `POST /api/v1/feedback/{id}/messages`：仅所有者；`ignored/resolved/failed` 状态不可追加用户消息。
- Admin API：
  - `GET /api/admin/v1/feedback/{id}/messages`
  - `POST /api/admin/v1/feedback/{id}/messages`（管理员回复；`ignored` 不可回复）
- 复用现有 `feedbacks` 的 state/category/attachments；管理台反馈详情页显示消息线程。

### 5.3 额度预警

迁移：`000073_reactor_quota_alerts.*`。

- `quota_alert_rule(id uuid, scope_type text check ('all','group','user'), scope_id uuid, threshold_percent int 1..100, enabled bool, created_by_user_id uuid, created_at, updated_at)`。
- `quota_alert_event(id uuid, rule_id uuid, user_id uuid, period_start timestamptz, threshold_percent int, percent numeric(6,2), quota numeric(24,6), balance numeric(24,6), created_at, acknowledged_at, unique(rule_id,user_id,period_start,threshold_percent))`。
- 评估口径：当前 `credit_accounts` 周期的 `(quota - balance) / quota * 100`；group scope 包含后代分组；`ON CONFLICT DO NOTHING` 幂等。
- 后台：`Run(ctx)` 每 `MONKEYAI_QUOTA_ALERT_INTERVAL`（默认 5m）评估一次；启动后延迟 30s。
- Admin API：`GET/POST /api/admin/v1/quota-alert-rules`、`PATCH/DELETE /quota-alert-rules/{id}`、`GET /api/admin/v1/quota-alerts`、`POST /quota-alerts/{id}/ack`。
- Agent API：`GET /api/v1/billing/alerts`（当前用户未确认事件）。
- 管理台：新增 `/admin/system/quota-alerts` 页面（规则 + 事件）。

## 6. 批次 4：角色权限、网关端点、平台运营

- 角色/权限：优先把旧 `platform_admin/dept_head/user` 映射到新版 `admin/group_admin/user` + 资源授权；不 1:1 移植旧权限点。
- `/v1/models`：proxy 增加只读模型目录兼容端点。
- `/v1/embeddings`、`/v1/rerank`：补模型类型、上游协议、计费、用量捕获；rerank 从零实现。
- 平台运营：在 `internal/stats` 增加桌面/Web/未打标维度，或新建 `reactor/platformstats` 读取现有事实表。

## 7. 批次 5：数据迁移与桌面端迁移

- legacy mapping：`reactor_legacy_users`、`reactor_legacy_groups`（原计划 000063 已占用，改为 000070+）。
- 迁移顺序：组树 → 用户 → 组关系/主管 → 模型 → 技能/专家 → KB → 额度/策略/更新/反馈 → 标准/术语/规范库。
- 桌面端：新增 `packages/services/src/server-v2/*`，按 OAuth → API Key → 模型目录 → CLI 热路径 → 技能/专家 → 额度/策略/反馈/更新 → 删除旧接线的顺序迁移。

## 8. 验证与发布纪律

- 每批必须：`go build ./...`、`go vet ./...`、受影响包 `go test ./...`；`pnpm typecheck`、`pnpm build`。
- 涉及迁移：全新库 `up`，再 `down -all` + `up`。
- 涉及 Reactor 核心补丁：更新 `Server-V2/REACTOR-PATCHES.md`，写清原因/影响/回归方式。
- 未执行或环境受限的验证必须如实说明，不能把“类型通过”当成“行为可用”。

## 9. 变更记录

- 2026-11-27：创建方案；确定“先补齐功能、再迁移桌面端”的顺序；批次 1 进入实现。
- 2026-11-28：批次 1 后端完成标准清单、术语白名单（112 条内置词）、规范库、界面模式权限
  四个 `extension.Module` 与迁移 000064–000067；管理台完成五个页面（含 LDAP 同步日志）。
  `go build ./...`、`go vet ./...`、治理模块测试、`pnpm typecheck`、`pnpm build` 通过；
  标准 Excel 导入/导出仍为待补项（当前 CSV 导出 + JSON 导入），真实 PG 迁移/CRUD 与
  浏览器验收待本地数据库恢复后执行。
- 2026-11-28：批次 2 完成软件更新、桌面策略、桌面审计三个 `extension.Module` 与迁移
  000068–000070；管理台完成对应三个页面。迁移在本机 PostgreSQL 实际执行；标准/术语/
  规范库/界面模式/同步日志/软件更新草稿/桌面策略/桌面审计完成登录态浏览器验收。
  更新安装包上传、Range 下载和 manifest 已由后端临时 PG 生命周期测试覆盖，浏览器上传
  与反向代理验收待补。
- 2026-11-28：批次 3 完成技能/专家用户态、技能套件、反馈消息线程、额度预警规则/事件
  与后台评估，迁移 000071–000073；管理台完成技能套件、反馈消息线程、额度预警页面。
  迁移在本机 PostgreSQL 实际执行；套件 CRUD、管理员反馈回复、额度规则 CRUD 完成
  登录态浏览器验收。标准清单新增 Excel 模板/导入/导出，Go 单元测试覆盖。角色权限矩阵、
  `/v1/models`、embeddings/rerank、双平台运营看板仍未开始。
- 2026-11-28：批次 4–7 与收尾补齐完成。embeddings/rerank 真实执行、跨协议转换、
  显式 fallback、知识库广场/审核/申请、反馈 9 态/匿名/附件/事件、首次强制改密、
  Agent 预设与技能策展、MCP 三档策略与 `managedMcp`、Usage 组合报表、模型批量导入/
  批量修改、角色权限运行时执法、专家启停、技能 dismissal、审计统计卡、账户来源/同步
  展示、知识库存储用量/文档标签/跨库复制/RAG 对话均已落地；数据库迁移到
  `version=94`。管理台 5176、control 8800、proxy 8801 均运行在最新构建上。

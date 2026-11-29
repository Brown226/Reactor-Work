# 未完成-Server-V2 功能差异矩阵 v1

> 盘点性质：只读代码盘点，未启动/停止服务，未修改 `Server-V2` 业务代码。  
> 盘点快照：2026-11-28 04:07（Asia/Shanghai）。`Server-V2` 目录当前有并行改动，表格中的“已覆盖”只表示**当前源码已注册路由/已挂页面**；仅存在文件但未注册的模块单列为“并行开发中/待集成”。  
> 对比范围：旧版 `server/packages/server/src`、`server/packages/admin/src`；新版 `Server-V2/backend`、`Server-V2/web`。  
> 判定顺序：先看实际路由注册与菜单/路由，再看 schema、页面和 API 客户端；不把 README、方案文档或“已有文件”当作已交付功能。

## 0. 结论摘要

### 已确认不再是缺口的旧能力

- 旧版统一模型网关的 `/v1/models` 已在 control 进程注册，复用 V2 模型目录与 API Key 鉴权：`Server-V2/backend/cmd/server/main.go:20`、`Server-V2/backend/cmd/server/main.go:92`、`Server-V2/backend/reactor/gatewaycompat/service.go:58-61`。旧版入口见 `server/packages/server/src/gateway/index.ts:117`。
- chat / messages 主链路覆盖：旧版 `server/packages/server/src/gateway/index.ts:112-113`；V2 `Server-V2/backend/internal/proxy/proxy.go:31-37`。
- 标准、术语、规范库、界面模式、LDAP 同步日志、软件更新管理、桌面策略、桌面审计、额度预警、技能/专家用户态、技能套件、反馈消息线程均有 V2 扩展模块或上游原生实现；详见矩阵和非缺口项。
- 旧版 `/v1/models` 不是当前缺口；真正需要继续补的是 embeddings/rerank 的**执行能力**，不是再补一条返回 501 的占位路由。

### 真正需要下一阶段处理的缺口

- **P0（切流阻塞，条件性）**：`/v1/embeddings` 仍只有 501 占位；旧知识库向量化调用方切到 V2 后没有实际执行链路。
- **P1（主要能力/兼容）**：`/v1/rerank` 无模型 Kind/Provider/执行链路；跨协议请求转换与 429/5xx failover 缺失；旧模型直连分流字段（`direct_base_url`、`direct_api_key`、`provider_name`）未下发。
- **P1（协作与兼容）**：知识库广场发布/审核/加入申请、数据集成员/会话；Agent 预设（默认模型、sessionType、policyMode、thinkingLevel、开场白）；MCP 三档工具策略/`managedMcp`/旧 relay。
- **P1（工作流语义）**：反馈工单的 9 态状态、severity/module/contact/environment 等旧字段。
- **P1（账号安全）**：V2 新建/重置成员只返回初始密码，没有旧版 `must_change_password` 的首次登录强制改密标志与拦截。
- **P2（可后置）**：角色权限动态扫描/运行时 enforcement、PlatformOps 菜单 admin 守卫、Usage 的部门×模型×用户×日报表、技能市场的策展/自动安装字段、模型批量导入/批量修改、审计统计/部门范围、公开下载 HTML 页、账户部门/数据范围展示，以及反馈匿名/设备标识提交。

### 新增治理模块及复核边界

- 截至本文件更新时，`rolepermissions` 与 `platformops` 已进入 `cmd/server/main.go` 的 registrars，并已有 Web 页面/菜单；证据：`Server-V2/backend/cmd/server/main.go:23`、`Server-V2/backend/cmd/server/main.go:25`、`Server-V2/backend/cmd/server/main.go:95-96`、`Server-V2/web/src/App.tsx:51-52`、`Server-V2/web/src/App.tsx:154-155`、`Server-V2/web/src/App.tsx:289-295`、`Server-V2/web/src/lib/routes.ts:11`、`Server-V2/web/src/lib/routes.ts:45`。
- 角色权限页已能读取/保存矩阵；但实际管理路由仍统一走 `RequireAdmin`，`RequirePermission` 未看到挂载点。因此“页面/目录已补”成立，“修改矩阵后各业务路由是否立即按权限码生效”仍需单独验收。证据：`Server-V2/backend/internal/app/app.go:322-323`、`Server-V2/backend/reactor/rolepermissions/postgres.go:265`、`Server-V2/backend/reactor/rolepermissions/admin.go:12-15`、`Server-V2/web/src/pages/admin/role-permissions-page.tsx:252-389`。
- PlatformOps 页面已覆盖 overview/series/heatmap/presence/sessions/models/users，仍应以真实空库/未打标数据做浏览器验收；页面证据：`Server-V2/web/src/pages/admin/platform-ops-page.tsx:129-220`、`Server-V2/web/src/pages/admin/platform-ops-page.tsx:56-68`。
- 若并行分支在本文之后继续改动，优先复核以下三处：`Server-V2/backend/cmd/server/main.go` 的 registrars、`Server-V2/web/src/App.tsx` / `lib/routes.ts`、`Server-V2/web/src/components/app-sidebar.tsx`。

## 1. 判定口径

- **P0**：旧客户端或核心业务切流即失败，或产生数据/权限错误。包括旧知识库向量化入口没有真实执行路径。
- **P1**：关键产品能力缺失、明显语义不等价，或必须加兼容层才能让旧桌面端/企业治理继续工作。
- **P2**：管理便利性、次要工作流、可视化字段或兼容细节；可用 V2 替代界面/接口暂时承接，但长期应收口。
- **非缺口**：旧入口已由 V2 新接口/新页面等价替代，或旧版本身就是 Planned/已移除。接口路径改变、JWT 改 OAuth、部门改分组等属于有意的设计迁移，不单独算功能缺失。

## 2. 功能矩阵

### 2.1 身份、组织、账号

| ID | 旧版入口与行为 | V2 现状 | 级别 | 证据 |
| --- | --- | --- | --- | --- |
| A1 登录/续期/登出/改密 | 账号密码登录、refresh、logout、滑动续签、`/me`、自助改密 | V2 改为 OAuth/密码/邮箱登录与 `/api/auth/v1/profile`、`/profile/password`；能力等价 | 非缺口 | 旧：`server/packages/server/src/identity/routes.ts:148-198`、`server/packages/server/src/identity/routes.ts:228-323`；新：`Server-V2/backend/internal/identity/oauth.go:53-70`、`Server-V2/backend/internal/app/app.go:392` |
| A2 用户/组织/LDAP | 用户 CRUD、部门树、LDAP 同步与同步日志；部门负责人数据范围 | V2 用户/分组 CRUD、组主管、LDAP 登录/同步/日志；`department` 映射为 `group` | 非缺口（设计替代） | 旧：`server/packages/server/src/identity/routes.ts:325-366`、`server/packages/server/src/identity/routes.ts:494-562`；新：`Server-V2/backend/internal/app/app.go:332-352`、`Server-V2/backend/reactor/ldap/service.go:217-285` |
| A3 角色/权限矩阵 | 固定三角色权限矩阵、权限点扫描、层级树；页面只做可视化，不开放自由角色 | V2 已有 `role-permissions` 后端与可编辑矩阵页，支持三固定角色和权限目录；但实际管理路由仍由 `RequireAdmin` 兜底，`RequirePermission` 未看到挂载点，旧版“按实际路由表扫描”也没有一比一实现 | P2（页面已补，生效语义待验收） | 旧：`server/packages/server/src/identity/permissions-routes.ts:18-45`、`server/packages/server/src/identity/permissions.ts:119-196`、`server/packages/admin/src/pages/Roles.tsx:75-116`；新：`Server-V2/backend/reactor/rolepermissions/admin.go:12-15`、`Server-V2/backend/reactor/rolepermissions/postgres.go:265`、`Server-V2/backend/migrations/000074_reactor_role_permissions.up.sql:1-18`、`Server-V2/backend/internal/app/app.go:322-323`、`Server-V2/backend/cmd/server/main.go:95`、`Server-V2/web/src/pages/admin/role-permissions-page.tsx:252-389` |
| A4 个人中心 | 展示账号、来源、部门、数据范围、最近同步 | V2 有资料/头像/改密/账号菜单；旧版的部门、数据范围、最近同步没有一一展示 | P2（展示差异） | 旧：`server/packages/admin/src/pages/Account.tsx:12-21`；新：`Server-V2/backend/internal/identity/oauth.go:61-64`、`Server-V2/web/src/components/account-settings-dialog.tsx:116-123` |
| A5 旧 Usage 报表 | 按部门/模型/用户/日期聚合，含额度分配、阈值告警、365 日热力图；额度规则支持 warn/block | V2 有账单流水、分组/用户额度、预警规则与会话统计，但没有旧版同口径的部门×模型×用户×日聚合页；warn/block 语义也不完全一致 | P2（部分替代） | 旧：`server/packages/admin/src/pages/Usage.tsx:1-3`、`server/packages/admin/src/pages/Usage.tsx:52-65`、`server/packages/admin/src/pages/Usage.tsx:99-124`；新：`Server-V2/backend/internal/billing/admin.go:26-54`、`Server-V2/backend/internal/billing/agent.go:14-23`、`Server-V2/backend/internal/stats/service.go:60-71`、`Server-V2/web/src/pages/admin/billing-settings-page.tsx:216-249` |
| A6 首次强制改密 | 新建用户/重置密码写 `must_change_password=true`，首次登录诱导改密，改密成功后才清除 | V2 新建/重置返回 `initial_password`，但用户创建 DTO/表结构没有 `must_change_password` 语义，且未见登录后强制改密拦截 | P1（账号安全） | 旧：`server/packages/server/src/identity/db.ts:71`、`server/packages/server/src/identity/users.ts:150-162`、`server/packages/server/src/identity/routes.ts:379-407`、`server/packages/server/src/identity/routes.ts:531-558`；新：`Server-V2/backend/internal/identity/admin.go:192-234`、`Server-V2/backend/internal/identity/initialpassword_test.go:45-57` |

> 说明：A5 的“额度分配”在 V2 已有 `billing/quotas`（分组/用户继承与重置，见 `Server-V2/web/src/pages/admin/billing-settings-page.tsx:216-249`、`Server-V2/backend/internal/billing/admin.go:28-30`），缺的是旧 Usage 的报表组合和 warn/block 规则语义，不应把额度功能整体判为缺失。

### 2.2 模型网关

| ID | 旧版入口与行为 | V2 现状 | 级别 | 证据 |
| --- | --- | --- | --- | --- |
| B1 chat/messages | `/v1/messages`、`/v1/chat/completions` 透传、流式、上游协议选择 | V2 原生支持 chat/responses/messages；UA 允许列表、API Key、计费/审计均接入 | 非缺口 | 旧：`server/packages/server/src/gateway/index.ts:112-113`；新：`Server-V2/backend/internal/proxy/proxy.go:31-37`、`Server-V2/backend/internal/proxy/proxy.go:183-187` |
| B2 `/v1/models` | 旧网关下发目录、能力、价格、`direct_base_url`、`direct_api_key` | 已新增 gatewaycompat，`GET /v1/models` 注册到 control，使用 V2 模型目录 + `model:invoke` API Key；普通目录字段可覆盖 | 非缺口（旧目录契约） | 旧：`server/packages/server/src/gateway/index.ts:117`、`server/packages/server/src/gateway/proxy.ts:598-680`；新：`Server-V2/backend/cmd/server/main.go:20`、`Server-V2/backend/cmd/server/main.go:92`、`Server-V2/backend/reactor/gatewaycompat/service.go:58-61`、`Server-V2/backend/reactor/gatewaycompat/service.go:70-92` |
| B3 `/v1/embeddings` | 真实转发上游 embeddings、统一鉴权/可见范围/额度/计量；OpenAI 兼容 | gatewaycompat 仅注册占位路由，返回 `501 backend_capability_missing`；V2 内部 `EmbedText` 只支持单文本、按模型 ID 取模型，没有 OpenAI 批量响应、外部可见性、网关计费/代理链路 | P0（旧 KB 切流前置） | 旧：`server/packages/server/src/gateway/index.ts:115`、`server/packages/server/src/gateway/proxy.ts:505-543`；新：`Server-V2/backend/reactor/gatewaycompat/service.go:58-61`、`Server-V2/backend/reactor/gatewaycompat/service.go:95-100`、`Server-V2/backend/internal/model/embedding_api.go:16-51` |
| B4 `/v1/rerank` | 真实转发 rerank，按 rerank 板块解析上游、额度/计量；旧管理台可配置 rerank 模型 | V2 没有 rerank 的 `Kind`/`Provider`/执行端点；gatewaycompat 只返回 501；知识库侧不能继续保留旧“重排”开关的同等能力 | P1 | 旧：`server/packages/server/src/gateway/index.ts:116`、`server/packages/server/src/gateway/proxy.ts:554-590`；新：`Server-V2/backend/internal/model/model.go:12-16`、`Server-V2/backend/reactor/gatewaycompat/service.go:61`、`Server-V2/backend/reactor/gatewaycompat/service.go:95-100` |
| B5 跨协议转换/失败切换 | OpenAI chat 与 Anthropic messages 请求/回执转换；429/5xx 自动切备用 provider | V2 要求模型 `Protocol` 与请求路径一致，不一致直接 400；未发现旧式协议转换与 fallback 链 | P1 | 旧：`server/packages/server/src/gateway/protocol-convert.ts:371-386`、`server/packages/server/src/gateway/proxy.ts:309-334`、`server/packages/server/src/gateway/proxy.ts:407-493`；新：`Server-V2/backend/internal/proxy/proxy.go:257-260` |
| B6 模型直连分流 | 旧 `/v1/models` 为配了 `direct_base_url` 的模型下发 `direct_api_key`、`provider_name`，端侧可绕过网关直连上游 | V2 `AgentModel`/`/api/v1/models` 返回模型、协议、窗口、能力、倍率等；不包含 direct base URL/direct API key/provider name | P1 | 旧：`server/packages/server/src/gateway/proxy.ts:646-655`；新：`Server-V2/backend/internal/model/model.go:232-255`、`Server-V2/backend/internal/model/service.go:299-318` |
| B7 供应商/模型管理 | 供应商 CRUD/测试/发现/能力探测、模型 CRUD/测试、模型预设、密钥管理 | V2 将 provider 收敛进 `models`（base_url/api_key/protocol/kind），有发现、探测、启用/停用、图片/视频能力探测；不再有独立供应商实体，但用户面能力等价 | 非缺口（设计替代） | 旧：`server/packages/server/src/gateway/admin-routes.ts:438-571`、`server/packages/server/src/gateway/admin-routes.ts:1241-1621`；新：`Server-V2/backend/internal/model/admin.go:18-55`、`Server-V2/web/src/components/model-discovery.tsx:26-57`、`Server-V2/web/src/pages/admin/models-page.tsx:573-599` |
| B8 模型批量导入/批量修改 | 旧管理面有 `/admin/models/import`、`/admin/models/bulk-patch` | V2 只有逐条创建/发现/探测/删除；没有旧式批量导入或批量 patch 接口 | P2 | 旧：`server/packages/server/src/gateway/admin-routes.ts:1467`、`server/packages/server/src/gateway/admin-routes.ts:1752`；新：`Server-V2/backend/internal/model/admin.go:18-55` |
| B9 网关用量/对账/额度 | 旧网关记账、对账接口、额度硬门禁 | V2 proxy 直接记 `model_calls`/billing，管理面有 billing summary/reconciliation/quotas；语义等价 | 非缺口 | 旧：`server/packages/server/src/gateway/admin-routes.ts:1832-1915`；新：`Server-V2/backend/internal/billing/admin.go:48-54`、`Server-V2/backend/internal/proxy/proxy.go:291-304` |

### 2.3 治理、平台运营、审计、更新

| ID | 旧版入口与行为 | V2 现状 | 级别 | 证据 |
| --- | --- | --- | --- | --- |
| C1 标准/术语/规范库/界面模式 | 四个管理页 + Agent 只读索引；界面模式随 `/desktop/policy` 下发 | V2 Reactor 扩展模块已注册并有对应管理页/Agent 索引 | 非缺口 | 旧：`server/packages/server/src/identity/server.ts:208-216`；新：`Server-V2/backend/cmd/server/main.go:80-86`、`Server-V2/backend/reactor/standards/service.go:32-49`、`Server-V2/backend/reactor/terminology/service.go:36-48`、`Server-V2/backend/reactor/rulelibraries/admin.go:19-33` |
| C2 PlatformOps 双平台运营 | 桌面/Web 活跃构成、请求/Token 趋势、24×7 热度、最近登录/会话明细；仅平台管理员 | V2 已注册 `/metrics/platform/*` 并有平台运营页，覆盖 overview/series/heatmap/presence/sessions，并扩展 models/users 两个明细 Tab；但 sidebar 把 platform-ops 放在统计组未按 admin 收敛，group_admin 可点入而 API 为 admin-only，需补 UI 权限守卫 | 非缺口（功能齐，需验收权限/空态） | 旧：`server/packages/admin/src/pages/PlatformOps.tsx:1-6`、`server/packages/admin/src/pages/PlatformOps.tsx:50-61`、`server/packages/server/src/metrics/routes.ts:58-171`；新：`Server-V2/backend/reactor/platformops/admin.go:12-20`、`Server-V2/backend/migrations/000075_reactor_platform_ops_indexes.up.sql:1-23`、`Server-V2/backend/cmd/server/main.go:96`、`Server-V2/web/src/pages/admin/platform-ops-page.tsx:129-220`、`Server-V2/web/src/lib/routes.ts:11`、`Server-V2/web/src/components/app-sidebar.tsx:56-59`、`Server-V2/web/src/App.tsx:145-155` |
| C3 审计与报表 | 审计流、角色范围（管理员/部门负责人/本人）、统计卡、CSV、键集游标 | V2 有通用 `/api/admin/v1/audits` 和桌面审计 `/api/admin/v1/desktop-audit`（含 CSV/筛选）；旧审计页的统计卡和部门负责人对桌面审计的可见范围没有一一对应 | P2（部分替代） | 旧：`server/packages/admin/src/pages/Audit.tsx:1-3`、`server/packages/admin/src/pages/Audit.tsx:118-124`、`server/packages/server/src/audit/routes.ts:299-358`；新：`Server-V2/backend/reactor/desktopaudit/admin.go:14-38`、`Server-V2/backend/internal/audit/service.go:88-89` |
| C4 额度预警 | `/admin/quota-alerts`；规则+已触发事件+确认；额度变更即时复评 | V2 Reactor `quotaalert` 模块注册规则/事件/确认，且有后台评估 | 非缺口 | 旧：`server/packages/server/src/metering/quota-routes.ts:191-323`；新：`Server-V2/backend/reactor/quotaalert/admin.go:14-19`、`Server-V2/backend/reactor/quotaalert/agent.go:12` |
| C5 软件更新 | 管理端发版/上传/启停/灰度，公开 manifest/文件/已发布/changelog，公开 `/download` HTML 页 | V2 管理端与公开 API 已移植；只有 API，没有旧 `/download` 页面路由 | P2（仅下载页） | 旧：`server/packages/server/src/updates/routes.ts:144-263`、`server/packages/server/src/updates/routes.ts:307-487`；新：`Server-V2/backend/reactor/updates/service.go:78-91` |

### 2.4 知识库 / datasets

| ID | 旧版入口与行为 | V2 现状 | 级别 | 证据 |
| --- | --- | --- | --- | --- |
| D1 知识库核心 CRUD/文档/检索 | 数据集 CRUD、文本/文件入库、切片向量化、检索、标签、成员、发布、会话、存储用量 | V2 KB 有资源 CRUD、文档 CRUD/move/delete、restudy、标签、检索、AnyDoc 导入、读写授权；核心能力等价 | 非缺口（路径/模型不同） | 旧：`server/packages/server/src/datasets/routes.ts:223-350`、`server/packages/server/src/datasets/routes.ts:351-467`、`server/packages/server/src/datasets/routes.ts:936`；新：`Server-V2/backend/internal/kb/agent.go:15-40`、`Server-V2/backend/internal/kb/admin.go:17-208`、`Server-V2/backend/internal/kb/grants.go:13-24` |
| D2 数据集广场/审核/申请 | `/v1/kb/datasets/:id/publish`、`/unpublish`、`square/review`、`apply`、`applications/:id/approve`、`/reject`、`leave`；管理员审核与用户加入申请 | V2 只有资源授权（只读/读写）与管理员开关，没有公开广场、发布审核、加入申请工作流 | P1 | 旧：`server/packages/server/src/datasets/routes.ts:708-777`、`server/packages/server/src/datasets/routes.ts:480-515`；新：`Server-V2/backend/internal/kb/grants.go:13-24`、`Server-V2/backend/internal/kb/agent.go:15-40`、`Server-V2/web/src/pages/admin/kb-page.tsx:104-118` |
| D3 数据集成员/会话/存储 | 数据集成员角色 CRUD、成员变更；按数据集聊天、会话列表/消息；用户存储用量；文档批量复制/移动/批量标签 | V2 用 KB grants 承接基础读写成员；有文档 move/delete/restudy 和资源标签，但没有数据集聊天/会话、存储用量接口，也没有旧式广场成员/申请体验 | P2（部分等价） | 旧：`server/packages/server/src/datasets/routes.ts:480-515`、`server/packages/server/src/datasets/routes.ts:598-649`、`server/packages/server/src/datasets/routes.ts:795-817`、`server/packages/server/src/datasets/routes.ts:932`；新：`Server-V2/backend/internal/kb/agent.go:152-240`、`Server-V2/backend/internal/kb/grants.go:13-24` |
| D4 旧 `/datasets` 管理台入口 | 旧管理台除 `/kb` 外还直接挂了 `/datasets` 列表与 `/datasets/:id` 详情（成员/聊天） | V2 Web 只有 `/resources/kb` 列表、文档详情和权限编辑；没有 `/datasets` 路由 | P1（由 D2/D3 决定） | 旧：`server/packages/admin/src/layouts/console.tsx:204-209`；新：`Server-V2/web/src/lib/routes.ts:5-43`、`Server-V2/web/src/App.tsx:284-299` |

### 2.5 技能与专家/Agent

| ID | 旧版入口与行为 | V2 现状 | 级别 | 证据 |
| --- | --- | --- | --- | --- |
| E1 技能/专家用户态与套件 | `/me/skills*`、`/me/agents*`、`/me/bundles*` 安装/卸载/启停/收藏/使用；管理员套件 CRUD | V2 Reactor `skillmarket` 已实现技能/专家 state、安装/卸载/收藏/启停/使用、套件 CRUD/安装；API 从 name 改为 id | 非缺口（wire 变化） | 旧：`server/packages/server/src/skills/routes.ts:433-660`、`server/packages/server/src/agents/routes.ts:447-528`；新：`Server-V2/backend/reactor/skillmarket/admin.go:13-18`、`Server-V2/backend/reactor/skillmarket/agent.go:10-34`、`Server-V2/backend/cmd/server/main.go:89` |
| E2 技能市场策展/自动安装 | 管理员可设 icon、category、author、featured、weight、autoInstall、version；分类字典可维护 | V2 skill 只有包、名称/描述、tags、enabled、grants；`featured` 实际是用户收藏（favorited），不是管理员策展；没有 autoInstall/weight/category 语义 | P2 | 旧：`server/packages/admin/src/pages/Skills.tsx:37-55`、`server/packages/admin/src/pages/Skills.tsx:169-190`、`server/packages/server/src/skills/routes.ts:135-416`；新：`Server-V2/backend/internal/skill/service.go:30`、`Server-V2/backend/reactor/skillmarket/postgres.go:88-92` |
| E3 Agent/专家核心 | 管理员 Agent CRUD、分类/标签字典、用户市场列表/安装/收藏/使用；Agent 带 model、persona、skills、preset | V2 `experts` 提供 Prompt + 规则/技能/知识库/连接器 + 授权 + 头像；专家用户态由 `skillmarket` 补；核心“可创建、可分享、可使用”已覆盖 | 非缺口（部分字段缺失见 E4） | 旧：`server/packages/server/src/agents/routes.ts:143-332`、`server/packages/server/src/agents/routes.ts:327-459`、`server/packages/server/src/agents/routes.ts:447-528`；新：`Server-V2/backend/internal/expert/service.go:34`、`Server-V2/backend/internal/expert/service.go:126-140`、`Server-V2/backend/reactor/skillmarket/agent.go:23-30` |
| E4 Agent 预设与市场元数据 | Agent 可绑定 provider/model、sessionType、policyMode、thinkingLevel、starters；官方/作者/分类/标签/发布状态 | V2 expert 编辑页/服务只有 name/description/prompt/tags/connectors/KB/tools/rules/skills/authorization/enabled；manifest 也不带默认模型、sessionType、policyMode、thinkingLevel、starters，市场官方/作者/分类/发布状态未一一对应 | P1（预设缺失）/P2（市场元数据） | 旧：`server/packages/admin/src/pages/Agents.tsx:51-76`、`server/packages/admin/src/pages/Agents.tsx:197-219`；新：`Server-V2/backend/internal/expert/service.go:30-34`、`Server-V2/backend/internal/agentconfig/resources.go:394`、`Server-V2/web/src/pages/admin/experts-page.tsx:98-133` |

### 2.6 MCP、反馈、其他

| ID | 旧版入口与行为 | V2 现状 | 级别 | 证据 |
| --- | --- | --- | --- | --- |
| F1 托管 MCP 注册/凭据/探测/同步 | `/admin/mcp/servers` CRUD、shared headers、探测、快照同步；用户经 relay 调用 | V2 connectors 管理有 CRUD、集中/独立凭据、OAuth、工具发现、测试、工具启停/积分；基础能力等价且更完整 | 非缺口（设计替代） | 旧：`server/packages/server/src/mcp/routes.ts:111-303`；新：`Server-V2/backend/internal/mcp/service.go:57-76`、`Server-V2/backend/internal/mcp/service.go:282-305`、`Server-V2/web/src/pages/admin/tools-page.tsx:262-266` |
| F2 MCP 三档策略/managedMcp/relay | 逐工具 `allow/ask/block`，随 `/desktop/policy.managedMcp` 下发；`/desktop/mcp/relay-token` 和 `/desktop/mcp-relay/:id` JSON-RPC/SSE relay | V2 工具页只有 `enabled` 与 `pointsPerCall`；`desktop/policy` 不含 `managedMcp`，也没有旧 relay-token/桌面 relay 路由；connector gateway 走 `/mcp/connectors/{id}` 另一套客户端契约 | P1（旧桌面治理兼容） | 旧：`server/packages/server/src/mcp/catalog.ts:29-46`、`server/packages/server/src/mcp/routes.ts:271-290`、`server/packages/server/src/mcp/routes.ts:307-381`、`server/packages/server/src/audit/routes.ts:371-395`；新：`Server-V2/backend/reactor/desktoppolicy/policy.go:46-52`、`Server-V2/backend/reactor/desktoppolicy/agent.go:21-56`、`Server-V2/web/src/pages/admin/tools-page.tsx:717-735` |
| F3 反馈工单消息线程 | 双向消息、未读、事件流、管理员回复/状态 | V2 上游 feedback + Reactor `feedbackthread` 已补齐消息线程；管理员可回复 | 非缺口（消息线程本身） | 旧：`server/packages/server/src/feedback/routes.ts:562-725`；新：`Server-V2/backend/reactor/feedbackthread/admin.go:12-13`、`Server-V2/backend/reactor/feedbackthread/agent.go:12-13`、`Server-V2/backend/cmd/server/main.go:90` |
| F4 反馈工单字段/状态 | 9 个中文状态、bug/usage/feature/performance、P1/P2/P3、module/contact/environment/device_mid/assignee/unread/events；工单附件支持 log/image/other | V2 只有 `category`、`content`、`rating`、`platform`、`client_version`、5 个 state（uploading/new/resolved/ignored/failed），管理员只能 patch new/resolved/ignored；分类枚举也变成 bug/feature/experience/other；附件仅 png/jpeg/webp 图片 | P1（字段/流转）/P2（附件类型） | 旧：`server/packages/server/src/feedback/routes.ts:60-77`、`server/packages/server/src/feedback/schema.ts:23-53`、`server/packages/server/src/feedback/schema.ts:105-125`；新：`Server-V2/backend/internal/feedback/feedback.go:24-39`、`Server-V2/backend/internal/feedback/admin.go:22-27`、`Server-V2/backend/migrations/000009_feedbacks.up.sql:4-10` |
| F5 反馈匿名/设备提交 | 公开 `POST /api/v1/feedback/ticket`，不强制 Bearer；有令牌则填报告人，否则按匿名+X-Device-Mid | V2 `POST /api/v1/feedback` 位于 `RequireAgent` 之后，必须登录；没有旧公开提交面 | P2（若产品仍要求未登录提交；否则属有意收紧） | 旧：`server/packages/server/src/feedback/routes.ts:1-18`、`server/packages/server/src/feedback/routes.ts:253-279`；新：`Server-V2/backend/internal/feedback/agent.go:50-51`、`Server-V2/backend/internal/app/app.go:368-369` |
| F6 旧版公开下载页 | `GET /download` 返回安装包下载页，另有 published/changelog API | V2 只保留 `/api/v1/releases/electron/manifest`、files、published、changelog；无 `/download` 页面 | P2 | 旧：`server/packages/server/src/updates/routes.ts:236-263`；新：`Server-V2/backend/reactor/updates/service.go:88-91` |

### 2.7 管理台菜单/页面映射

| 旧菜单/页面 | V2 入口 | 判断 | 证据 |
| --- | --- | --- | --- |
| overview | `/admin/statistics/overview` + 多统计页 | 等价替代，内容重组 | 旧：`server/packages/admin/src/menu.tsx:74`；新：`Server-V2/web/src/components/app-sidebar.tsx:48-71`、`Server-V2/web/src/lib/routes.ts:10-18` |
| platform-ops | `/admin/statistics/platform` | 等价替代（新增 models/users 明细） | 旧：`server/packages/admin/src/menu.tsx:78-85`；新：`Server-V2/web/src/components/app-sidebar.tsx:56-59`、`Server-V2/web/src/lib/routes.ts:11`、`Server-V2/web/src/App.tsx:154-155` |
| org-users | `/admin/settings/members` 组树+用户表 | 等价替代 | 旧：`server/packages/admin/src/menu.tsx:94`；新：`Server-V2/web/src/components/app-sidebar.tsx:186-189`、`Server-V2/web/src/pages/admin/members-and-groups-page.tsx:145-202` |
| roles | `/admin/settings/roles` | 页面已补齐；矩阵编辑的实际路由 enforcement 见 A3 | 旧：`server/packages/admin/src/menu.tsx:95`、`server/packages/admin/src/pages/Roles.tsx:75-116`；新：`Server-V2/web/src/components/app-sidebar.tsx:234-237`、`Server-V2/web/src/lib/routes.ts:45`、`Server-V2/web/src/App.tsx:289-295` |
| interface-mode | `/admin/governance/interface-mode` | 等价替代 | 旧：`server/packages/admin/src/menu.tsx:97-104`；新：`Server-V2/web/src/components/app-sidebar.tsx:173-176`、`Server-V2/web/src/lib/routes.ts:30` |
| providers | `/admin/resources/models`（供应商收敛进模型） | 部分等价，独立供应商/板块实体没有；模型能力覆盖 | 旧：`server/packages/admin/src/menu.tsx:113-120`；新：`Server-V2/web/src/components/app-sidebar.tsx:94-97`、`Server-V2/web/src/pages/admin/models-page.tsx:376-380` |
| usage | 无菜单/路由；账单页只提供流水/额度 | 缺口，见 A5 | 旧：`server/packages/admin/src/menu.tsx:121-128`、`server/packages/admin/src/pages/Usage.tsx:1-3`；新：`Server-V2/web/src/lib/routes.ts:31-32`、`Server-V2/web/src/pages/admin/billing-settings-page.tsx:216-249` |
| kb / 旧 datasets | `/admin/resources/kb` 列表/文档/权限；无广场/会话 | 核心等价，协作缺口见 D2-D4 | 旧：`server/packages/admin/src/menu.tsx:134-141`、`server/packages/admin/src/layouts/console.tsx:204-209`；新：`Server-V2/web/src/components/app-sidebar.tsx:99-102`、`Server-V2/web/src/pages/admin/kb-page.tsx:104-118` |
| terms / rule-libraries / standards | 三个治理页 | 等价替代 | 旧：`server/packages/admin/src/menu.tsx:145-147`；新：`Server-V2/web/src/components/app-sidebar.tsx:161-176`、`Server-V2/web/src/lib/routes.ts:27-30` |
| skills / skill-bundles | `/resources/skills`、`/resources/skill-bundles` | 等价替代；策展/autoInstall 差异见 E2 | 旧：`server/packages/admin/src/menu.tsx:148-163`；新：`Server-V2/web/src/components/app-sidebar.tsx:103-113`、`Server-V2/web/src/lib/routes.ts:21-22` |
| agents | `/resources/experts` | 部分等价，见 E4 | 旧：`server/packages/admin/src/menu.tsx:164-171`、`server/packages/admin/src/pages/Agents.tsx:2`；新：`Server-V2/web/src/components/app-sidebar.tsx:114-117`、`Server-V2/web/src/pages/admin/experts-page.tsx:98-133` |
| mcp | `/resources/tools`（connectors） | 部分等价，策略差异见 F2 | 旧：`server/packages/admin/src/menu.tsx:180-189`；新：`Server-V2/web/src/components/app-sidebar.tsx:118-121`、`Server-V2/web/src/pages/admin/tools-page.tsx:262-266` |
| apps | 无路由；旧版本身是 `Planned` | 非缺口 | 旧：`server/packages/admin/src/menu.tsx:190-207`、`server/packages/admin/src/pages/planned.tsx:20`；新：`Server-V2/web/src/lib/routes.ts:5-43` |
| synclogs | `/admin/system/sync-logs` | 等价替代 | 旧：`server/packages/admin/src/menu.tsx:213`；新：`Server-V2/web/src/components/app-sidebar.tsx:210-213`、`Server-V2/web/src/lib/routes.ts:39` |
| updates | `/admin/system/software-updates` + 公开 API | 管理面等价，公开下载页缺口见 F6 | 旧：`server/packages/admin/src/menu.tsx:214-221`；新：`Server-V2/web/src/components/app-sidebar.tsx:214-217`、`Server-V2/web/src/lib/routes.ts:40` |
| feedback | `/admin/settings/feedback` | 消息线程等价，字段/流转见 F4-F5 | 旧：`server/packages/admin/src/menu.tsx:222-230`；新：`Server-V2/web/src/components/app-sidebar.tsx:190-193`、`Server-V2/web/src/lib/routes.ts:34` |
| audit | `/admin/system/desktop-audit` + 操作日志 | 部分等价，见 C3 | 旧：`server/packages/admin/src/menu.tsx:231-238`；新：`Server-V2/web/src/components/app-sidebar.tsx:219-225`、`Server-V2/web/src/lib/routes.ts:42` |
| account | 用户菜单/账号设置弹窗 | 等价替代，字段差异见 A4 | 旧：`server/packages/admin/src/menu.tsx:239`；新：`Server-V2/web/src/components/nav-user.tsx:90-110`、`Server-V2/web/src/components/account-settings-dialog.tsx:116-123` |

## 3. 非缺口项及原因

- **旧版“第三方应用”**：`apps` 是 `Planned` 占位，没有真实路由/数据/页面，不能计入旧版已实现功能。证据：`server/packages/admin/src/menu.tsx:190-207`、`server/packages/admin/src/pages/planned.tsx:20`。
- **旧版“工具管理”**：菜单中已明确标注移除，工具治理归 MCP 服务；V2 `tools` 页以 connectors 承接。证据：`server/packages/admin/src/menu.tsx:172-174`、V2 `Server-V2/web/src/components/app-sidebar.tsx:118-121`。
- **旧版 `/kb-preview`、`/users`、`/models` 入口**：`/kb-preview` 是临时视觉验收页，`/users`、`/models` 是合并页后的旧书签重定向，不是独立产品功能。证据：`server/packages/admin/src/layouts/console.tsx:198-213`。
- **独立供应商/密钥页**：旧版曾拆 `ai_providers` + `secrets`；V2 将 base URL、协议、API Key 收敛到 model 资源，并保留发现/探测。不是功能缺失，而是数据模型变化；证据：旧 `server/packages/server/src/gateway/admin-routes.ts:438-571`、`server/packages/server/src/gateway/admin-routes.ts:1241-1621`；新 `Server-V2/backend/internal/model/admin.go:18-55`。
- **独立部门树 / `platform_admin/dept_head/user` 三级角色**：V2 用 groups + group supervisors + admin/group_admin/user 承接；这是迁移方案明确的设计替代，不按“旧接口没有”判缺口。证据：`docs/未完成/未完成-服务端替换-MonkeyAI-方案-v1.md:123-125`、`Server-V2/backend/internal/app/app.go:332-352`。
- **JWT/gateway-token 改 OAuth + API Key**：旧 `/auth/gateway-token` 删除，新客户端用 `/api/v1/api-keys`；属于目标架构，不是功能回退。证据：`docs/未完成/未完成-服务端替换-MonkeyAI-方案-v1.md:168-182`、`Server-V2/backend/internal/apikey/agent.go:20-28`。
- **旧 `/me/skills`、`/me/agents` 的 name 路由改 id**：V2 用户态/安装/收藏/启停/套件能力已在 `skillmarket` 覆盖，只有 wire 形状改变；旧客户端需要迁移客户端而非补同名服务端接口。证据：旧 `server/packages/server/src/skills/routes.ts:433-660`；新 `Server-V2/backend/reactor/skillmarket/agent.go:10-34`。
- **反馈消息线程**：V2 `feedbackthread` 已补用户/管理员消息，消息属于已覆盖项；未覆盖的是旧工单元数据/状态和匿名提交，见 F4-F5。证据：旧 `server/packages/server/src/feedback/routes.ts:562-725`；新 `Server-V2/backend/reactor/feedbackthread/admin.go:12-13`、`Server-V2/backend/reactor/feedbackthread/agent.go:12-13`。
- **PlatformOps 双平台页**：V2 已新增 `/admin/statistics/platform`，后端 `/metrics/platform/*` 与旧版 overview/series/heatmap/presence/sessions 对齐，并增加 models/users 明细；当前只剩真实数据/空态/未打标浏览器验收。证据：`Server-V2/web/src/lib/routes.ts:11`、`Server-V2/web/src/App.tsx:154-155`、`Server-V2/backend/reactor/platformops/admin.go:12-20`。
- **角色权限矩阵页面**：V2 已新增 `/admin/settings/roles` 与固定三角色矩阵；旧版矩阵本身是可视化，V2 额外允许编辑。缺口不在“没有页面”，而在运行时 enforcement 与动态扫描语义，见 A3。证据：`Server-V2/web/src/lib/routes.ts:45`、`Server-V2/web/src/App.tsx:289-295`、`Server-V2/web/src/pages/admin/role-permissions-page.tsx:252-389`、`Server-V2/backend/reactor/rolepermissions/admin.go:12-15`。
- **软件更新 API/管理面**：V2 已有发版 CRUD、上传、manifest、文件 Range、published/changelog；缺的只有公开下载 HTML 页面（F6）。
- **标准 Excel、LDAP 同步日志、额度预警、桌面策略/审计**：旧能力已在 V2 扩展模块/页面中覆盖；本轮不重复列入剩余清单。证据：`Server-V2/backend/cmd/server/main.go:80-91`、`Server-V2/backend/reactor/standards/service.go:32-49`、`Server-V2/backend/reactor/ldap/service.go:217-285`、`Server-V2/backend/reactor/desktoppolicy/admin.go:31-32`、`Server-V2/backend/reactor/desktopaudit/admin.go:14-38`。

## 4. 剩余实施清单（按可独立验收排序）

### 批次 1：P0 网关 embeddings 执行链路（先于旧知识库切流）

- 在 V2 网关增加真实 `/v1/embeddings` 执行路径，或明确保留旧 gateway 只服务该端点；不能把 gatewaycompat 的 501 当交付。
- 需要同时处理：OpenAI 兼容批量 `input`、模型可见性、API Key scope、上游协议、usage/计费、流式/非流式错误语义、请求/响应上限。
- 验收：旧知识库 embedder 对 `/v1/embeddings` 返回真实向量；未授权/不可见模型返回 401/403/404；上游失败不伪造 200；有 usage/账单记录；旧 KB health 不再显示向量降级。
- 证据起点：旧 `server/packages/server/src/gateway/proxy.ts:505-543`；V2 `Server-V2/backend/reactor/gatewaycompat/service.go:58-61`、`Server-V2/backend/internal/model/embedding_api.go:16-51`。

### 批次 2：P1 网关兼容与模型路由

- 补 `/v1/rerank` 的真实执行能力，或在旧 KB 配置里明确移除 rerank 开关并给出迁移提示；不能只返回 501 后让旧界面继续显示“已启用”。
- 补跨协议转换与 429/5xx failover（至少 OpenAI chat ↔ Anthropic messages），保证旧 provider 配置切到 V2 后不需要全部重配。
- 恢复旧 `/v1/models` 的 direct 分流字段，或让新客户端显式改用 V2 的 API Key/网关模型目录；不要把 `direct_api_key` 悄悄丢掉后让旧客户端误走服务器出口。
- 验收：三种协议互转用例；上游 429/5xx 切换用例；direct 模型清单字段快照；旧模型目录页面不更名/不丢能力字段。
- 证据起点：旧 `server/packages/server/src/gateway/protocol-convert.ts:371-386`、`server/packages/server/src/gateway/proxy.ts:309-334`、`server/packages/server/src/gateway/proxy.ts:646-655`；V2 `Server-V2/backend/internal/proxy/proxy.go:257-260`、`Server-V2/backend/internal/model/model.go:232-255`。

### 批次 3：P1 知识库协作与数据集工作流

- 决策并实现“数据集广场”能力：发布/下架、管理员审核、用户加入申请、成员角色/退出；若产品决定不做，需删除旧管理台入口和旧客户端入口，避免留下不可用的 UI。
- 补数据集会话/聊天与存储用量接口，或明确把该能力收口到客户端 My Space/通用会话；`/datasets/:id` 旧的聊天/成员路由是实际注册功能，不能用“未在 menu 中”忽略。
- 验收：普通用户可发布/申请/退出；管理员可审核/驳回；成员读写权限与 V2 grants 不出现双写；数据集详情无 404；存储统计与对象存储一致。
- 证据起点：旧 `server/packages/server/src/datasets/routes.ts:480-515`、`server/packages/server/src/datasets/routes.ts:708-777`、`server/packages/server/src/datasets/routes.ts:795-817`、`server/packages/server/src/datasets/routes.ts:932`；V2 `Server-V2/backend/internal/kb/grants.go:13-24`、`Server-V2/backend/internal/kb/agent.go:15-40`。

### 批次 4：P1 Agent 预设与 P2 技能市场语义

- 为 V2 expert 增加旧 Agent 预设字段：默认 provider/model、sessionType、policyMode、thinkingLevel、starters；在 admin 编辑页、manifest、Agent catalog 中一致传递。
- 决定旧 `official/author/published/category` 是映射到通用 tags/grants，还是增加市场字段；不能只保留提示词和资源引用。
- 技能市场补管理员策展字段（featured/weight/autoInstall/icon/category/author/version）或明确废弃并清理旧 UI；V2 当前 `featured` 是用户收藏，不等价于旧“后台推荐”。
- 验收：创建带默认模型的专家，客户端新建会话自动采用；manifest 字段快照；featured/autoInstall 行为测试；迁移旧技能元数据。
- 证据起点：旧 `server/packages/admin/src/pages/Agents.tsx:51-76`、`server/packages/admin/src/pages/Agents.tsx:197-219`、`server/packages/admin/src/pages/Skills.tsx:37-55`；V2 `Server-V2/backend/internal/expert/service.go:30-34`、`Server-V2/backend/internal/agentconfig/resources.go:394`、`Server-V2/backend/reactor/skillmarket/postgres.go:88-92`。

### 批次 5：P2 管理面治理验收与 Usage 报表

- `rolepermissions`：若保留可编辑矩阵，则把 `RequirePermission` 接到真实管理路由并补“扫描当前路由”或明确静态目录；若不保留编辑，则删除写接口，退化为只读矩阵，避免“可修改但不生效”。
- `platformops`：按旧 `PlatformOps` 的 overview/series/heatmap/presence/sessions 做真实空库、未打标、近似在线和会话筛选验收；同时把 sidebar/路由权限收敛到 admin，避免 group_admin 看到入口后收到 403。当前代码已注册，剩余是行为/权限验证而非新建模块。
- 执行 `000074`（角色权限表）与 `000075`（平台运营索引）；两个模块已进入 `cmd/server/main.go`，但 `Server-V2/REACTOR-PATCHES.md` 尚未看到对应的核心补丁登记，交付前应补齐或说明不适用。
- 把旧 Usage 报表补成独立页面或明确由统计页替代：至少覆盖部门/模型/用户/日期四种 groupBy、阈值告警、CSV/筛选；不要只留账单流水。
- 验收：角色矩阵与后端目录一致，修改后权限实际生效或明确只读；PlatformOps 空态/异常态/未打标口径明确；Usage 报表总数/分组/告警与账本一致。
- 证据起点：旧 `server/packages/admin/src/pages/Roles.tsx:75-116`、`server/packages/admin/src/pages/PlatformOps.tsx:50-61`、`server/packages/admin/src/pages/Usage.tsx:52-65`；新 `Server-V2/backend/reactor/rolepermissions/admin.go:12-15`、`Server-V2/backend/reactor/platformops/admin.go:12-20`、`Server-V2/backend/cmd/server/main.go:95-96`、`Server-V2/web/src/pages/admin/role-permissions-page.tsx:252-389`、`Server-V2/web/src/pages/admin/platform-ops-page.tsx:129-220`。

### 批次 6：P1/P2 MCP、反馈、审计、更新与账户细节

- MCP：补 `desktop/policy.managedMcp`、逐工具 `allow/ask/block`、relay-token/relay 数据面，或明确新客户端改走 connectors 并删除旧字段；不能同时保留“旧 UI 有策略、V2 policy 无策略”的半迁移状态。
- 反馈：对齐旧工单字段/状态/流转，或明确 V2 简化模型并迁移旧历史；补匿名/设备提交的兼容端点（若产品仍保留未登录上报）。
- 审计：为桌面审计补旧统计卡/部门负责人范围，或明确只保留管理员全量并调整旧页面权限。
- 更新/账户：补公开 `/download` 页；账户页补部门/数据范围/最近同步展示，或明确由账号设置弹窗替代；补新建/重置后的首次强制改密（或在 V2 明确取消该安全策略并同步客户端文案）。
- 验收：MCP 三档策略下发与拒绝/询问行为；旧反馈 wire 或迁移脚本；dept_head 审计权限；`/download` 可打开且只列已发布产物；新建/重置账号首次登录必须改密或明确取消；账户字段无回归。
- 证据起点：旧 `server/packages/server/src/audit/routes.ts:371-395`、旧 `server/packages/server/src/feedback/routes.ts:1-18`、旧 `server/packages/server/src/feedback/schema.ts:23-53`、旧 `server/packages/server/src/updates/routes.ts:236-263`；新 `Server-V2/backend/reactor/desktoppolicy/policy.go:46-52`、`Server-V2/backend/internal/feedback/feedback.go:24-39`、`Server-V2/backend/reactor/desktopaudit/admin.go:14-38`、`Server-V2/backend/reactor/updates/service.go:88-91`、`Server-V2/backend/internal/identity/admin.go:192-234`。

### 批次 7：P2 模型管理便利性

- 补旧模型批量导入/批量 patch；如果 V2 认为发现+逐条创建足够，需在管理台移除旧“批量导入”文案并在迁移文档里明确不做。
- 验收：批量导入幂等、冲突提示、权限/能力/价格字段与逐条创建一致；批量 patch 不覆盖未提交字段。
- 证据起点：旧 `server/packages/server/src/gateway/admin-routes.ts:1467`、`server/packages/server/src/gateway/admin-routes.ts:1752`；V2 `Server-V2/backend/internal/model/admin.go:18-55`。

## 5. 证据与复核边界

- 本表只统计 `Server-V2/web/src/App.tsx:145-303` 与 `Server-V2/web/src/lib/routes.ts:5-45` 实际挂载的页面；角色权限与平台运营在本次盘点后期已经接入，但仍需以真实浏览器/数据库验收确认。
- V2 当前 `gatewaycompat` 已注册 `/v1/models`，但 `embeddings/rerank` 明确返回 501；这是有意的“失败可见”，不是功能完成：`Server-V2/backend/reactor/gatewaycompat/service.go:1-5`、`Server-V2/backend/reactor/gatewaycompat/service.go:58-61`、`Server-V2/backend/reactor/gatewaycompat/service.go:95-100`。
- 未启动服务，因此没有运行时 HTTP 证据；路由存在性来自源码注册，页面存在性来自 SPA 路由与菜单。若后续出现并行改动，以最终 `cmd/server/main.go`、`App.tsx`、`routes.ts`、`app-sidebar.tsx` 和对应模块路由测试为准。

## 6. 2026-11-28 后续补齐记录

本节覆盖上文盘点快照之后的并行交付；前文保留为缺口发现时的证据，不再代表最终状态。

| 能力 | 最终状态 | 证据 |
| --- | --- | --- |
| `/v1/embeddings` | 已补真实 OpenAI 兼容批量执行、鉴权、可见性、计费/用量、入口分流 | `internal/proxy/embeddings.go`、`REACTOR-PATCHES.md` #19 |
| `/v1/rerank` | 已补真实 `kind=rerank` / `cohere_rerank` 模型、执行、探测、计费、入口分流 | `internal/proxy/rerank.go`、`REACTOR-PATCHES.md` #26 |
| 知识库广场/审核/申请/成员 | 已补 `reactor/kbcollab` + 管理台协作页；权限只写 `resource_access_grants` | `000077/000078`、`REACTOR-PATCHES.md` #27 |
| 反馈 9 态/匿名/附件/事件/旧历史 | 已补兼容 API、历史回填、公开提交、旧管理路由；管理台反馈页已迁到新 tickets API | `000079/000080`、`REACTOR-PATCHES.md` #23、`feedback-page.tsx` |
| 首次登录强制改密 | 已补 `must_change_password` 状态、新建/重置标记、浏览器/Agent 门禁和改密页 | `000081`、`REACTOR-PATCHES.md` #21 |
| Agent 预设/市场元数据 | 已补默认模型、sessionType、policyMode、thinkingLevel、starters、官方/作者/分类/上架；技能策展与用户收藏分离 | `000082/000083`、`REACTOR-PATCHES.md` #24 |
| MCP 三档策略/managedMcp | 已补 allow/ask/block、目录/调用执行、desktop policy 下发和管理台编辑；旧 JWT/SSE relay 未实现，新桌面走 connectors gateway | `000084`、`REACTOR-PATCHES.md` #25 |
| Usage 组合报表 | 已补 group/model/user/date、日期/搜索/平台筛选、分页/CSV 和管理台页 | `REACTOR-PATCHES.md` #28 |
| 模型批量导入/批量修改 | 已补逐条结果、部分失败、幂等键、批量 patch 和管理台入口 | `000088`、`REACTOR-PATCHES.md` #29 |
| 公开下载页 | 已补 `/download`，只列已发布且有产物的 release | `reactor/updates/download.go`、`REACTOR-PATCHES.md` #23 |
| 角色权限矩阵/双平台运营 | 已补固定三角色矩阵、Agent 有效权限、平台运营聚合、管理台页面 | `000074/000075`、`REACTOR-PATCHES.md` #20 |
| 角色权限运行时执法 | 管理面按权限目录 Method/Path 校验矩阵；未登记扩展路由保留原中间件语义 | `reactor/rolepermissions/routes_middleware.go`、`REACTOR-PATCHES.md` #33 |
| 专家安装后启停 | `user_expert_state.enabled` 与 `PUT/DELETE /api/v1/experts/{id}/enabled`，安装默认启用 | `000091`、`REACTOR-PATCHES.md` #32 |
| 技能默认安装/卸载记忆 | `dismissed_at` + 目录 `state.dismissed`；autoInstall 幂等安装，卸载后不装回 | `000092`、`REACTOR-PATCHES.md` #34 |
| 网关跨协议转换 | OpenAI chat ↔ Anthropic 请求/非流式/SSE 双向转换；openai_responses 保持原生路径 | `internal/proxy/convert*.go`、`REACTOR-PATCHES.md` #31 |
| 桌面端 Server-V2 装配 | 默认 OAuth + API Key，资源/知识/反馈同步接 V2；显式 `legacy` 才回退 | `packages/services/src/node.ts`、P5 方案 §9.1/§11 |
| 桌面托管 MCP | `mcp:invoke` Key + `/mcp/connectors/{id}` 注入；登出撤销 | `serverV2ManagedMcp.ts`、P5 方案 §9.1/§11 |
| 模型 Key 401 恢复 | CLI 收到 401 后标记 `model-auth-rejected`，Host 轮换企业 Key 并重试一次 | `account-request-retry.ts`、`zcodeAgentService.ts` |
| 桌面审计统计卡 | `GET /api/admin/v1/desktop-audit?stats=1` 返回动作/结果/用户三组 Top 50 聚合，管理台审计页显示统计卡 | `reactor/desktopaudit/{admin,postgres}.go`、`desktop-audit-page.tsx` |
| 账户来源/分组/最近同步 | `/api/auth/v1/profile` 下发 `groups`、`auth_source`、`last_sync_at`；账号设置弹窗展示角色、分组、最近登录、账号来源与 LDAP 最近同步 | `internal/identity/profile.go`、`account-settings-dialog.tsx` |
| 知识库存储用量 | `GET /api/v1/kb/storage` 按本人创建的知识库聚合文档数与字节数，`quotaBytes` 与旧版一致为 null | `internal/kb/agent.go` |
| 知识库文档标签 | 文档 `tags text[]`（迁移 000093）；单文档覆盖、批量追加、库内标签列表；管理台详情页可编辑并在列表展示 | `internal/kb/tags.go`、`kb-detail-page.tsx` |
| 知识库跨库复制 | `POST /kb/{id}/documents/copy` 递归复制文件夹子树与标签，复制件重新排队学习；管理台批量栏可复制到目标库 | `internal/kb/copy.go` |
| 知识库 RAG 对话 | 迁移 000094 新增会话/消息表；`/kb/{id}/conversations`（列表/详情/删除）与 `/conversations/ask`；检索命中片段注入系统提示，答案与 token 用量落库；管理台独立对话页 | `internal/kb/conversation.go`、`internal/app/kbchat.go`、`kb-chat-page.tsx` |

仍待后续：

- 跨协议请求/回执转换与显式 fallback 链已完成；旧 `/v1/models` direct 直连字段未恢复，新客户端走 API Key 网关。
- 旧 MCP JWT/SSE relay 数据面不兼容；新桌面已走 `/mcp/connectors/{id}`，旧 relay 不恢复。
- 角色权限矩阵已接入管理路由运行时执法；核心 `users.role` 仍负责角色范围（admin/group_admin/user）。
- 桌面审计已按分组负责人范围读取并补统计卡；账户来源/最近同步已展示。
- 知识库存储/标签/复制/对话已补齐；知识库对话为非流式一次返回，旧版 UI Message 流式协议未复刻。
- 剩余展示型 P2 仅为旧版部门树形态差异（V2 以分组替代）。

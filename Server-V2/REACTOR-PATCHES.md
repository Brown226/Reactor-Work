# Reactor 对上游核心文件的补丁登记

原则：**能不改正本就不改正本**。优先用 `extension.Module`、`server.Run`、`MemberWriters`、
`AdminRegistrar` 等扩展缝；必须改核心文件时在此登记，说明原因、影响面和回归方式。

状态图例：`planned`（仅设计） / `applied`（已改） / `upstreamed`（已反馈上游） / `obsolete`（不再需要）。

| # | 文件 | 改动 | 原因 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | `backend/cmd/server/main.go`、`backend/reactor/member/writer.go` | `cmd/server` 改用 `app.NewWithMembers` 注入 `reactormember.NewWriters`；新增 `UserWriter` / `GroupWriter` 的 SQL 实现（初始管理员、用户 CRUD、邮箱注册、OAuth 身份、分组增删/移动） | 空库无法创建初始管理员，管理台创建用户/分组返回 `member_writer_unavailable` | applied |
| 2 | `backend/internal/config/config.go`、`backend/internal/identity/password.go`、`backend/internal/identity/service.go`、`backend/reactor/ldap/*`、`backend/migrations/000063_reactor_ldap.*` | 增加 LDAP/AD 登录回退、`users.auth_source/login_name`、组织同步、同步日志与管理 API；本地密码仍优先 | 保留现有域账号，避免 807 个本地账号全部重置 | applied |
| 3 | `backend/internal/proxy/proxy.go`、`backend/internal/app/execution.go` | User-Agent 门禁改为 `MONKEYAI_GATEWAY_USER_AGENTS` 允许列表，默认 `ohmyagent,Reactor,ZCode,zcode`；保持大小写敏感匹配 | 当前非 ohmyagent 客户端一律 401，Reactor 无法走模型网关 | applied |
| 4 | `backend/internal/secret/*`、`backend/internal/model/postgres.go`、`backend/internal/app/app.go` | 模型 `api_key` 落库 AES-256-GCM 信封加密（`enc:v1:`），启动时迁移旧明文；读取时解密 | 上游明文落库，低于 Reactor 现有安全基线 | applied（仅模型密钥；MCP 凭据待接） |
| 5 | `backend/internal/identity/service.go` | 可选：注册 `reactor-desktop` OAuth client（loopback redirect）；若复用 `monkeyai-desktop` 的 `http://127.0.0.1:<port>/oauth/callback` 则无需改 | 品牌与授权页文案；复用现成 client 可把改动降为零 | planned |
| 6 | `backend/internal/app/app.go` | 显式注册 Reactor 扩展模块：`updates`、`desktop-policy`、`standards`、`terminology`、`interface-mode`、`ldap-sync-logs` | 这些是 Reactor 生产功能，上游没有对应模块 | planned |
| 7 | `backend/Dockerfile`、`web/Dockerfile*` | 私有基础镜像替换为公共/内网镜像；构建参数化 | 当前 `chaitin-registry...` 在内网/离线环境不可获取 | planned |
| 8 | 新迁移 `000063_reactor_legacy_mapping` 等 | 增加 `legacy_uid` / `legacy_dept_id` 映射表，保留旧库主键关联 | 旧库用户 id 非 UUID，直接迁移会丢失外键语义 | planned |
| 9 | `backend/internal/kb/importkey.go` | Windows 跳过目录 `fsync` 与 POSIX 0600 权限位检查（文件内容仍 `Sync`） | Windows 上 `dir.Sync()` 返回 `Access is denied`，服务启动即退出 | applied |
| 10 | `web/src/App.tsx`、删除 `web/src/pages/landing-page.tsx`、`client-downloads.tsx`、`enterprise-features.tsx` | 根路径 `/` 直接重定向 `/login`，删除产品营销落地页 | 管理台只承担登录/管理，不需要对外介绍页 | applied |
| 11 | `backend/internal/identity/query.sql`、`backend/internal/identity/sqlc/query.sql.go`（生成镜像手工同步，重跑 `sqlc generate` 时以 query.sql 为准）、`backend/internal/identity/password.go`、`web/src/components/email-auth-form.tsx`、`web/src/i18n/locales/*.ts`（新增 `login.identifier`） | 密码登录同时匹配 `lower(email)` 与 `lower(login_name)`；登录表单密码模式改为 text 输入（标签「邮箱 / 账号」），验证码模式保持 email 输入 | AD/LDAP 账号需按账号名（uid/sAMAccountName）登录；本地管理员也需要账号名登录形式 | applied |
| 12 | `backend/cmd/server/main.go` | control 进程注入 `reactorstandards`、`reactorterminology`、`reactorrulelibraries`、`reactorinterfacemode` 四个 `extension.Module`；proxy 不注册治理模块 | 旧管理台的标准清单、术语白名单、规范库、界面模式权限需要在新版落地 | applied |
| 13 | `backend/migrations/000064_reactor_standards.*`、`000065_reactor_terminology.*`、`000066_reactor_rule_libraries.*`、`000067_reactor_interface_mode.*`；`backend/reactor/{standards,terminology,rulelibraries,interfacemode}`；`backend/migrations/upgrade_test.go` | 新增 Reactor 治理数据表、管理/Agent API 与迁移顺序检查 | 补齐旧版治理能力；备份/回滚按迁移只追加原则执行 | applied |
| 14 | `web/src/App.tsx`、`web/src/lib/routes.ts`、`web/src/components/app-sidebar.tsx`、`web/src/lib/reactor-governance-api.ts`、`web/src/pages/admin/{standards,terminology,rule-libraries,interface-mode,sync-logs}-page.tsx`、`web/src/i18n/locales/{zh-CN,en-US,governance-zh-CN,governance-en-US}.ts` | 新增治理与同步日志页面；仅 admin 可见 | 管理台补齐旧版页面；group_admin 不显示治理菜单 | applied |
| 15 | `backend/migrations/000068_reactor_updates.*`、`000069_reactor_desktop_policy.*`、`000070_reactor_desktop_audit.*`；`backend/reactor/{updates,desktoppolicy,desktopaudit}`；`backend/cmd/server/main.go`；`web/src/pages/admin/{software-updates,desktop-policy,desktop-audit}-page.tsx`、`web/src/lib/reactor-batch2-api.ts`、路由/侧边栏/i18n | 新增软件更新、桌面策略、桌面审计模块与管理页；control 进程注册三个扩展模块 | 旧版已有更新/策略/审计能力；更新产物落 `REACTOR_UPDATE_FILE_DIR`，审计不重复计费 | applied |
| 16 | `backend/migrations/000071_reactor_skill_market.*`、`000072_reactor_feedback_messages.*`、`000073_reactor_quota_alerts.*`；`backend/reactor/{skillmarket,feedbackthread,quotaalert}`；`backend/cmd/server/main.go`；`web/src/pages/admin/{skill-bundles,quota-alerts}-page.tsx`、`feedback-page.tsx`、`web/src/lib/reactor-batch3-api.ts`、路由/侧边栏/i18n | 新增技能/专家用户态、技能套件、反馈消息线程、额度预警规则/事件与后台评估；control 注册三个扩展模块 | 补齐旧版技能市场、工单回复和额度告警能力 | applied |
| 17 | `backend/go.mod`、`backend/go.sum`、`backend/reactor/standards/excel.go`、`admin.go`、`service.go`、`web/src/lib/reactor-governance-api.ts`、`standards-page.tsx` | 引入 `excelize/v2`，新增标准 Excel 模板/导入/导出 | 旧管理台标准清单支持 Excel 导入导出 | applied |
| 18 | `backend/cmd/server/main.go`、`backend/reactor/gatewaycompat/*` | control 注册模型网关兼容模块，新增 `GET /v1/models`；rerank 明确返回 501。embeddings 的 501 占位已由 #19 替换，rerank 占位已由 #26 替换 | 旧版网关和 OpenAI SDK 依赖 `/v1/models`；不能伪造未实现的向量/重排成功 | applied（embeddings/rerank 占位已替换） |
| 19 | `backend/internal/proxy/{proxy.go,embeddings.go,usage.go,estimate.go}`、`backend/internal/app/{app.go,plane.go,billing.go}`、`backend/internal/billing/transaction.go`、`backend/logging/safe.go`、`backend/reactor/gatewaycompat/{service.go,routes_test.go,README.md}`、`web/nginx.conf`、`docs/design/embeddings-gateway.md` | 新增真实 `POST /v1/embeddings`：复用 `model:invoke`、UA、模型可见性、协议校验、网络策略、计费与调用记录；支持 OpenAI 常见批量 input；无输出模型按输入上界预留、按上游 usage 结算；入口分流到 proxy；删除 gatewaycompat 的 embeddings 占位 | 旧知识库切流的 P0 前置；旧实现仅 501，无法执行批量向量请求 | applied |
| 20 | `backend/migrations/000074_reactor_role_permissions.*`、`000075_reactor_platform_ops_indexes.*`；`backend/reactor/{rolepermissions,platformops}`；`backend/cmd/server/main.go`；`web/src/pages/admin/{role-permissions-page,platform-ops-page}.tsx`、路由/侧边栏/i18n | 新增固定角色权限矩阵与双平台运营只读聚合；control 注册两个扩展模块；管理台增加矩阵、趋势/热力图/明细页 | 补齐旧版角色页、平台运营页；权限表当前只提供策略与读取，不改现有身份中间件 | applied |
| 21 | `backend/migrations/000081_reactor_password_change_state.*`、`backend/internal/identity/{passwordstate.go,middleware.go,admin.go,profile.go,email.go,postgres.go}`、`web/src/pages/password-change-required-page.tsx`、`web/src/components/change-password-dialog.tsx` | 新建/重置账号首次登录强制改密；管理台改密门禁页 | 复刻旧版 `must_change_password` 安全语义 | applied |
| 22 | `backend/internal/mcp/{secret.go,service.go,registration.go,credential.go,save.go,oauth.go,tools.go}`、`backend/internal/app/app.go`、`docs/未完成/未完成-Server-V2-MCP凭据加密-spec-v1.md` | MCP 客户端密钥、认证 Header、OAuth access/refresh token 接入 AES-256-GCM；启动幂等迁移历史明文 | 补齐 P4 未完成的 MCP 凭据加密，避免明文落库 | applied |
| 23 | `backend/migrations/000079_reactor_feedback_compat_schema.*`、`000080_reactor_feedback_compat_backfill.*`；`backend/reactor/feedbackthread/compat_*`；`backend/reactor/updates/{download.go,service.go}`；`backend/internal/feedback/{feedback.go,query.sql,admin.go,sqlc/*}`；`backend/internal/app/app.go`；`backend/schema/schema.sql`；`docs/specs/2026-11-28-feedback-legacy-compat-and-download.md` | 旧版反馈 9 态/匿名提交/历史/附件/事件/审计兼容；旧 `/api/admin/feedback/*` 路由别名；公开 `/download` 页面复用 releases 查询。核心仅做匿名 user_id 放宽、空用户过滤、查询投影 coalesce 和附件下载扩展名修正 | 旧版反馈工单与公开下载页在 Server-V2 缺失；匿名工单无法满足 `feedbacks.user_id NOT NULL` | applied |
| 24 | `backend/migrations/000082_reactor_expert_preset.*`、`000083_reactor_skill_curation.*`；`backend/internal/expert/*`、`backend/internal/agentconfig/*`、`backend/reactor/skillmarket/*`；`web/src/pages/admin/{experts-page,skills-page}.tsx`、`web/src/lib/skill-curation-api.ts`、`web/src/lib/resources.ts`、i18n | 专家预设独立表（默认模型/会话类型/权限模式/思考等级/开场白/官方作者分类上架）与技能市场策展独立表（推荐/权重/默认安装/分类/作者/版本/图标）；管理 API、Agent catalog/manifest 双向下发，`featured` 与用户收藏分离 | 补齐旧版 Agent 预设与技能市场策展元数据，不改上游专家/技能核心 SQL 和用户收藏语义 | applied |
| 25 | `backend/migrations/000084_reactor_mcp_tool_policy.*`；`backend/internal/mcp/{policy.go,policy_test.go,managed.go,tools.go,gateway.go,transport.go,service.go,query.sql,sqlc/*}`；`backend/reactor/desktoppolicy/{agent.go,policy.go,policy_test.go}`；`web/src/pages/admin/tools-page.tsx`、`web/src/i18n/locales/{zh-CN,en-US}.ts`；`docs/specs/2026-11-28-mcp-tool-policy-managed-mcp.md` | 新增逐工具三档策略表与管理 API；网关目录/调用执行 block/problem；桌面策略下发按 viewer 计算的 `managedMcp`；管理台工具页增加策略编辑。旧 relay 数据面未实现，明确由新桌面走 `/mcp/connectors/{id}` 网关 | 旧版 MCP 治理面已在管理台/下发契约中，V2 缺策略会丢失企业治理意图；relay 的 JWT/SSE 面需单独安全设计 | applied |
| 26 | `backend/migrations/000086_reactor_rerank_model.*`；`backend/internal/model/{model.go,rerank.go,service.go,postgres.go,probe.go,rerank_test.go}`；`backend/internal/proxy/{proxy.go,rerank.go,rerank_test.go,usage.go,estimate.go}`；`backend/internal/app/{billing.go,plane.go,plane_test.go,rerank_test.go}`；`backend/reactor/gatewaycompat/{service.go,models.go,routes_test.go,README.md}`；`web/nginx.conf`；`web/src/pages/admin/models-page.tsx`、`web/src/i18n/locales/*`；`docs/design/{rerank-gateway,model-gateway-p1-gaps}.md` | 新增真实 `POST /v1/rerank`：`kind=rerank` / `protocol=cohere_rerank`，管理台创建/检测/启停/授权，转发到 `{base_url}/rerank`，复用 `model:invoke`、UA、可见性、网络代理、TLS、计费和 usage；无输出模型按 query/documents 输入上界预留、按上游 usage 或本地 tokenizer 结算；入口分流到 proxy，删除 gatewaycompat 的 rerank 501 | 旧版知识库重排依赖 `/v1/rerank`；V2 仅有 501，无法执行真实重排 | applied |
| 27 | `backend/migrations/000077_reactor_kb_collab_publications.*`、`000078_reactor_kb_collab_applications.*`；`backend/reactor/kbcollab/*`；`backend/cmd/server/main.go`；`web/src/pages/admin/kb-collaboration-page.tsx`、`web/src/lib/reactor-kb-collab-api.ts`、路由/侧边栏/i18n | 新增知识库广场、发布/下架审核、加入申请、成员增删与审核 API；权限只写 `resource_access_grants`；管理台增加协作审核页 | 旧版数据集广场与申请工作流在 V2 缺失，不能只用资源授权替代 | applied |
| 28 | `backend/reactor/platformops/{admin,input,model,postgres,postgres_test,input_test,routes_test}.go`；`web/src/pages/admin/usage-page.tsx`、`web/src/lib/reactor-roles-ops-api.ts`、路由/侧边栏/i18n；`docs/specs/2026-11-28-usage-combined-report.md` | 新增只读组合用量报表 API 与管理台页面：四种分组、自定义日期、平台/搜索/分页、当前页 CSV、额度预警链接 | 补齐旧版 Usage 组合报表；不新增事实表或迁移，多分组用户按确定性的单一主分组归属避免重复计费 | applied |
| 29 | `backend/migrations/000088_reactor_model_identity_key.*`、`backend/internal/model/{admin,bulk,postgres,query.sql,service,sqlc}`、`backend/internal/audit/{middleware.go,routes_test.go}`、`web/src/pages/admin/models-page.tsx`、`web/src/components/model-bulk-actions.tsx`、`docs/specs/2026-11-28-model-bulk-import-patch.md` | 新增批量导入 `POST /models/import`、批量浅更新 `PATCH /models/bulk` 和管理台导入/批量修改/逐条结果 UI；按 `model_id+protocol+base_url` 建系统模型唯一索引并复用现有创建/更新校验、密钥加密、授权和审计 | 旧版模型批量导入/修改能力在 V2 缺失；唯一索引防止并发导入产生重复系统模型 | applied |
| 30 | `backend/migrations/000090_reactor_model_fallback.*`、`backend/internal/model/{model,service,postgres,admin,query.sql,sqlc}`、`backend/internal/proxy/{proxy,usage,billing,failover}.go`、`backend/internal/billing/{transaction,query.sql,sqlc}`、`backend/internal/app/{app,billing,execution}.go`、`backend/api/admin.yaml`、`web/src/pages/admin/models-page.tsx`、`web/src/i18n/locales/{zh-CN,en-US}.ts`、`docs/specs/2026-11-28-model-gateway-explicit-fallback.md`、`docs/design/model-gateway-p1-gaps.md` | 新增显式 `fallback_model_id` 与同协议/kind/计费倍率校验；主模型 429/5xx 且未向客户端输出时最多切换一次；切换前用同一调用者重新校验可见性，切换后同一计费事务更新实际执行模型、价格快照、`usage.executed_model_id`、`model_calls` 和账本元数据，并写入审计 | 旧版网关有自动 failover，V2 只有单模型；不做跨协议半转换，避免越权、错价、错账 | applied |
| 31 | `backend/internal/proxy/{proxy,usage,convert,convert_response,convert_stream,convert_proxy}.go`、`backend/internal/proxy/{convert,convert_proxy}_test.go`、`docs/specs/2026-11-28-gateway-cross-protocol-conversion.md` | 新增 OpenAI Chat Completions ↔ Anthropic Messages 的请求、非流式回执、流式 SSE 转换；按 `Target.Protocol` 自动选择上游路径与请求体形态，回执转回客户端协议；usage 仍由上游协议解析，不支持字段 400，转换失败明确 502/SSE error | 旧版网关支持跨协议请求转换，V2 此前协议不一致直接 400；只转请求不转回执会造成半转换 | applied |
| 32 | `backend/migrations/000091_reactor_expert_enabled.*`、`backend/reactor/skillmarket/{agent,model,postgres,routes_test}.go`、`backend/schema/schema.sql` | 专家用户态增加 `enabled`，新增 `PUT/DELETE /api/v1/experts/{id}/enabled`；安装默认启用，停用不删除安装关系 | 旧版专家支持安装后启停；V2 只有 install/uninstall，桌面端 `installEnabled` 无法等价映射 | applied |
| 33 | `backend/reactor/rolepermissions/{catalog,routes_middleware,routes_middleware_test}.go`、`backend/internal/app/app.go` | 角色权限矩阵按权限目录的 Method/Path 在 admin/共享管理读取链路上运行时执法；未登记路由保留原中间件语义 | 此前矩阵“可编辑但不生效”，与旧版固定角色语义不一致 | applied |
| 34 | `backend/migrations/000092_reactor_skill_dismissal.*`、`backend/reactor/skillmarket/{model,postgres,postgres_test}.go` | `user_skill_state` 增加 `dismissed_at`；卸载写入 dismissal、显式安装清除；目录状态下发 `dismissed`，供客户端 autoInstall 尊重用户选择 | 只下发 `auto_install` 会让用户卸载后每次同步又被装回 | applied |
| 35 | `backend/reactor/desktopaudit/{admin,postgres,postgres_test}.go`、`backend/internal/identity/profile.go`、`web/src/lib/{reactor-batch2-api,profile}.ts`、`web/src/pages/admin/desktop-audit-page.tsx`、`web/src/components/account-settings-dialog.tsx`、i18n | 桌面审计新增 `?stats=1` 动作/结果/用户三组聚合与统计卡；个人资料下发 `groups`、`auth_source`、`last_sync_at`，账号设置展示角色/分组/最近登录/账号来源/最近同步 | 旧版审计页有统计卡、个人中心有部门与同步信息；V2 缺展示层，治理人员无法快速判断分布 | applied |
| 36 | `backend/migrations/000093_reactor_kb_document_tags.*`、`000094_reactor_kb_conversations.*`；`backend/internal/kb/{tags,copy,conversation,conversation_test}.go`、`agent.go`、`admin.go`、`dto.go`、`service.go`；`backend/internal/app/{kbchat.go,app.go}`；`web/src/pages/admin/{kb-chat-page.tsx,kb-detail-page.tsx}`、`App.tsx`、i18n | 补齐旧版知识库协作能力：`GET /kb/storage` 存储用量、文档级标签（单文档覆盖/批量追加/库内标签列表）、跨库复制（含文件夹子树与标签、重新排队学习）、库内 RAG 对话（会话/消息/删除/提问，检索命中片段注入系统提示，答案与 token 用量落库）；管理台详情页加标签编辑、批量复制、对话入口与独立对话页 | 旧版 `/v1/kb/storage`、文档标签、`batch-copy`、`/ai-datasets/:id/chat` 在 V2 缺失，知识库切流后无法保持同等体验 | applied |
| 37 | `backend/internal/config/{config.go,config_test.go}`、`backend/member/member.go`、`backend/reactor/member/writer.go`、`backend/internal/identity/password.go`、`backend/internal/app/app.go`、`.env.example`、`web/src/components/email-auth-form.tsx`、`web/src/i18n/locales/*.ts`（`login.identifier`→`login.account`） | 初始管理员内置默认 `admin`/`Admin@12345`：新增 `MONKEYAI_INITIAL_ADMIN_LOGIN_NAME`（默认 `admin`），邮箱/密码默认 `admin@reactor.local`/`Admin@12345`，空库首启自动建号并写入 `login_name`；密码下限 12→8 位并输出默认密码 WARN；登录表单只保留「账号 + 密码」，移除邮箱验证码登录/重置 UI，标识符改 text 输入（后端仍兼容按邮箱串匹配存量无账号名用户） | 企业内网统一账号模式登录；内置默认管理员让空库零配置可登录 | applied |
| 38 | `web/src/components/app-sidebar.tsx`、`web/src/lib/routes.ts`、`web/src/i18n/locales/*.ts`（sections 块：`usageRecords` 改值、新增 `monitoring/access/desktop`） | 管理台侧边栏按领域重划为 9 组：**总览**直达；**监控与用量**（实时状态/平台运营/组合用量/额度预警）；**记录与分析**（任务历史/会话历史/成员/任务/客户端/AI 行为分析）；**AI 赇源**（模型/知识库/知识库协作/技能/技能套件/专家/工具/规则/资源导入）；**治理**；**权限与审计**（成员分组/角色权限/操作日志/同步日志）；**桌面管理**（软件更新/桌面策略/桌面审计）；**计费**；**系统**（安全/其他设置/云主机/反馈工单）；全部页面 `sectionKey/sectionPath` 同步归组，页头面包屑一致 | 原分组按开发批次堆叠：系统设置 11 项、资源管理 10 项混入云主机、数据分析 9 项混三类语义，超出折叠导航每组 3–6 项的舒适区 | applied |
| 39 | `backend/reactor/usagesummary/*`（新模块）、`backend/migrations/000096_reactor_skill_installed_at.*`、`backend/reactor/skillmarket/{model,postgres}.go`、`backend/cmd/server/main.go` | 桌面端适配缺口收口：① 新增 `GET /api/v1/desktop/usage/summary`（对齐旧桌面契约，按 `models.model_id` 聚合 `model_calls`，响应形状同旧 `ReactorUsageSummary`）；② `user_skill_state` 增加 `installed_at`，安装/重装/套件写入，`/skills/*` 响应增加 `state.installedAt` 与 `contentUpdatedAt`（`skills.updated_at`），供桌面端计算技能「有更新」徽标（重装即归位，等效旧 /refresh） | 旧桌面端「本月用量」依赖 `/desktop/usage/summary`+`/desktop/quota/me`（V2 缺失导致显示为空）；技能 `hasUpdate` 在 V2 恒 false | applied |
| 40 | `backend/migrations/000097_reactor_model_direct.*`、`backend/internal/model/{model,service,admin,postgres}.go`、`web/src/pages/admin/models-page.tsx`、`web/src/i18n/locales/{zh-CN,en-US}.ts`、桌面端 `serverV2{Client,Mapping,Service,Provider}.ts` | **恢复直连模式**：`models.direct_enabled` 开关（迁移 000097）+ `PATCH /models/{id}/direct` 行级切换；开启的会话模型在 `/api/v1/models` 下发 `direct_base_url`（自身上游地址）/`direct_api_key`（解密后）/`provider_name`；桌面端复刻旧版直连语义——按 (直连地址,协议族) 分组建直连 provider（同名模型直连优先）、直连密钥进凭据库（`reactor:v2:directApiKey:*`，登出清理）、`resolveGatewayAuth` 直连分支、失效自动回收 | 内网本地部署上游并发受限（如并发上限 4），统一走网关会把服务端出口 IP 的并发打满；需要"表面服务端管控、实际用户 IP 直连上游" | applied |
| 41 | `backend/cmd/server/main.go`、删除 `backend/reactor/rulelibraries/`、`web/src/{App.tsx,lib/routes.ts,components/app-sidebar.tsx}`、删除 `web/src/pages/admin/{cloud-hosts,rule-libraries}-page.tsx`、`packages/services/src/knowledge/knowledgeSyncService.ts`、`web/src/i18n/locales/*.ts` | 功能精简与侧边栏合并：云主机仅下线管理台入口（后端 environments 路由保留不动）；规则库模块整体删除（000066 表保留可回滚，桌面知识同步对 404 降级 skipped）；侧边栏 9 组并为 **7 组**（计费并入监控与用量→「运营与计费」，桌面管理并入系统→「系统运维」） | 内网部署不需要云主机；规则库实际未用；组合并响应"左侧栏分得太粗"的反馈 | applied |
| 42 | `backend/internal/identity/{admin.go,import_users.go}`、`web/src/components/members/bulk-add-members-form.tsx`、`web/src/lib/bulk-members.ts`、`web/src/i18n/locales/{zh-CN,en-US}.ts` | 成员 Excel 批量导入：`GET /users/import/template`（xlsx 模板：姓名/邮箱/分组）+ `POST /users/import`（文件解析、≤500 行、逐行结果，初始密码服务端生成并强制首改，分组按名称解析）；批量添加表单支持「姓名⇥邮箱」两列 Excel 粘贴并附模板下载 | 旧版与 V2 均无成员批量导入；807 员工迁移需要批量通道 | applied |
| 43 | `web/src/pages/admin/platform-ops-page.tsx`、`web/src/{App.tsx,lib/routes.ts,components/app-sidebar.tsx}` | 客户端分析页并入平台运营：明细 Tabs 增加第四个「客户端分析」Tab（复用原 ClientAnalysisPage，自带筛选/列配置），共享分页仅在其它 Tab 显示；侧边栏「记录与分析」移除客户端项；旧 `/admin/statistics/clients` 重定向到平台运营 | 平台运营（双平台聚合+在线态+会话明细）与客户端分析主题高度重叠，独立入口冗余 | applied |
| 44 | `backend/internal/model/{model,service,admin,postgres}.go`、`web/src/pages/admin/models-page.tsx`、`web/src/components/model-provider-panel.tsx`、`web/src/pages/admin/engine-hosts-page.tsx`、`web/src/i18n/locales/{zh-CN,en-US}.ts` | **添加模型与供应商融合**：添加/编辑对话框新增「供应商」选择（继承并行会话 #95 的 model_providers 实体）——选中后 base_url 自动预填、api_key 可留空（服务端从供应商解密继承，密钥不出服务端）、`provider_ref` 随模型落库；新增 `POST /model-providers/{id}/import-models`（发现→批量创建，默认上下文 128k/输出 8192、全员授权可调）+ 对话框内「从供应商拉取模型」chips 多选导入；修复供应商面板 body 未 JSON.stringify、engine-hosts 云主机死链 | 原对话框每个模型都要重填 Base URL/密钥，供应商面板形同虚设；用户要求"配一次供应商，加模型只选供应商+填模型名" | applied |
| 45 | `backend/migrations/000098_reactor_skill_pack.*`、`backend/internal/skill/{package,service,query.sql} + sqlc/*`、`backend/reactor/skillmarket/*`、`web/src/pages/admin/{skills-page.tsx}`、删除 `skill-bundles-page.tsx`、`web/src/lib/skill-package.ts`、`packages/{shared,services,ui}` 桌面端同步链路 | **技能与技能套件合并为「技能」**：技能新增 `package_kind`（single/pack）与 `package_contents`（包内子技能清单）；pack 包 = 一个 ZIP 内含多个子技能目录（顶层 `<dir>/SKILL.md`），服务端 `ParsePack` 校验目录名与元信息 name 一致；**客户端解包后平铺到本地技能根目录**（CLI 技能扫描只认根目录与一层子目录的 SKILL.md，嵌套会不可见）；删除 skill_bundle/skill_bundle_item 表与全部套件路由/管理台页/桌面市场「套件」分段 | 用户判断：套件与技能语义重复，希望"一个技能概念，套件用压缩包形式上传分发"，避免两套分发路径与两套客户端同步逻辑 | applied |
| 46 | `backend/internal/skill/service.go`、`backend/scripts/verify-functions.sh`（新增） | 修复 pack 技能下载 502：`ServePackage` 原用单技能 `read`（内部 `Parse`）校验，pack 包无单一根 SKILL.md 必然失败；改为 `readVerified`（只校验大小与 SHA-256，不解析结构）。`manifest` 对 pack 返回资源自身名称/描述与包内清单（content 留空）。新增 54 项端到端验证脚本 `scripts/verify-functions.sh` | 逐项功能验证时发现：pack 技能上传成功但下载/清单 502，桌面端无法落盘 | applied |
| 47 | `backend/migrations/000099_reactor_plugin_marketplace.*`（新增）、`backend/reactor/pluginmarket/*`（新模块）、`backend/cmd/server/main.go`、`backend/reactor/rolepermissions/catalog.go`、`web/src/{App.tsx,lib/routes.ts,components/app-sidebar.tsx}`、`web/src/pages/admin/plugin-market-page.tsx`（新增）、`web/src/lib/{plugin-market-api,plugin-package}.ts`（新增）、`web/src/i18n/locales/batch3-*.ts`、`backend/scripts/verify-functions.sh` | **服务端托管插件市场**：新增 `plugin_marketplace` 表与 `reactor/pluginmarket` 模块；管理台上传插件 ZIP（解析 `.zcode-plugin/plugin.json` 或 claude/codex 同名清单，校验路径安全/大小/名称正则）→ 落对象存储 → 对外免登录提供 `GET /api/v1/plugin-marketplace/marketplace.json`（客户端 `PluginMarketplaceManifest` 契约，条目为 `{source:"url", type:"zip", url, sha256}`）与 `GET /api/v1/plugin-marketplace/plugins/{name}/{version}/plugin.zip`（校验大小与 SHA-256、`immutable` 缓存、下载计数）；管理台新增「资源管理 → 插件市场」页（列表/搜索/分页/上传预检/编辑元数据/换包/上下架/删除，页面顶部展示客户端应填的市场地址并提示 HTTPS 要求；入口仅管理员可见，group_admin 无对应权限）；`catalog.go` 顺带把 `admin:skill-market:*` 的陈旧路径从已删除的 `skill-bundles` 改为 `/skills*`，新增 `admin:plugin-market:read/update` | 内网部署下客户端插件源硬编码官方 CDN（`packages/shared/src/plugin-marketplaces.ts:52`）不可达，插件商店为空；客户端「添加插件市场」本就接受任意市场 JSON 且条目支持私有 zip 分发（`zip-source.ts`），服务端只需托管这两样产物，无需改客户端 | applied |

| 48 | `backend/migrations/000100_reactor_plugin_icon_file.*`（新增）、`backend/reactor/pluginmarket/{icon.go,icon_test.go,model.go,store.go,admin.go,public.go,service.go,package_test.go}`、`web/src/lib/{plugin-market-api.ts}`、`web/src/pages/admin/plugin-market-page.tsx`、`web/src/{lib/routes.ts,components/app-sidebar.tsx}`、`web/src/i18n/locales/batch3-*.ts`、`backend/scripts/verify-functions.sh` | **插件图标改为上传文件**：删除 `icon` 地址列，新增 `icon_s3_key/icon_content_type/icon_size_bytes`；`icon.go` 按文件魔数识别 PNG/JPEG/WebP/SVG（拒绝 GIF/ICO/任意文件，≤1 MiB），新增 `PUT/DELETE /api/admin/v1/plugins/{id}/icon` 与免登录 `GET /api/v1/plugin-marketplace/icons/{id}`（`immutable` 缓存、`nosniff`、CSP sandbox、未上架或无图标返回 404）；图标地址在读路径按 `PublicURL` 现算并带 `?v=revision`，换域名/上 TLS 后自动生效；市场 JSON 无图标时省略 `icon` 键，客户端回退首字母头像。管理台把图标地址输入框换成「上传/更换/移除」控件 + 实时预览（无图时显示名称首字母），列表首列加图标；插件市场入口从「系统运维」移到「资源管理」 | 客户端只渲染 `https://` 远端图片（`trustedImageUrl.ts`），内网部署下让管理员手填图标 URL 基本不可用——既要有 https 图床又要能过内网；上传文件由服务端托管后，下发的就是本服务自己的地址。管理台控件同时消除了"填了 http 地址却静默不显示"的困惑 | applied |

| 49 | `backend/reactor/license/*`（新模块）、`backend/cmd/server/main.go`、`backend/scripts/verify-functions.sh` | **放开品牌自定义并补上品牌写接口**：新增 `reactor/license` 模块，① 实现 `license.Reader` 提供自建部署的能力位（`REACTOR_ALLOW_CUSTOM_BRANDING` 默认 true、`REACTOR_ALLOW_HOST_INSTALLATION` 默认 true、`REACTOR_ALLOW_CLOUD_COMPUTER` 默认 false，均可用环境变量覆盖）；② 实现 `extension.Branding` 让 `GET /api/auth/v1/branding` 读到真实配置；③ 补 `PUT /api/admin/v1/settings/branding`（JSON 与 multipart 两种格式，后者带 Logo 上传）、`DELETE /api/admin/v1/settings/branding/logo`、免登录 `GET /api/v1/branding/logo`（`immutable` 缓存、`nosniff`）；直接读写 `settings` 表 key='branding' 行 | 上游把「自定义品牌」绑在商业 License 上：未导入 License 时 `allow_custom_branding` 恒 false，管理台「其他设置 → 品牌信息」整块禁用；更关键的是**写接口随商业模块一起被裁掉了**——`setting.Put` 对 key='branding' 硬编码返回 `ErrUnknownKey`，`putSetting` 直接 404，且 `setting.BrandingReader` 全仓没有任何实现，所以即使放开能力位也改不了品牌。Reactor 是内网自建部署，没有也不需要上游商业授权文件 | applied |

| 50 | `backend/migrations/000101_reactor_engineering_connector.*`（新增）、`backend/internal/mcp/{service.go,gateway.go,engineering.go,connector.sql,sqlc/connector/*}`、`backend/schema/schema.sql`、`backend/scripts/verify-functions.sh`；客户端 `packages/services/src/engineering/engineeringConnectorSync.ts`（新增）、`packages/services/src/engineering/mcp-link/registry.ts`、`packages/services/src/reactor-server/serverV2Client.ts`、`packages/services/src/node.ts`；管理台 `web/src/pages/admin/tools-page.tsx`、`web/src/components/connector-local-spec-fields.tsx`（新增）、`web/src/lib/connector-local-spec.ts`（新增）、`web/src/lib/resources.ts` | **工程软件连接器改为服务端下发**：`connectors` 表加 `transport`（remote/local）与 `local_spec` jsonb，配两条 CHECK（local 必须 url 空、认证 none；transport 枚举）+ 部分索引；`validateConnector` 走 local 分支只校验 `exeName`/`bridge` 并清空远端字段；网关对 local 明确返回 `-32602`「由客户端本机执行」；新增 `GET /api/v1/engineering/connectors` 下发 `{revision, connectors[]}`（形状对齐客户端 `DesktopServerSpec`，可见性复用 `connectorVisible`）；客户端新增同步器落 `~/.reactor/engineering/connectors.json`（原子写、失败保留上一份、单飞），`registry.ts` 的 `listDesktopServerSpecs()` 改为内置默认 + 服务端按 server name 合并，`FACTORIES` 改惰性构建 + `invalidateEngineeringFactories()` 供同步后刷新；管理台连接器表单加「连接器类型」，local 时换成工程软件字段组，列表加「本机」徽标 | 11 个工程软件连接器（BIMBase/PKPM、SAP2000、ETABS、AutoCAD、Rhino、Tekla、MIDAS、SketchUp、STAAD.Pro、Abaqus）此前硬编码在 `registry.ts`，支持新软件或改 ProgID 都要发客户端版本，内网部署下是实打实的运维负担。**边界**：只下发目录与发现规则；MCP stdio server 与 Python 执行器必须留在本机（要 Dispatch 本机 COM 对象、读本机注册表、按 PID 反查本机端口），这是物理约束 | applied |

| 51 | `backend/internal/skill/package.go`、`backend/scripts/verify-functions.sh`；客户端 `packages/services/src/engineering/mcp-link/api-catalog.ts`；管理台 `web/src/pages/admin/tools-page.tsx` | **工程技能包可下发（让"改技能正文/驱动脚本"不必发客户端版本）**：① 修 `ParseAny` 把「单技能 + 一层顶层目录」误判为打包技能的缺陷——`ParsePack` 对单子技能包也会成功，导致上传者看到「打包技能需要提供名称」；改为只有 ≥2 个子技能目录才算 pack；② `resolveApiCatalogPath` 改为先查 `~/.reactor/server-skills`（服务端下发目录）再回退内置，厂商新增 API 函数可通过上传新技能包生效；③ 管理台 local 连接器加提示，指明改操作说明/驱动脚本要走「资源管理 → 技能」上传同名技能包 | 上一轮只下发了「连接配置」，技能正文（SKILL.md）与 Python 驱动脚本仍随 CLI 打包（`priority 999000`），改它们必须发版。经核实 `server-skills/` 的 scope 解析优先级最高（`SCOPE_RESOLUTION_PRIORITY.server = 0`），同名技能**本就能覆盖内置版本**，所以无需改优先级——真正的缺口是 API 目录查找只认内置目录，以及单技能带顶层目录无法上传。**边界**：执行器代码（`engineering-executor.ts`/`python-pool.ts`/`mcp-link/links/*.ts`）仍是 TypeScript，变更仍需发版；这是安全边界（三道确定性检查必须在可信侧） | applied |
| 68 | `backend/migrations/000105_reactor_model_call_client_type.*`（新增）、`backend/internal/proxy/{proxy.go,usage.go,billing.go,failover.go,proxy_test.go}`、`backend/internal/app/billing.go`、`backend/internal/billing/{transaction.go,query.sql,directusage.go}`、`backend/internal/model/{usage.go,query.sql}`、`backend/reactor/platformops/{postgres.go,postgres_test.go}`、`backend/reactor/desktopaudit/postgres.go`、`backend/schema/schema.sql`；客户端 `apps/zcode-cli/packages/bootstrap/src/model-config.ts`、`packages/shared/src/{env.ts,index.ts}`；文档 `docs/design/reactor-platform-ops.md` | **模型调用自带来源，平台运营不再靠会话反推**：`model_calls` 加 `client_type` 列（`desktop\|web\|extension\|mobile\|runtime\|unknown`，可空），网关从请求头 `X-MAI-Client-Type` 读取并白名单归一化后写入，转发上游前删除该头；`billing.Usage` 带 `client_type` 随结算落库，`UpsertModelCall` / `RecordModelCall` 同步写入；直连回流（`directusage.go`、`desktopaudit`）固定写 `desktop`；统计侧 `platformSQL()` 优先用该列、为空才回退 `sessions.client_type`，费用按 `billing_transactions.usage->>'client_type'` 归类；客户端模型请求默认头新增该 Header（`ZCODE_WEB_WORKER=1`→web、`sourceTitle=electron`→desktop、其余→runtime） | 平台运营页近 7 天 230 次调用里 217 次（94.4%）落到「未打标」，平台拆分不可用。根因是归属只能靠 `model_calls.session_id` 关联 `sessions.client_type`：网关首次见到的会话只建占位 `unknown`，请求没带会话头时 `session_id` 直接 NULL。历史数据无法回补（用户已确认），故只让新调用准确。回归：`TestProxyRecordsClientTypeFromHeader`（含非法值/大小写/未知值不得透传上游）、`TestPlatformOpsCallClientTypeWins`（调用来源与会话相反时以调用为准、历史 NULL 回退、口径标识）、客户端 5 组来源判定用例 | applied |

| 69 | `backend/internal/identity/middleware.go` | 导出 `WithUser`，供扩展模块 HTTP 集成测试构造已认证上下文（不改变现有中间件语义） | 智能问数查询快照按当前用户鉴权，集成测试需注入身份 | applied |

## 已知上游问题

- `internal/identity/authorization_test.go` 的 `TestEnvironmentScopesAreExplicitAndUnavailableToRuntime`
  在上游基线即失败：`parseScopes` 未阻止 runtime 客户端申请 `environment:manage`（测试声明的不变式
  与实现不一致）。与 Reactor 补丁无关，暂不擅自改上游 OAuth 授权策略，待与上游确认。

## 变更记录

- 2026-11-27：创建本表；源码基线导入，尚未应用任何补丁。
- 2026-11-27：应用 #1（成员写入）与 #9（Windows 启动修复）；本地验证见 `README.md` §6。
- 2026-11-27：应用 #2（LDAP 登录/同步）、#3（UA 允许列表）、#4（模型密钥加密）；MCP 凭据加密仍待接。
- 2026-11-27：应用 #11（账号形式登录）；管理员账号名 `admin`（邮箱 admin@reactor.local）由管理员
  直接落库设置（11 位密码低于 12 位启动校验线，`.env.local` 保留 ≥12 位占位值，真实密码以库为准）；
  API 与无头浏览器验证均通过。同时登记上游已知失败测试（见「已知上游问题」）。
- 2026-11-28：应用 #12–#14（治理模块第一批）；新增迁移 000064–000067 与标准/术语/规范库/界面模式
  管理 API、Agent 只读索引、管理台页面和 LDAP 同步日志页；静态构建、vet、受影响测试通过，
  真实 PG 迁移与浏览器 CRUD 待本地数据库可用后补验。
- 2026-11-28：应用 #15（更新/桌面策略/桌面审计）；迁移 000068–000070 在本机 PostgreSQL
  实际执行；治理模块与同步日志页、软件更新草稿 CRUD、桌面策略/审计页完成浏览器验收。
- 2026-11-28：应用 #16（技能市场/套件、反馈工单消息、额度预警）与 #17（标准 Excel）；
  迁移 000071–000073 在本机 PostgreSQL 实际执行；套件 CRUD、管理员反馈回复、额度规则 CRUD
  完成浏览器验收；标准 Excel 模板/导出/导入由 Go 单元测试覆盖。
- 2026-11-28：应用 #18（模型网关兼容）；control 注册 `/v1/models`，embeddings/rerank
  保留明确的 501 能力缺失响应，避免旧客户端误判成功。
- 2026-11-28：应用 #19（embeddings 执行链路）；`/v1/embeddings` 分流到 proxy，
  gatewaycompat 仅保留 `/v1/models` 与 rerank 501。计费对无输出 token 的模型使用
  输入上界预留、按 prompt/total usage 结算，不要求 `context_window_tokens` 或
  `max_output_tokens`；未新增迁移。
- 2026-11-28：应用 #23（旧版反馈兼容与公开下载页）；新增迁移 000079–000080，
  旧 `/api/admin/feedback/*` 与 `/download` 可用；匿名提交通道、9 态映射、附件
  log/image/other、事件和旧历史回填由 Go/PostgreSQL 测试覆盖。`schema/schema.sql`
  与 `internal/feedback/sqlc` 已用 `tools/sqlcschema` + `sqlc generate` 重新生成，
  `sqlcschema -check` 与 `sqlc diff` 通过。
- 2026-11-28：应用 #24（专家预设与技能策展）；新增迁移 000082–000083，专家页/技能页可维护
  预设与策展字段，技能收藏不再影响后台推荐位；Go 定向测试、`go build ./...`、
  `go vet ./...` 与 Web typecheck/ESLint 通过。
- 2026-11-28：应用 #25（托管 MCP 三档策略与 managedMcp）；新增迁移 000084，管理 API 支持
  整体替换连接器工具策略，网关目录/调用执行 block/problem，桌面策略按 viewer 下发
  `managedMcp`，工具页增加策略选择；旧 relay 数据面明确分阶段，不伪造可用端点。
  Go 定向测试、`go build ./...`、`go vet ./...`、Web typecheck/ESLint 通过。
- 2026-11-28：应用 #26（真实 rerank 网关）；新增迁移 000086，模型类型/协议
  `rerank`/`cohere_rerank`，管理台可创建/探测/启停/授权，`/v1/rerank` 转发到
  `{base_url}/rerank` 并复用 model:invoke、UA、可见性、网络代理、TLS、计费和
  usage；无输出模型按输入上界预留、按上游 usage 或本地估算结算；gatewaycompat
  删除 rerank 501。跨协议回执转换、备用模型 failover 与 `/v1/models` 直连字段
  未在本轮实现，设计边界见 `docs/design/model-gateway-p1-gaps.md`。
- 2026-11-28：应用 #28（组合用量报表）；新增 `/api/admin/v1/metrics/usage` 与
  `/admin/statistics/usage`，四维聚合、自定义日期、平台/搜索/分页、当前页 CSV 和额度预警链接；
  不新增迁移。Go 定向测试（含真实 PostgreSQL 隔离 schema）、Web typecheck/定向 ESLint 通过；
  `pnpm build` 被既有 `experts-page.tsx` 类型错误阻断。
- 2026-11-28：应用 #30（模型网关显式 fallback）；新增迁移 000090，只允许系统模型配置
  同协议、同 kind、同计费倍率的备用模型；429/5xx 在写出前最多切一次，流式已输出不切。
  同一计费预留事务记录实际执行模型，`model_calls`/账本/审计不记到主模型；跨协议转换仍拒绝。
  验证：`go build ./...`、`go vet ./...`、model/proxy/audit/migrations 定向测试、真实
  PostgreSQL 的计费与审计集成测试、000090 down→up、Web build/typecheck/定向 ESLint 通过。
  `pnpm test` 的 ja-JP skills 词条缺失和 `test:browser:models` 的既有 16000/16384 断言
  仍未通过，与本任务无关。
- 2026-11-28：应用 #31（模型网关跨协议转换）；`/v1/chat/completions` 与 `/v1/messages`
  在 `Target.Protocol` 不一致时自动转换请求、非流式回执和流式 SSE；上游路径、鉴权、
  模型名仍走 `Target`，usage 仍按上游协议解析。不支持字段在打上游前 400，非流式转换
  失败 502，流式失败输出客户端协议 error 事件并结束。fallback 仍保持同协议。
  验证：`go test ./internal/proxy`、`go build ./...`、`go vet ./internal/proxy` 通过。
- 2026-11-28：应用 #32/#33（专家启停、权限矩阵运行时执法）；迁移 000091 已在本机
  PostgreSQL 实际执行到 version=91。真实 OAuth + 技能 ZIP/专家 manifest 同步、
  OpenAI chat/responses/Anthropic messages 网关与跨协议转换 E2E 通过；角色权限、
  skillmarket、desktopaudit 定向 Go 测试与 `go build ./...` 通过。
- 2026-11-28：应用 #34（技能 dismissal/autoInstall）；迁移 000092 已实际执行到
  version=92。真实 OAuth 下验证 autoInstall 首次自动安装、用户卸载后不再装回、
  显式重装清除 dismissal；同时验证 `mcp:invoke` Key + `/mcp/connectors/{id}`
  初始化成功。
- 2026-11-28：应用 #35（审计统计卡与账户来源展示）；`?stats=1` 聚合在真实
  PostgreSQL 隔离 schema 测试与浏览器验收通过，账号设置弹窗展示角色/分组/
  最近登录/账号来源。Go `build`/`vet`、Web typecheck/定向 ESLint/build 通过；
  主链路 OAuth/权限/网关/反馈 E2E 无回归。
- 2026-11-28：应用 #36（知识库存储/标签/复制/对话）；迁移 000093–000094 已实际
  执行到 version=94。真实 OAuth 下验证：标签覆盖+追加+去重、跨库复制保留文件夹
  子树与标签、RAG 对话命中分块并把片段注入系统提示、会话消息顺序与 token 用量落库、
  对话删除 204；管理台对话页浏览器验收通过。Go `build`/`vet`、`internal/kb`
  定向测试、Web typecheck/定向 ESLint/build 通过；OAuth/权限/网关/资源 E2E 无回归。
- 2026-11-28：应用 #37（账号模式登录 + 内置默认管理员）；一次性测试库（迁移至 000095）
  空库首启自动创建 `admin`（`login_name=admin`）并用 `Admin@12345` 登录 200；
  管理台账号模式表单（无验证码入口）浏览器实测通过；现存库 admin 密码已按内置默认重置
  （此前被并行会话 E2E 改写）。
- 2026-11-28：应用 #38（侧边栏 9 组重划）；无头浏览器验证：9 组渲染与折叠、记录与分析
  6 子项合并、桌面策略页手风琴自动展开到桌面管理组、页头面包屑一致；web typecheck 与
  定向 ESLint 通过。
- 2026-11-28：应用 #39（桌面适配缺口收口）；迁移 000096 已实际执行到 version=96。
  注入一次性 OAuth token 实测 `/api/v1/desktop/usage/summary` 返回真实聚合、
  `/api/v1/skills/installed` 200、electron manifest 非法平台 400；测试 token 已清理。
  桌面侧：`getUsageOverview` 接入月度聚合（myQuota 保持 null，不冒充积分）、
  `openChangePasswordPage` + 账号设置页网页改密按钮、技能 `hasUpdate` 按
  installedAt/contentUpdatedAt 计算并在重写后归位。workspace typecheck 通过
  （desktop 包遗留 TS6305 陈旧产物与并行改动隐式 any 为基线问题）、改动文件
  Oxlint 干净（serverV2Service.ts 的 max-lines>800 为并行会话建文件时既超）。
- 2026-11-28：应用 #40–#42；迁移 000097 已实际执行到 version=97。直连模式全链路
  实测：行菜单开启直连 200 → 注入 token 的 `/api/v1/models` 下发
  `direct_base_url/direct_api_key/provider_name`（真实上游地址与解密密钥）→
  非直连模型不带字段；模型行菜单含「开启/关闭客户端直连」。成员导入模板下载
  200（6182B xlsx）。侧边栏浏览器验收 7 组（总览/运营与计费/记录与分析/资源管理/
  治理/权限与审计/系统运维），AI 资源子项无规则库。max-lines 三处（1224/849/3081）
  为既有超大文件基线，非本次引入。
- 2026-11-29：应用 #43（客户端分析并入平台运营）、#44（添加模型与供应商融合）、
  #45（技能与套件合并）。迁移 000098 已执行到 version=98。pack 上传端到端实测：
  双子技能 ZIP 上传 200，`package_kind=pack`、`package_contents` 记录 2 个子技能、
  库内确认。**踩坑记录**：① 技能 CRUD 的 SQL 是 sqlc 生成的静态列清单，新增列
  必须同步 `internal/skill/query.sql` 并 `sqlc generate`（否则字段静默丢失、落默认值）；
  ② 上传处理器在 validate 前自行 `Parse` 会拒绝 pack 包，已改为 `ParseAny`；
  ③ `Server-V2/web` 的 `pnpm typecheck` 因根 tsconfig 是 solution 模式而**空跑**，
  真实检查必须 `npx tsc --noEmit -p tsconfig.app.json`（本轮据此发现并修复了
  JSX 结构损坏）。桌面端 shared/services/ui 三包 tsc 均通过。
- 2026-11-29：应用 #46（pack 下载修复）+ 逐项功能验证。新增
  `backend/scripts/verify-functions.sh`（54 项断言，覆盖健康、身份、模型与供应商、
  治理运营、知识库、技能 pack、Agent API、网关门禁），**54/54 通过**。另做深度验证：
  ① 真实网关调用 `/v1/responses` 200（2.3s，usage 38/50/88 tokens 正常计费）；
  ② 模型权限校验生效（未授权时"无权使用该模型"，授权后放行）；
  ③ 成员 Excel 导入 4 行：2 成功（生成初始密码）+ 2 逐行失败（重复邮箱、非法邮箱）；
  ④ 派生角色 group_admin（分组主管）登录后 role 正确、越权访问角色矩阵 401、
  `must_change_password` 门禁生效；
  ⑤ 知识库建库/详情/删除（带 If-Match）204 通过；
  ⑥ MCP 连接器 `/api/admin/v1/connectors` 200。
  说明：`/kb/storage` 仅在 agent 面（`/api/v1/kb/storage`）注册，符合 #36 设计；
  `users.role` 存储值只有 admin/user，group_admin 由 `group_users.is_supervisor`
  派生（`internal/identity/postgres.go:219`），不是 bug。
- 2026-11-29：应用 #47（服务端托管插件市场）。迁移 000099 在本机 PostgreSQL 实际执行；
  `go build ./...`、`go vet`、`go test ./reactor/pluginmarket/ ./reactor/rolepermissions/ ./migrations`
  通过；`npx tsc --noEmit -p tsconfig.app.json` 与 `pnpm build` 通过；管理台浏览器验收
  （登录 → 系统运维 → 插件市场）覆盖列表渲染、市场地址展示、下架、删除确认框与 toast。
  `scripts/verify-functions.sh` 新增 13 项插件市场断言，现为 **67/67 通过**。
  **踩坑记录**：
  ① 客户端 zip 源只接受 `https://` 或 loopback HTTP（`zip-source.ts` `validateZipDownloadUrl`），
  内网明文 HTTP 地址会被拒——部署时必须给反向代理配 TLS 并用 `ZCODE_AGENT_CA_CERT` 信任内部 CA，
  管理台页面已把该约束显式提示；
  ② 市场 JSON 的条目字段是**顶层**的 `displayName/icon/category/author/keywords`（客户端
  `parseEntryStoreListing` 逐键读取），不是嵌套 listing 对象；
  ③ 条目 `source` 必须显式写 `type:"zip"`，缺省 `{source:"url"}` 会被客户端当 git clone；
  ④ 插件 `name` 必须匹配客户端 `^[a-z0-9][a-z0-9._-]{0,127}$`，且缺失 `version` 两边都按
  `0.0.0` 处理，否则同一份包会算出不同缓存目录；
  ⑤ 唯一约束必须写成**部分唯一索引**（`WHERE deleted_at IS NULL`）：用表级 UNIQUE 会让软删后的
  记录永久占住 `name@version`，误删一次该版本就再也传不上去（本轮实测发现并修复）；
  ⑥ Vite dev 的 `/api` 代理默认指向 `https://work.chaitin.net`，本地验收必须用
  `MONKEYAI_DEV_API_URL` / `MONKEYAI_DEV_BACKEND_URL` 指向 `http://127.0.0.1:8800`，
  否则页面拿到的是线上后端的登录方式配置（表现为只剩 OAuth 按钮）。
- 2026-11-29：应用 #48（插件图标改为上传文件）+ 入口迁到资源管理。迁移 000100 在本机 PostgreSQL
  实际执行；`go build ./...`、`go vet`、`go test ./reactor/pluginmarket/` 通过（新增图标魔数识别、
  地址拼装、SVG 窗口判定等 8 组单测）；`npx tsc --noEmit -p tsconfig.app.json` 通过；管理台浏览器验收
  覆盖「资源管理 → 插件市场」入口与面包屑、上传对话框的图标控件（无图时首字母回退）、列表图标渲染
  （有图/无图两种）。`scripts/verify-functions.sh` 增至 **75 项断言全通过**（新增 8 项图标断言：
  服务端地址下发、免登录字节一致、Content-Type、非图片 400、清除后省略 icon 键、清除后 404）。
  **踩坑记录**：
  ① 图标地址不能落库固化——创建插件时还没有 ID，且换域名/上 TLS 后应自动生效，所以在读路径按
  `PublicURL + /icons/{id}?v=revision` 现算；
  ② `?v=revision` 不只是缓存击穿：清除图标再重新上传会得到同一 URL，没有版本参数浏览器会复用
  旧图的缓存；
  ③ 图标类型必须按魔数判断而非扩展名：扩展名可随意伪造，类型错了客户端就是一张破图；
  SVG 是文本没有魔数，只能在前 1 KiB 窗口内找 `<svg`；
  ④ 图标端点必须免登录：客户端用 `<img>` 加载，不会带 `Authorization`；
  ⑤ 侧边栏把插件市场放进「资源管理」后要显式限定 admin 可见——`group_admin` 没有
  `admin:plugin-market:*` 权限，直接放出来点进去就是 403。
- 2026-11-29：应用 #49（品牌自定义 + 品牌写接口）。`go build ./...`、`go vet`、
  `go test ./reactor/license/` 通过（新增 7 组单测：能力位默认值与覆盖、环境变量容错、
  名称校验、Logo 键还原、SVG 识别、默认值一致性）；`scripts/verify-functions.sh`
  增至 **84 项断言全通过**（新增 9 项品牌断言）；管理台浏览器验收覆盖「品牌信息」解锁、
  名称保存落库、Logo 上传与显示。
  **踩坑记录**：
  ① 只放开能力位不够——写接口在上游被整块裁掉了：`setting.Put` 对 `key='branding'`
  硬编码 `ErrUnknownKey`，`putSetting` 直接 404，`BrandingReader` 没有任何实现。
  必须自己实现读写，否则界面解锁了但保存无效；
  ② 前端 `saveSetting` 发的是包装格式 `{value:{...}, schema_version:1}`，
  后端若只按扁平对象解析会**静默忽略所有字段**（保存成功但值没变，最难排查）；
  现在两种格式都接受；
  ③ Logo 地址用 `?v=<对象键>` 而不是版本号：每次上传生成新键，换图后浏览器
  不会复用旧缓存，也便于从地址还原对象键做旧图回收；
  ④ 验证脚本里不能直接断言中文：Git Bash 会把中文参数按 GBK 传给 curl，
  服务端正确地拒绝损坏字符——那是终端问题，断言中文只会假失败。改用 ASCII 值
  验证链路，中文由插件测试单独覆盖；PNG 生成器也不能用 `\x89` 字面量
  （heredoc 会把反斜杠转义破坏），改用 `bytes([137, 80, 78, 71, ...])`。
- 2026-11-29：应用 #50（工程软件连接器服务端下发）。迁移 000101 在本机 PostgreSQL 实际执行；
  `go build ./...`、`go test ./internal/mcp/`、`sqlcschema` + `sqlc generate`、`npx tsc --noEmit -p tsconfig.app.json`
  通过；管理台浏览器验收（连接器页 → 添加 → 切「本机工程软件」→ 字段组切换、列表「本机」徽标）；
  `scripts/verify-functions.sh` 新增 6 项工程连接器断言，现为 **90/90 通过**。
  **踩坑记录**：
  ① `resource.CRUD` 的 `Fields` 白名单是静态的：`transport`/`local_spec` 不加进去会被 `resource.save`
  静默丢弃（与 #45 技能包同一个坑），且 `connector.sql` 的 INSERT/UPDATE 也要补，然后 `sqlc generate`；
  ② 校验里不能用 `fmt.Sprint(spec["exeName"])` 取字符串——字段缺失时得到 `"<nil>"` 这个非空串，
  校验形同虚设（本轮实测把缺 exeName 的请求放过去了），必须 `.(string)` 类型断言；
  ③ 网关会无条件按 `connector.url` 代理，local 连接器没有 URL，不显式拒绝就会拿空地址发请求；
  ④ 客户端工程目录有三个消费方跨两个进程（desktop main 的诊断/市场页、独立 CLI 子进程里的 MCP 工具），
  后者不感知企业服务端，所以只能走「services 同步到磁盘、三处读同一文件」，与 `server-skills` 同构；
  ⑤ `registry.ts` 的 `FACTORIES` 原本在模块加载时展开，MCP 子进程启动可能早于同步落盘，
  已改为惰性构建并在同步完成后 `invalidateEngineeringFactories()`。
- 2026-11-29：应用 #51（工程技能包可下发）。`go test ./internal/skill/` 通过；
  `scripts/verify-functions.sh` 扩到 **94 项全通过**（新增：11 个内置连接器全量下发、
  bridge 枚举校验、工程技能包上传、技能包下载含 SKILL.md + api.catalog.json + scripts）；
  `resolveApiCatalogPath` 的「服务端目录优先」用 tsx 实测确认。
  同时把客户端内置的 11 个工程软件连接器全部导入服务端（BIMBase/PlantS、PKPM、SAP2000、
  ETABS、AutoCAD、Rhino、Tekla、MIDAS、SketchUp、STAAD.Pro、Abaqus），管理台可直接维护。
  **踩坑记录**：
  ① `ParseAny` 用「ParsePack 是否成功」判定 pack 是错的：单技能包带一层顶层目录
  （`my-skill/SKILL.md`，GitHub release ZIP 的常见形态）也能通过 ParsePack，于是被误判成
  打包技能并要求填名称。必须要求 ≥2 个子技能目录。
  ② 一度以为要降低内置技能根优先级才能让服务端覆盖，实际不需要：`server-skills` 的 scope
  是 `server`，`SCOPE_RESOLUTION_PRIORITY.server = 0` 已是最高，同名技能天然覆盖内置版本。
  真正的缺口是 `resolveApiCatalogPath` 只读内置目录。

| 52 | `backend/internal/identity/password.go`、`password_test.go`、`backend/go.mod` | **口令校验兼容旧服务端 bcrypt**：`verifyPassword` 识别 `$2a/$2b/$2y` 摘要，用 `bcrypt.CompareHashAndPassword` 校验，并把 cost 上限钉在 14；`needsPasswordRehash` 对 bcrypt 一律返回 true，登录成功后经既有 `upgradedPasswordHash` 升级为 `$pbkdf2-sha256$600000`；`golang.org/x/crypto` 从 indirect 提为直接依赖 | 旧 `server/` 用 bcryptjs(cost=10) 落库，新服务端只认 PBKDF2。不做兼容就只能让 811 个存量账号全部重置密码；而**登录是唯一能拿到明文的时机**，所以只在登录成功路径升级，不在迁移时伪造哈希。cost 上限防止被篡改的高 cost 摘要把单次登录变成 CPU 放大 | applied |

| 53 | `backend/migrations/000102_reactor_legacy_migration.*`（新增）、`backend/reactor/legacymigrate/*`（新包）、`backend/cmd/migrate-legacy/main.go`（新增）、`docs/specs/2026-11-30-legacy-reactor-data-migration.md`（新增） | **旧服务端数据迁移工具**：`uuidv5(固定命名空间 + 类型前缀键)` 把 SERIAL/text 主键映射成稳定 UUID，映射表 `reactor_legacy_{users,groups,providers,models,skills,experts,feedbacks}` 支撑幂等重跑与回滚；`reactor_legacy_{usage_ledger,client_login}` 原结构归档；旧 `enc:v1:iv:tag:ct` 密文在内存解密后用 `secret.Seal` 重新加密；技能按旧 `content`(SKILL.md)+`skill_files` 重打 ZIP 走新库 `skill.Parse` 校验后入对象存储；`--dry-run` 只统计、`--only` 分步、`--rollback` 按映射删除业务行 | 旧库与新库主键类型、口令摘要、密钥信封、技能存储形态都不同，`pg_dump | psql` 不可行；历史用量/登录记录没有等价事实表，强行写入会让新看板与账本不一致，因此只归档不伪造 | applied |
| 54 | `web/src/components/{email-auth-form,forgot-password-dialog}.tsx`、`web/src/pages/login-page.tsx`、`web/src/i18n/locales/*.ts`、`web/scripts/check-password-recovery.mjs`、`web/package.json`、`docs/design/agent-auth-settings.md` | **恢复登录页找回密码**：密码表单下方增加「忘记密码？」；弹窗内用现有 `POST /api/auth/v1/email/code`（`purpose=reset`）和 `POST /api/auth/v1/email/reset-password` 完成邮箱验证码与新密码设置。发送成功统一提示、30 秒重发倒计时、6 位验证码、新密码至少 12 位并二次确认；成功后关闭弹窗并回填登录账号。未恢复邮箱验证码登录/注册 | #37 为了内网统一账号模式移除整个邮箱认证 UI，但也连带移除了用户自助找回密码；管理员手工重置无法覆盖用户自助场景。后端接口、SMTP、限流、旧会话撤销和 `must_change_password` 清理均已存在，只需恢复窄入口 | applied |
| 55 | `backend/internal/identity/legacyweb.go`、`legacyweb_test.go`、`backend/internal/identity/grant.go`、`backend/reactor/webcompat/`、`backend/internal/app/app.go`、`backend/cmd/server/main.go`、`docs/specs/2026-12-02-web-v2-cutover.md` | **Web 密码登录兼容**：V2 复用现有口令、LDAP、弱哈希升级和授权族，提供 Web 登录/刷新/登出/改密与 `/me`；refresh 与最终 access token 在同一事务内轮换；Web worker 随后复用桌面端 Server-V2 适配层，不再复制 `/me/skills`、`/me/agents` 等旧资源协议 | Web 登录仍是账号密码，而桌面端使用 OAuth 回环；仅认证入口需要兼容。资源读取与用户态继续由 V2 原生 API 和现有同步器独占，避免第二套状态和 SQL | applied |
| 56 | `backend/internal/identity/legacyweb.go`、`backend/internal/identity/web_login_test.go` | **修复旧 Web 非数字 UID 登录失败**：`legacy_uid` 仅在匹配 `^[0-9]{1,9}$` 时转换为 `integer`，`admin`、`head` 等字符串 UID 不再触发 PostgreSQL `22P02`；新增真实数据库回归覆盖旧 UID 投影与完整密码登录 | 迁移映射的 `legacy_uid` 是旧账号名，不是旧自增主键；原查询无条件 `legacy_uid::integer`，正确密码在签发 token 后读取用户资料时失败，对外表现为“字段或关联对象无效” | applied |
| 57 | `web/src/pages/client-login-page.tsx` | **桌面授权确认页改用品牌 logo**：无用户头像时回退顺序由「内置 `/monkeyai-logo.webp`」改为「后台上传的品牌 logo → 内置默认图」，并接上 `useBranding` 的 `failLogo` 失败降级 | 该页是桌面端 OAuth 授权入口，原先完全没读 `/api/auth/v1/branding` 的 `logo_url`，导致管理员在品牌设置里上传的 logo 只在 `/login` 生效，授权页仍显示上游 MonkeyAI 猴子图 | applied |
| 58 | `web/src/pages/admin/models-page.tsx` | **删除添加模型弹窗里重复的第二组 Base URL/密钥**：#44 引入「供应商继承连接」字段时保留了上游原有的同名输入组，5 个模型类型页签都会出现两组 `model-base-url` / `model-api-key`。保留随供应商变化标签与继承逻辑的那一组，删除固定必填的旧组 | 两组字段共用相同 `name`，`FormData.get("baseUrl")` 只取第一组，第二组既不会被提交又会误导用户重复填写；供应商继承时旧组仍强制必填，会直接挡住提交 | applied |
| 59 | `web/src/pages/admin/models-page.tsx` | **删除模型配置里的「标签」**：移除模型添加/编辑弹窗的标签选择、批量「设置标签」入口与确认弹窗、卡片底部的标签徽章，以及创建/更新/批量更新请求里的 `tag_ids` | 模型标签在 Reactor 产品里没有消费方：桌面端 `/api/v1/models` 映射忽略 tags，`/models/tags` 也未接入；模型列表也没有按标签筛选。管理员填了没有任何界面会用到，只会误导。技能/专家的标签保留——桌面端市场页会用它们做分类与展示 | applied |
| 60 | `web/src/components/resource-list.tsx`、`web/src/pages/admin/{skills,experts,kb,rules,tools}-page.tsx` | **移除资源页的「用户」页签**：`ResourceList` 的 `userLabel` 改为可选，不传时不渲染「用户」页签；技能/专家/知识库/规则/连接器页不再传 `userLabel`。模型页的第二个页签是「模型供应商设置」，保留 | 上游「用户资源」页签依赖终端用户在客户端自建模型/技能/专家等；Reactor 部署里客户端只消费管理员下发的资源，该页签永远为空且只读。管理员点进去既看不到数据也做不了操作 | applied |
| 61 | `web/src/pages/admin/interface-mode-page.tsx`、`web/src/pages/admin/quota-alerts-page.tsx`、`web/src/i18n/locales/{governance-zh-CN,governance-en-US,batch3-zh-CN,batch3-en-US}.ts` | **界面模式权限与额度预警改用组织选择器**：分组/用户范围由「粘贴 UUID」文本框改为复用 `GroupSelect`（与知识库授权、模型授权同一组件），支持树形分组、按名称/邮箱/拼音搜索、单选与多选；额度预警表格同时把 UUID 列改为显示分组/用户名 | 手填 UUID 要求管理员先到别处查出用户或分组的 UUID，极易填错且无法核对；组件已经封装好组织树与搜索能力，没有任何理由再暴露 UUID | applied |
| 62 | `backend/internal/app/app.go`、`backend/internal/app/resources_test.go`、`docs/specs/2026-12-03-ldap-admin-routes-without-config.md` | **未配置 LDAP 时仍注册同步日志管理接口**：control 进程在 LDAP 未启用时也构造 `reactor/ldap.Service`，使 `/api/admin/v1/ldap/{config,logs,status}` 返回 200；未配置时日志为空、`enabled=false`，手动同步仍明确拒绝。新增真实数据库回归覆盖这些接口 | 此前仅在 `cfg.LDAP.Enabled()` 时注册路由，未配置时接口直接 404，管理台「同步日志」页永远显示请求失败；日志表本身始终存在，返回空日志即可，不需要伪造同步记录 | applied |
| 63 | `backend/migrations/000103_reactor_direct_usage_source.*`、`backend/reactor/desktopaudit/{input,postgres}.go`、`postgres_test.go`、`docs/specs/2026-12-03-direct-usage-backfill.md` | **直连用量回流**：解析审计事件 `usage.directBaseUrl`/`usage.cacheReadTokens`，审计入库成功后把直连调用的 token 用量回流成一条 `model_calls`（`source='desktop_direct'`，`request_id` 用审计 event_id 做幂等）。`model_calls` 加 `source` 列区分网关实测与客户端上报，`desktop_audit_event` 保存 `direct_base_url` | 开启 `direct_enabled` 后请求不经网关，`model_calls` 完全没有记录，用量报表、平台运营看板全部漏计，后续额度限额也无从统计。客户端本就在上报直连用量，服务端只是没消费。注意：分区表无法只对 `request_id` 建唯一索引，改为写入前查重；数据来自客户端自报，不能作为收费依据 | applied |
| 64 | `backend/internal/model/service.go`、`agent_test.go`、`backend/internal/videogen/service.go` | **下发模型标识去掉 UUID 后缀**：`AgentModel.Model` 默认直接用 `model_id`，只有同 kind 下 `model_id` 重名时才追加 `@uuid` 消歧（`agentModelName`）；视频任务回填的 `model` 同样改为纯 `model_id`。解析侧 `ResolveModel` 本就同时接受纯 `model_id`、纯 UUID 与 `model_id@uuid` 三种形态，无需改动 | 客户端模型下拉直接显示 `step-5@65c75412-0746-4788-9452-eb7a6caa5af4` 这类长串，用户看不出是什么模型；而当前库里没有同名模型，后缀纯属噪音。保留重名时的消歧能力，避免将来同名模型无法精确选中 | applied |
| 65 | `backend/reactor/skillmarket/{usage.go,admin.go,usage_test.go,routes_test.go,postgres_test.go}`、`web/src/components/{market-usage-panel.tsx,resource-list.tsx}`、`web/src/pages/admin/{skills-page,experts-page}.tsx`、`web/src/i18n/locales/{en-US,zh-CN}.ts`、`docs/specs/resource-analysis-tab.md` | **资源页恢复「分析」页签（安装量排行）**：新增 `GET /api/admin/v1/market/usage?kind=skill\|expert`，聚合 `user_skill_state` / `user_expert_state` 到资源维度（安装/启用/收藏人数 + 最近安装时刻），按安装人数降序；技能页与专家页各挂一个「分析」页签，该页签不切换 `ownership_type`、不触发资源列表请求。连接器页不加（无用户态表，无安装概念） | #60 删掉的「用户」页签定位是「谁自建了资源」，在 Reactor 部署里永远为空；产品要的是「哪个资源下载多」的决策依据，故以分析定位恢复。注意：`user_expert_state` 没有 `installed_at` 列（只有 `user_skill_state` 有，见 000096），专家侧用 `NULL::timestamptz` 占位而非 `updated_at` 冒充。**使用频率不做**：客户端从不调用 `POST /skills/{id}/use`，`used_at` 恒为 NULL，`session_skill_events` / `mcp_tool_calls` 全 0 行（客户端零上报会话数据），展示即恒为 0 的假指标 | applied |
| 66 | `packages/services/src/{zcode-agent/zcodeAgent.ts,zcode-agent/zcodeAgentService.ts,reactor-server/auditContract.ts,reactor-server/auditEventMapping.ts}`、`backend/migrations/000104_reactor_resource_usage.*`、`backend/reactor/desktopaudit/postgres.go`、`backend/reactor/skillmarket/{usage.go,connectorusage.go,admin.go}`、`web/src/components/{market-usage-panel.tsx,connector-usage-panel.tsx}`、`docs/specs/resource-analysis-tab.md` | **资源使用统计打通（技能/专家）**：新增审计 action `skill_use` / `expert_use`。技能来自 `tool.lifecycle` 的 `skillName`（CLI 只在加载成功时填），专家来自 `subagent.lifecycle` 的 `agentId`（`server:server:<name>` 前缀才认）。两支映射放在 `sideEffect === true` 过滤**之前**——技能加载/专家拉起都是只读，走 `tool_call` 路径永远不上报。服务端审计入库时回流成 `resource_usage` 表（`event_id` 唯一幂等），分析接口聚合出使用人数/次数/最近使用。连接器分析只统计远端 MCP 的 `mcp_tool_calls`，本机工程连接器明确标注「不产生网关调用」 | 管理台需要「哪个资源用得多」的决策依据，但使用频率此前完全无数据：客户端不调 `POST /skills/{id}/use`（`used_at` 恒 NULL），会话上报链路零调用（`session_skill_events`/`mcp_tool_calls` 长期 0 行）。深挖后发现数据其实已在采集，只是被 `sideEffect` 过滤整条吞掉——`tool_call` 从 2026-10-14 起零上报即证据。**刻意不改全局 `sideEffect` 语义**：修它会让所有只读工具重新进审计、数据量暴涨，改为单开两支不受该过滤约束的 action。回归：映射层 20 个用例（含「只读工具仍不上报」护栏）、服务端真实库 5 个用例（含「安装侧与使用侧分开聚合防笛卡尔积」「本机连接器调用字段必须清零」） | applied |
| 67 | `backend/reactor/skillmarket/usage.go`、`usage_test.go` | **使用侧只统计服务端下发的技能**：usage CTE 加 `AND (kind <> 'skill' OR resource_source = 'remote')`；新增两个回归用例（本机/插件同名技能不计入、专家 `resource_source` 为 NULL 不被误伤） | 审计事件里只有资源名字，本机技能（`source=local`）与插件技能会和服务端技能重名；不过滤就会把别人本机同名技能的使用次数算到服务端资源头上，排行数据不可信。专家全部来自服务端、`resource_source` 为 NULL，因此过滤只对 `kind='skill'` 生效 | applied |
- 2026-12-07：管理台 token 展示统一口径 + dev 挂载。
  新增 `web/src/lib/token-format.ts`，最小单位 K，超过 M / 亿 / B 自动进位
  （十进制 1000，不用 1024）；平台运营（概览卡、趋势表、模型/用户明细）、实时状态
  （输入/输出/TPM、趋势图）、会话历史、桌面审计、计费明细、知识库对话、模型探测、
  用量页全部改走 `formatTokens`，原始精确值仍保留在 `title` 或后端字段里。
  同时新增 `scripts/dev-web.sh`：Vite 直接跑 `web/` 源码，`/api` `/oauth` 指向
  `127.0.0.1:8800`，`/v1` `/mcp` 指向 `127.0.0.1:8801`，默认端口 5175，
  便于边改边调，不用每次重打 admin 镜像。
  **注意**：`vite.config.ts` 的 `/api` 默认仍指向线上 `https://work.chaitin.net`，
  本地必须用该脚本或显式设置 `MONKEYAI_DEV_API_URL` / `MONKEYAI_DEV_BACKEND_URL`。
- 2026-12-07：成员分析「深度使用」改为按 token 消耗。
  `internal/stats/query.sql` 的 `ReportingMembersOverview` 在 `activity` CTE 增加
  `tokens` 聚合（与 `sent_messages` 同一组过滤条件：仅根会话、已启用上报、非占位、
  未删除/未清理、`started_at < now`），`member_counts` / `ordered_counts` / `leaders`
  与 `top_members[].tokens` 全部改为按 token 计算与排序。前端
  `member-usage-depth-examples.tsx` 与 `lib/statistics.ts` 同步改字段名，展示走
  `formatTokens`。
  **注意**：该卡与下方「平台用户明细」不是同一数据源——前者是 `session_turns`
  （桌面端上报），后者是 `model_calls`（网关实测），数字天然不等，不要试图对齐。

| 69 | `backend/internal/billing/{directusage.go,agent.go,transaction.go,query.sql,sqlc/query.sql.go}`、`backend/internal/model/{service.go,usage.go,query.sql,sqlc/query.sql.go}`、`backend/internal/app/{app.go,billing.go}`、`backend/internal/proxy/billing.go`、`backend/reactor/desktopaudit/*`、`backend/internal/identity/admin.go` | **直连额度管控**：新增 `billing.ChargeDirectUsage`，直连调用经审计事件回流后按当前计费策略补扣积分（幂等键为审计 `event_id`，与 `model_calls.request_id` 同值）；新增 `model.CreditGate`，额度耗尽时 `/v1/models` 不再下发 `direct_base_url`，客户端只能回落到网关，由 `billing.Begin` 余额判定兜底；账单流水放开 `grant` 类型供钱包页展示 | 直连请求不经过网关，`billing.Begin/Finish` 整条链路都不执行，用户可无限直连；服务端没有请求级拦截点，事后补扣 + 撤回下发是唯一生效的闸门。余额允许为负，下一次经网关的请求由 `billing.Begin` 拦下 | applied |
| 70 | `backend/migrations/000106_reactor_credit_requests.*`（新增）、`backend/internal/billing/{credit_requests.go,agent.go,admin.go}`、`backend/schema/schema.sql`、`web/src/{lib/credit-requests.ts,pages/admin/credit-requests-page.tsx,lib/routes.ts,App.tsx,components/app-sidebar.tsx,i18n/locales/batch3-*.ts}`、`packages/services/src/reactor-server/*`、`packages/ui/src/settings/account/AccountWalletPanel.tsx` | **额度申请与审批**：新增 `credit_requests` 表与用户 `POST/GET /api/v1/billing/credit-requests`、管理台 `GET /api/admin/v1/billing/credit-requests`、`POST .../{id}/approve|reject`；通过时在单事务内 `UPDATE ... WHERE status='pending' RETURNING` 锁行，复用 `AdjustBalance` + `ledger(grant)` + `audit` 发放，重复审批返回 409 | 用户额度用完原来只能线下找管理员；申请单是审批事实唯一 owner，余额仍只有 `credit_accounts` + `credit_ledger_entries` 一条写入路径。`WHERE status='pending'` 保证并发审批只核销一次 | applied |
| 71 | `backend/internal/identity/{me.go,admin.go}`、`packages/services/src/reactor-server/{reactorServer.ts,serverV2Client.ts,serverV2Service.ts,serverV2Mapping.ts}`、`packages/ui/src/{hooks/useReactorServer.ts,settings/account/*,settings/wallet/WalletSection.tsx,settings/settingsPageConfig.ts,lib/settingsNavigation.ts,SettingsPage.tsx}` | **账户页自助资料 + 钱包独立页**：新增 `PATCH /api/v1/me`（Bearer）自改昵称/邮箱，校验 1–64 字与邮箱格式，邮箱唯一冲突返回 409 `email_taken`，身份/令牌不变；桌面设置页账户区只保留头像/昵称/邮箱/改密/企业模型/退出，额度从账户页 tab 升格为独立「钱包」分区（余额、额度发放、消耗明细、我的申请四个 tab） | 浏览器 profile 接口要求会话 + CSRF，桌面端持 Bearer 令牌无法调用；额度是高频查看的运行数据，和低频资料编辑分页更符合使用节奏 | applied |
| 72 | `packages/shared/src/{plugin-marketplaces.ts,pluginStoreOrdering.ts}`、`apps/zcode-cli/packages/adapters/src/plugins/{marketplace.ts,official-marketplace.ts,index.ts}`、`apps/zcode-cli/packages/bootstrap/src/app/bundled-plugins.ts`、`packages/ui/src/settings/{PluginStorePage.tsx,pluginStoreListing.ts}`、`packages/desktop/src/main/autoUpdater.ts` | **内网部署：插件市场只走企业服务端**：`DEFAULT_PLUGIN_MARKETPLACES` 清空（不再内置 ZCode CDN / Claude GitHub 源）；官方内置插件仍由 bundled seed 提供，但登记为本地 `file` 源并在 seed 时清掉历史 CDN 分片；`reactor-plugins` 纳入公开商店分段并固定排序；正式包没有企业服务端时不再回落官方更新源 | 目标环境连不上外网，保留默认市场会在打开商店时刷新 CDN/失败；更新源回落官方会发起无意义外网请求。内置插件继续可用，企业插件只从 Server-V2 分发 | applied |
| 73 | `web/nginx/app.conf`、`web/test/resource-api.test.mjs` | **软件更新安装包上传放开 nginx 上限**：为 `/api/admin/v1/updates/releases/{id}/file` 增加专用 location，`client_max_body_size 0`（不设 nginx 上限，由后端 `REACTOR_UPDATE_MAX_BYTES` 统一约束）、`proxy_request_buffering off`、30m 收发超时 | 全局 `client_max_body_size 100m` 与兜底 location 的 90s 超时会让 478 MiB 桌面安装包在 nginx 侧直接 413/504，到不了后端更新服务 | applied |

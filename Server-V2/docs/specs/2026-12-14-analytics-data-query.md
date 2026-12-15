# 智能问数（Analytics）Spec

状态：P0–P5 已实现，P6 完成第一步（MySQL 连接/反射/执行与限流），结果卡片走 GenUI｜2026-12-14

## 1. 目标

员工在对话里用自然语言问业务数，系统按语义模型生成受控查询计划，在只读连接上执行，返回可追溯的结果卡片；答错能反馈、回归、审批发布。

一句话边界：**回答“一个明确的数”，不做探索式分析。**

## 2. 角色

| 角色 | 职责 |
| --- | --- |
| 平台管理员 | 接入数据源、授权、配置行级/列级规则 |
| 数据建模人 | 维护数据集、字段角色、指标口径、可信问题集 |
| 普通员工 | 提问、看卡片、追问、导出 |
| 审计 | 查提问、SQL、导出记录 |

## 3. 非目标（P0–P3 不做）

- 跨库/跨源 join、写操作、DDL、导数
- 实时流（按库的延迟如实标注）
- 自动生成看板、归因分析
- 向普通用户开放自由 SQL

## 4. 架构与状态所有者

```
提问 → 检索语义层 → QueryPlan → 编译 SQL（行级过滤/脱敏/方言/LIMIT）
     → 只读执行器 → query_id + 结果快照 → 结果卡片
     → 反馈 → 诊断 → 回归 → 审批发布
```

- **唯一所有者**：数据源、语义模型、查询记录都在 Server-V2 的 PostgreSQL；客户端不缓存事实。
- **执行位置**：服务端。数据库凭据只存在于服务端，模型上下文和前端永远拿不到。
- **会话绑定**：一段对话绑定一个数据源，追问沿用同一绑定，换源要显式切。Agent `AnalyticsAsk` 从工具上下文注入 `sessionId`（不暴露给模型），服务端按 `(user_id, session_id)` 在 `analytics_session_binding` 记录数据源；显式传 `dataSourceId`/`datasetId` 并成功执行后更新绑定（迁移 `000136_analytics_session_binding`）。
- **结果快照**：`analytics_query_result` 存卡片所需列与前 N 行，超出部分标记 `truncated`。

## 5. 数据模型

| 表 | 关键列 | 说明 |
| --- | --- | --- |
| `analytics_data_source` | name、kind、host、port、database_name、username、password_secret、ssl_mode | 密码走 `internal/secret` 加密落库 |
| `analytics_dataset` | data_source_id、schema_name、table_name、time_field、grain | 一个数据集对应一张物理表 |
| `analytics_field` | dataset_id、column_name、role、data_type、unit、synonyms | role: dimension/identifier/fact/time/filter |
| `analytics_metric` | dataset_id、name、expression、aggregation、filters | 指标口径 |
| `analytics_model_version` | version、status、note、published_by | 发布后不可改，只能新版本 |
| `analytics_query` | data_source_id、user_id、question、plan、sql、status、row_count、elapsed_ms | 每个数可追溯 |
| `analytics_query_result` | query_id、columns、rows、truncated | 卡片快照 |
| `analytics_feedback` | query_id、expected、note、status | P3 |
| `analytics_trusted_query` | dataset_id、question、sql、expected | P2 |
| `analytics_row_rule` | dataset_id、subject_type、subject_id、filter_expr | P2 |
| `analytics_column_rule` | field_id、subject_type、subject_id、mask | P2 |

## 6. QueryPlan

```json
{
  "dataset": "orders",
  "metrics": [{"name": "销售额"}],
  "dimensions": [{"name": "区域"}],
  "filters": [{"field": "区域", "op": "in", "values": ["华东"]}],
  "timeRange": {"field": "订单日期", "start": "2026-11-01", "end": "2026-12-01", "grain": "day"},
  "orderBy": [{"field": "销售额", "desc": true}],
  "limit": 1000
}
```

规则：只认语义层里的对象名；未知字段直接报错并回问，不做猜测；`limit` 上限 5000。

## 7. 接口

管理面（`/api/admin/v1/analytics`）：

- `GET/POST /data-sources`
- `GET/PATCH/DELETE /data-sources/{id}`
- `POST /data-sources/{id}/test`
- `GET /data-sources/{id}/schema?schema=public`
- `POST /query`（受控试跑，返回 query_id 与结果）

P1 已实现：

- `GET/POST /datasets`、`GET/PATCH/DELETE /datasets/{id}`
- `POST /datasets` 传 `dataSourceId + schema + table`，自动反射列并起草角色（time/fact/identifier/dimension）
- `GET /datasets/{id}/fields`、`PATCH /fields/{id}`（只能改业务名、角色、单位、说明）
- `GET/POST /datasets/{id}/metrics`、`PATCH/DELETE /metrics/{id}`
- `POST /plan`：QueryPlan → 参数化 SQL → 只读执行，返回 `queryId / columns / rows / truncated / sql / plan`

P2 已实现：

- `GET/POST /datasets/{id}/row-rules`、`PATCH/DELETE /row-rules/{id}`：按 `subject_type + subject_id`（user/role）绑定行级过滤，操作符 `= != in not in like is null is not null`
- `GET/POST /datasets/{id}/column-rules`、`PATCH/DELETE /column-rules/{id}`：字段级 `hidden`（不可选、不可过滤、不可被指标引用）或 `null`（结果置空）
- `GET/POST /datasets/{id}/trusted-queries`、`PATCH/DELETE /trusted-queries/{id}`：把一条成功的 `query_id` 连同计划与结果快照存为可信问题
- `POST /datasets/{id}/regression`：逐条重跑可信问题（最多 50 条），比较列名与规范化行集合，返回 `passed/failed/items`
- `GET /queries/{id}/export.csv`：导出落库结果快照（CSV，已应用列策略）

P3 已实现：

- `POST /queries/{id}/feedback`：记录“期望结果/备注”，只接受按语义模型执行的查询
- `GET /datasets/{id}/feedback?status=`：按数据集列反馈，状态 `open/fixed/dismissed`
- `PATCH /feedback/{id}`：流转反馈状态
- `GET /queries/{id}/diagnosis`：确定性排障提示（空结果、截断、慢查询、无时间范围、前置通配符、全空列、失败原因）
- `GET /queries/{id}/diff?against={otherId}`：两次查询按列对齐、逐格对比，返回增删列、变化格数与样本

规则：同一主体的多条行规则取 AND；行规则统一 `::text` 比较；列策略在执行后、落库前应用；回归数值容差 1e-3、行顺序不敏感。

Agent 面（P1）：

- `GET /api/v1/analytics/model?dataSourceId=`：一次返回数据集、字段角色、指标口径
- `POST /api/v1/analytics/query`：与 `/plan` 同构，供对话运行时调用
- `GET /api/v1/analytics/queries/{id}`：按 query_id 取回结果快照

管理页：`/admin/resources/analytics`，覆盖数据源、数据集、字段角色、指标与试跑。

P1 简化：`analytics_model_version` 与字段 `synonyms` 暂未落表，plan 直接随 `analytics_query` 留痕；对话侧的 `query_data` / `show_result` 工具由运行时接上述 Agent 接口，服务端不内置自由 SQL 入口。

## 8. 安全

1. **只读账号** + 事务级 `SET TRANSACTION READ ONLY` + `statement_timeout=15s`；账号本身必须只读，执行层是第二道。
2. **单语句**：拒绝分号多语句、注释规避、DDL/DML/COPY/表函数。
3. **自动 LIMIT**：外层包 `SELECT * FROM (...) LIMIT n`。
4. **凭据**：`secret.Seal` 落库，接口只返回“已配置”，不回显。
5. **行列权限**（P2）：编译期注入行级过滤；结果层脱敏；执行身份是提问人。
6. **审计**：问题、plan、SQL、行数、耗时、操作人，全部落 `analytics_query`。

## 9. 结果卡片

语义查询成功时，`POST /api/admin/v1/analytics/plan`、`POST /api/admin/v1/analytics/ask`、`POST /api/v1/analytics/ask` 的响应新增 `card` 字段，内容是一棵 GenUI schema v1 树：

- `Stack`
  - `SectionHeader`：标题“问数结果”，描述原问题
  - `Table`：列名来自结果列，最多展示 50 行；`caption` 写 `queryId + 总行数`，截断时注明
  - `Callout`：标题“口径”，写本次用到的指标定义与数据集（`数据集名（schema.table）`）
  - `CodeBlock`：标题“查看 SQL”，默认折叠，内容为实际执行 SQL

完整结果仍以 `queryId` 对应的 `analytics_query_result` 快照为准，卡片只是展示层。原始 SQL 试跑（不经过语义模型的 `/query`）没有数据集与指标上下文，不生成卡片。

前端复用 GenUI 消息体：`EmitUiTree` 直接渲染；`AnalyticsQuery` / `AnalyticsAsk` 工具返回的 `card` 也会被同一渲染器识别。为此在共享层补了 `Table` / `TableRow` / `TableCell` / `CodeBlock` 四个 kind，并在 registry 中实现表格（数字右对齐、千分位、空值显示“—”、横向滚动）和可折叠代码块。

## 10. 分期与验收

| 期 | 内容 | 验收 |
| --- | --- | --- |
| P0 | 数据源 CRUD、连接测试、schema 反射、受控试跑、查询留痕 | 写语句/多语句/超时全部被拒；每次试跑有 query_id |
| P1 | 语义模型 CRUD、QueryPlan 编译、对话接入、结果卡片 | 单库单域 20 个指标，准确率 ≥70%；结果卡片已落地（表格 + 口径 + SQL） |
| P2 | 行列权限、可信问题集、回归评测、导出 | 已实现：不同角色看到不同数据；改模型可回归；CSV 走结果快照 |
| P3 | 反馈、诊断、diff、审批发布 | 已实现：反馈、诊断、对比、审批发布；结果卡片走 GenUI（见 §9），对话侧 `AnalyticsAsk` 已接入 |
| P4 | 自然语言 → QueryPlan、提问接口、管理页提问入口 | 已实现：问题只落到已发布数据集与已配置指标；模型计划非法时自动修正一次 |
| P5 | 权限目录、草稿拦截、规则主体、审批发布、版本快照、字段漂移 | 已实现：draft → pending → published 全流程；发布固化快照；漂移可一键检查 |

## 11. 风险

- 语义模型维护是长期成本：先单域，自动起草 + 人工确认。
- 准确率靠评测集，不靠调 Prompt：先攒 50–100 条可信问题。
- 数据源方言差异：先 PostgreSQL，MySQL/Doris 放 P2。

## 12. P2 落地说明

迁移 `000129_analytics_governance` 新增三表：

| 表 | 关键列 |
| --- | --- |
| `analytics_row_rule` | `dataset_id / field_id / subject_type / subject_id / operator / values jsonb`，唯一四元组 |
| `analytics_column_rule` | `field_id / subject_type / subject_id / mask(hidden/null)`，唯一三元组 |
| `analytics_trusted_query` | `dataset_id / question / plan jsonb / expected_columns / expected_rows / status` |

后端文件：`governance.go`（结构体与 `planPolicy`）、`governance_store.go`（规则与可信问题持久化）、`policy.go`（`loadPlanPolicy` / `applyColumnPolicy`）、`governance_admin.go`（CRUD、回归、CSV）、`governance_test.go`。编译器在 `compilePlanWithPolicy` 里拒绝隐藏字段、拒绝指标引用隐藏列，并把行规则以参数化条件注入 WHERE。

前端：`analytics-governance-dialog.tsx` 提供行规则、列规则、可信问题、回归四个区块；管理页数据集详情加“治理”入口，试跑结果区加“存为可信问题”与“导出 CSV”。

已知边界：

- `/analytics/*` 已在权限目录登记 `admin:analytics:read/query/update`（迁移 `000131`），当前默认只授予平台管理员；部门/租户级授权需在角色权限里单独勾选。
- 行规则 `::text` 比较放弃索引；大表需改用原生类型比较或预聚合。
- 可信问题快照按“创建人当时的策略”生成；受限用户跑回归可能因列被隐藏导致列集合不同，需用同一身份建基线。
- CSV 导出的是 `analytics_query_result` 快照，不重新执行，因此与当时查询完全一致。

## 13. P3 落地说明（反馈闭环）

迁移 `000130_analytics_feedback`：

- `analytics_query` 增加 `dataset_id`：语义模型查询落数据集归属，原始 SQL 试跑为空。
- 新表 `analytics_feedback`：`query_id / dataset_id / question / expected / note / status / created_by`，状态 `open/fixed/dismissed`。

后端：`feedback.go`（诊断规则与 diff 算法）、`feedback_store.go`（反馈持久化）、`feedback_admin.go`（HTTP 入口）、`feedback_test.go`（6 个用例，覆盖空结果、全空列、前置通配符、相同结果、单格变化、列新增）。

前端：试跑结果区新增“诊断/反馈”入口，诊断结果按 error/warn/info 着色；治理弹窗新增“用户反馈”区块，可标记已修复或忽略。

边界：

- 诊断是规则引擎，不判断口径对不对；先把“为什么空、为什么慢、为什么整列空值”排除掉。
- diff 按行号逐格对比，不按业务主键对齐；换排序会产生假差异，比较前要固定 `orderBy`。
- 审批发布已落地（见第 17 节）：支持提交、通过、驳回、下线，并在发布时固化版本快照。
- 对话侧不暴露 `query_data` / `show_result`：模型只看到 `AnalyticsAsk` 一个工具，经 contracts → core handler → bootstrap 协议端口反向请求 Host，Host 再调用 Server-V2 的 `/api/v1/analytics/ask`，返回的 GenUI `card` 在聊天消息中渲染。

## 14. 真实库联调

2026-12-14 用 PostgreSQL 16.2 便携版在本机 `55432` 起了一次性实例（二进制放在 `C:\Work\_pgtest`，不进仓库），`000127`–`000130` 四个迁移全部执行成功。

集成测试：`reactor/analytics/postgres_integration_test.go`，默认跳过；设置 DSN 后运行：

```powershell
$env:ANALYTICS_TEST_DSN = "postgres://postgres@127.0.0.1:55432/postgres?sslmode=disable"
go test ./reactor/analytics -run TestAnalyticsPostgresIntegration -v
```

覆盖范围：四个迁移、数据源/数据集/字段/指标落库、QueryPlan 编译 → `validateSelect` → 只读执行、行级规则注入、隐藏列拒绝、置空列脱敏、查询记录（`dataset_id`/`plan`/结果快照）、反馈写入/查询/状态流转、诊断提示、同结果 diff。

HTTP 链路由 `http_integration_test.go` 覆盖（`httptest` + `RegisterAdmin`/`RegisterAgent`，库名 `analytics_it_http`）：建数据源、建数据集并自动起草字段、建指标、试跑、提交反馈、反馈列表与状态流转、诊断、diff、CSV 导出（BOM + 表头）、存可信问题、回归 1/1、行级规则 CRUD，以及 Agent 的 `/analytics/model` 与 `/analytics/query`。

联调发现并修复：`orderBy` 之前只认输出别名（业务名），传列名或指标名会报“排序字段不在本次查询结果中”。现在维度、时间字段和指标都同时注册列名、业务名、指标名，并补了回归用例 `TestCompileOrderByAcceptsColumnAndMetricName`。

仍未覆盖：真实登录态与中间件（`RequireAdmin`、审计、角色权限）、浏览器端页面交互；这些等接入真实环境再验。

## 15. P4 落地说明（自然语言问数）

`POST /api/admin/v1/analytics/ask` 与 `POST /api/v1/analytics/ask`，入参 `{question, dataSourceId?, datasetId?, modelId?, sessionId?}`，出参在试跑结果基础上增加 `question` 与命中的 `dataset`。

链路：

1. `plannerScope` 加载**已发布且配置了指标**的数据集，连同字段业务名、角色、指标口径拼成快照；草稿数据集直接拒绝（`dataset_draft`）。
2. `generatePlan` 把 today、问题、语义快照交给宿主文本模型，要求只输出 QueryPlan JSON；模型返回 `{"error":...}` 或空指标视为失败。
3. `resolvePlannerDataset` 按 id / 表名 / 业务名定位数据集，不允许多数据集歧义。
4. `runSemanticPlan` 复用试跑同一条编译执行链路：策略注入 → `validateSelect` → 只读事务 → 落 `analytics_query` + 结果快照。
5. 计划编译失败（`invalid_plan`）或模型输出非法（`plan_failed`）时，把错误回填给模型修正一次；数据库错误不重试，避免重复执行。

宿主接入：`extension.Services` 新增 `Chat extension.ChatFunc`，由 `app.go` 用现有 `knowledgeChat` 注入；`modelId` 留空时沿用宿主“第一个可用文本模型”的策略。扩展在未配置模型时返回 `model_unavailable`。

前端：管理页试跑弹窗顶部新增“用一句话提问”，调用 `/analytics/ask`，结果复用现有表格、诊断、反馈与导出。

测试：`planner_test.go` 覆盖围栏 JSON、错误对象、空指标、数据集解析、修正提示与无模型分支；`http_integration_test.go` 用 fake ChatFunc 验证“首次指标不存在 → 修正后成功”，并断言两次模型调用、问题与排序落到 SQL。

边界：

- 模型只负责选数据集与拼 QueryPlan，不生成 SQL；越权与方言差异仍由编译器兜底。
- 规划质量取决于语义模型的业务名与描述；同义词、字段漂移尚未做。
- 一次提问最多 2 次模型调用；慢模型受 90s 请求超时约束。
- 结果卡片已由服务端以 GenUI 树返回并可由共享渲染器展示；对话侧 `AnalyticsAsk` 工具已接入（契约/核心/bootstrap 协议端口 → 宿主 `AnalyticsPort` → Server-V2 `/api/v1/analytics/ask`），与管理页和 Agent HTTP 共用同一套编译执行与卡片生成。

## 16. P5 落地说明（权限目录、草稿拦截、规则主体）

权限目录新增五个权限点（`CatalogVersion = 2026-12-15.1`）：

| 权限码 | 覆盖 |
| --- | --- |
| `admin:analytics:read` | GET `/api/admin/v1/analytics/*`，含查询记录、诊断、diff、CSV |
| `admin:analytics:query` | POST `/analytics/{plan,ask}`（语义模型试跑与自然语言提问） |
| `admin:analytics:sql` | POST `/analytics/query`（直接只读 SQL 试跑，默认只授予平台管理员） |
| `admin:analytics:update` | 其余写操作：数据源、语义模型、行列规则、可信问题、反馈、回归、提交数据集审核 |
| `admin:analytics:approve` | POST `/datasets/{id}/{approve,reject,unpublish}`（通过、驳回或下线数据集） |

迁移 `000131_analytics_permissions` 给 `admin` 补默认授权，`000134_analytics_sql_permission` 补自由 SQL 权限，`000135_analytics_approve_permission` 补审批发布权限；已有部署升级后不会自动给 `group_admin`/`user` 开问数，需在角色权限页显式勾选。路由由 `RequireRoutePermission` 按 Method/Path 自动执法，无需在每个 handler 里重复判断。

查询快照读取边界：`GET /queries/{id}`、CSV 导出、诊断、diff 与“存为可信问题”仅允许查询执行者本人或平台管理员访问；非管理员不能借 `admin:analytics:read` 读取/导出他人快照绕过行列策略。Agent `/analytics/model` 只返回已发布数据集，并按当前用户策略过滤隐藏字段、引用隐藏列的指标与停用指标。

草稿拦截分两层：

- 管理面 `/analytics/plan` 仍允许管理员用草稿数据集预览，否则建模时没法试跑。
- Agent 面 `/analytics/query` 与 `/analytics/ask` 要求 `status=published`，未发布返回 `dataset_draft`。前端管理页的“一句话提问”也走已发布校验。

规则主体选择器：行级/列级规则的角色主体改为固定下拉（平台管理员/二级管理员/普通用户），用户主体仍填用户 ID；列表展示把角色码翻译成中文名，避免把 `admin` 拼错成 `platform_admin`。后端仍只接受 `role`/`user` 两类主体。

测试：`routes_test.go` 覆盖五条权限映射；HTTP 集成测试新增“草稿数据集走 Agent 查询返回 400 `dataset_draft`”，并在发布后验证 Agent 查询、自然语言提问与会话数据源绑定均可用。

## 17. P5 落地说明（审批发布、版本快照、字段漂移）

迁移 `000132_analytics_approval`：

- `analytics_dataset` 增加 `submitted_at/submitted_by/published_at/published_by/review_note`，状态约束改为 `draft/pending/published`。
- 新表 `analytics_dataset_version`：`dataset_id + version` 唯一，`snapshot jsonb` 保存发布时的数据集、字段、指标全量快照。

接口：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| POST | `/datasets/{id}/submit` | 草稿 → 待审核；要求至少 1 个字段、1 个启用指标 |
| POST | `/datasets/{id}/approve` | 待审核 → 已发布；事务内锁行、写版本快照 |
| POST | `/datasets/{id}/reject` | 待审核 → 草稿，可带审核意见 |
| POST | `/datasets/{id}/unpublish` | 已发布 → 草稿，保留历史版本 |
| GET | `/datasets/{id}/review` | 审批状态与提交/发布时间 |
| GET | `/datasets/{id}/versions` | 版本列表，含快照 |
| GET | `/datasets/{id}/drift` | 语义模型与物理表结构对比 |

`PATCH /datasets/{id}` 不再接受直接改 `status=published`，只能退回草稿；发布必须走审批流，避免绕过版本快照。

字段漂移检查复用 `loadSchema` 反射 `information_schema`，返回四类信息：物理表是否存在、模型有但库里没有的列、库里有但模型未覆盖的列、类型不一致的列。它只做结构对比，不做数据抽样。

前端：数据集详情新增“发布与版本”入口，弹窗内完成提交/通过/驳回/下线、查看版本历史、一键检查漂移；管理页状态徽标增加“待审核”。

测试：数据层与 HTTP 集成覆盖提交 → 发布（版本号 1、快照 5 字段 1 指标）→ 版本列表 → 漂移健康；另建一张表验证提交 → 驳回（状态回草稿、意见保留、无版本）。

边界：审批发布权限已拆为 `admin:analytics:approve`，模型维护者可用 `admin:analytics:update` 提交审核；但平台管理员默认同时持有提交与审批权限，仍可能是同一个人，若要强制双人复核需在权限分配上避免同一账号同时持有两者或再增加提交人≠审批人校验。版本只做快照与追溯，暂不支持一键回滚。

## 18. P6 第一步（MySQL 数据源：连接、反射、执行）

- 数据源模型新增 `kind`（`postgres` / `mysql`，空值按 `postgres` 处理）。创建数据源时可显式选择类型；未填端口时按类型补默认值（PostgreSQL 5432、MySQL 3306）。列表、详情和 PATCH 都会返回并保存 `kind`。前端“新建数据源”增加数据库类型下拉，切换类型时只在端口仍是默认值的情况下联动端口。
- 迁移 `000133_analytics_mysql_kind` 把 `analytics_data_source_kind_check` 从只允许 `postgres` 扩到 `postgres/mysql`。

连接层：

- PostgreSQL 继续用 `pgx`；MySQL 用 `go-sql-driver/mysql`，DSN 由 `mysql.Config` 生成，带 `parseTime=true`、`charset=utf8mb4`、5s 连接超时、15s 读写超时。
- `sslMode` 四档语义映射到 MySQL：`disable` 关闭 TLS，`require` 用 `skip-verify`（加密不校验证书），`verify-ca` / `verify-full` 用系统根证书校验。
- 每次查询单独开一个 `database/sql` 池，`MaxOpenConns=1`，用完即关，避免外部数据源连接堆积；这是连接隔离，不是全局并发限流。

并发限制：

- `queryLimiter` 同时限制全局与单个数据源：默认全局 8 条、单数据源 2 条，排队超过 5 秒返回 `429 query_busy`。
- 限流放在 `Service.executeQuery`，试跑、语义查询、自然语言问数、回归都走同一个入口；连接测试与结构反射不占用查询名额。
- 排队超时不会打业务库；释放逻辑用 `sync.Once`，重复调用不会多释放名额。

密钥策略：

- 仍以 `MONKEYAI_SECRET_KEY` 作为凭据加密主密钥；未配置时默认只告警，便于本地开发。
- 新增 `MONKEYAI_REQUIRE_SECRET_KEY=true`：未配置主密钥时直接拒绝启动，避免生产环境把模型、MCP、数据源密码明文落库。该开关是平台级策略，不只作用于问数。

结构反射：

- MySQL 走 `information_schema.columns`，`table_schema` 用数据源里的数据库名；不传 `schema` 参数时默认取该数据库，而不是 PostgreSQL 的 `public`。
- 返回的列类型用 `data_type`（如 `varchar`、`decimal`、`datetime`），与 PostgreSQL 反射保持同一粒度。

执行：

- 事务以 `ReadOnly` 开启，由驱动发送 `START TRANSACTION READ ONLY`；`SET SESSION MAX_EXECUTION_TIME` 作为尽力而为的超时设置，MariaDB 等不支持的版本忽略失败，交给 context 和 `ReadTimeout` 兜底。
- 查询统一包一层 `SELECT * FROM (...) AS _analytics_query LIMIT 1001`，最多返回 1000 行并标记截断。
- 列类型取 `ColumnTypes().DatabaseTypeName()`；`DECIMAL` 等由驱动返回 `[]byte`，沿用现有 `sanitize` 转成字符串，避免浮点精度损失。

守卫：

- `keywordView` 增加反引号处理，MySQL 的 `` `update` ``、`` `order` `` 这类列名不会被误判成写关键字；字符串、注释、美元引用的处理不变。

编译器：

- 新增 `compilePlanForKind`，按数据源类型选择方言；`compilePlan` / `compilePlanWithPolicy` 仍默认 PostgreSQL，既有调用与测试不变。
- 占位符：PostgreSQL 用 `$1`，MySQL 用 `?`。
- 标识符：PostgreSQL 用 `"..."`，MySQL 用反引号并转义内部反引号。
- 时间分桶：PostgreSQL 用 `date_trunc`；MySQL 用 `DATE_FORMAT` / `WEEKDAY` / `QUARTER` 组合后 `CAST(... AS DATETIME)`，支持 day/week/month/quarter/year。
- 行级规则：PostgreSQL 用 `(col)::text`，MySQL 用 `CAST((col) AS CHAR)`，参数仍走占位符，不在 SQL 里拼接用户值。
- 管理端“回归”和正式问数都通过 `runSemanticPlan` / `datasetRegression` 传入真实 `kind`，不会把 PostgreSQL 方言发到 MySQL。

依赖：

- 新增 `github.com/go-sql-driver/mysql v1.9.3`（附带 `filippo.io/edwards25519` 间接依赖）。这是接入 MySQL 协议的必要例外，无法用现有 `pgx` 替代。

测试：

- 单元测试覆盖类型归一化、默认端口、MySQL DSN 字段与 TLS 映射、反引号列名、MySQL 方言编译（占位符、标识符、时间分桶、行规则），以及全局/按数据源限流、排队超时、取消上下文。
- HTTP 集成测试额外验证占满数据源名额时试跑返回 `429 query_busy`。
- 集成测试 `mysql_integration_test.go` 通过 `ANALYTICS_MYSQL_DSN` 开关运行，覆盖连接测试、结构反射、聚合查询、1000 行截断、只读事务拒绝 DELETE，以及“语义模型 → MySQL 方言编译 → 执行”的完整链路。本轮用 MariaDB 11.4.14 便携版验证。

本步边界（留到第二步）：

- 指标表达式是用户手写的 SQL 片段，跨库时仍要按目标库语法写；平台不做表达式翻译。
- 只做了 MySQL 协议复用，没有针对 Doris 做回归；前端文案写成“MySQL / Doris”只表示协议兼容，不代表已验证。
- `MAX_EXECUTION_TIME` 在 MariaDB 上会设置失败并被忽略，实际超时依赖 context 与 `ReadTimeout`；MySQL 5.7.8 及以上才支持该变量。
- 限流是单进程内的内存信号量，多副本部署时每个实例各自计数；需要全局限流时要换成 Redis 或在网关层做。
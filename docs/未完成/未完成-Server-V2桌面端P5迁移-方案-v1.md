# Server-V2 桌面端 P5 迁移方案 v1

> 状态：核心链路已接入生产装配（2026-11-28）。前置批次 1–3 已完成 Server-V2 端能力补齐；
> 本文冻结桌面端从旧 `server/` 迁移到 Server-V2 原生 API 的契约与顺序。

## 1. 目标与边界

- 桌面端不再依赖旧 `reactor-server` 的 JWT、gateway token、`/me/*`、`/desktop/*` 契约。
- 登录改为浏览器 OAuth 2.1 + PKCE 回环回调；模型调用改为 `model:invoke` API Key。
- 保留 `workspaceIdentity`、owner/lease、手机远控 relay；它们不属于企业管理面迁移。
- 旧实现保留为回退分支，直到新链路完成 E2E 后再删除。

## 2. 认证链路

```text
Desktop                 系统浏览器                    Server-V2 control
  │ 启动 127.0.0.1 随机端口回环服务                      │
  │ 生成 state + PKCE verifier/challenge                  │
  │ openExternal(/oauth/authorize?client_id=monkeyai-desktop
  │   &redirect_uri=http://127.0.0.1:PORT/oauth/callback
  │   &response_type=code&code_challenge=...&state=...)  │
  │                         │ 登录/授权                   │
  │ ◄───────────────────────┴── code+state ──────────────┤
  │ POST /oauth/token (authorization_code + code_verifier)│
  │ ◄──────────────── access_token / refresh_token ──────┤
  │ GET /api/auth/v1/profile                              │
  │ POST /api/v1/api-keys {scopes:["model:invoke"]}       │
  │ ◄──────────────── api_key（只显示一次）───────────────┤
```

- `client_id`：`monkeyai-desktop`；回环地址必须是 `http://127.0.0.1:<port>/oauth/callback` 或 `http://localhost:<port>/oauth/callback`。
- access token 用于 `/api/v1/*`；refresh 失败即要求重新登录，禁止静默降级。
- API Key 存 `ICredentialService` 的独立键；模型请求由 Host 现场解析，不写进 provider 配置文件。
- API Key 默认 90 天；401 时用 access token 轮换/新建，并更新凭据库。

## 3. 接口映射

| 能力 | 旧桌面端 | Server-V2 |
| --- | --- | --- |
| 登录 | `POST /auth/login` | 浏览器 `/oauth/authorize` + `POST /oauth/token` |
| 刷新 | `POST /auth/refresh` | `POST /oauth/token` `grant_type=refresh_token` |
| 登出 | `POST /auth/logout` | `POST /oauth/revoke` + 清本地凭据 |
| 用户资料 | `GET /me` | `GET /api/auth/v1/profile` |
| 网关令牌 | `POST /auth/gateway-token` | `POST /api/v1/api-keys`（`model:invoke`） |
| 模型目录 | `GET /v1/models` | `GET /api/v1/models`（含 `model_gateway.base_url`） |
| 模型调用 | `/v1/chat/completions|messages` | 同路径，`Authorization: Bearer <mk_...>` |
| 技能 | `/me/skills*`、install/favorite | `GET /api/v1/skills`、`/resources/resolve`、技能用户态 |
| 专家 | `/me/agents*` | `GET /api/v1/experts`、`/{id}/manifest`、专家用户态 |
| 套件 | `/me/bundles*` | `GET /api/v1/bundles`、`POST /{id}/install` |
| 额度 | `/desktop/quota/me` | `GET /api/v1/billing/account` |
| 用量 | `/desktop/usage/summary` | `GET /api/v1/billing/entries` |
| 策略 | `/desktop/policy` | `GET /api/v1/desktop/policy` |
| 审计 | `/desktop/audit/batch` | `POST /api/v1/desktop/audit/batch`（仅工具/审批；模型由网关记账） |
| 更新 | `/api/v1/releases/*` | 同路径（公开） |
| 反馈 | `/api/v1/feedback/ticket` | `POST /api/v1/feedback` + `/feedback/{id}/messages` |
| 知识库 | `/v1/kb/*` | `/api/v1/kb/*` |

## 4. 模型与 Provider

1. `GET /api/v1/models` 读取 `models`、`total_count`、`model_gateway.base_url`。
2. 只把 `kind=chat`（或历史兼容的无 kind）写进会话模型下拉；embedding/image/video 不混入。
3. 写入企业 provider 时继续使用哨兵 `isReactorServerManagedApiKey`，真实 API Key 存凭据库。
4. 模型配置映射：
   - `id` → provider model id
   - `display_name`、`context_window_tokens`、`max_output_tokens`
   - `supports_vision`、`supports_reasoning`
   - `protocol`：`openai_chat_completions` / `openai_responses` / `anthropic`
5. 模型目录同步必须单飞 + 尾随一次，避免旧快照覆盖新目录。

## 5. 资源同步

- `GET /api/v1/resources/resolve` 返回当前用户可见的规则/技能/专家/连接器清单与版本。
- 技能包：`GET /api/v1/skills/{id}/package`；专家 manifest：`GET /api/v1/experts/{id}/manifest`。
- 用户态：`GET /api/v1/skills/state`、`/experts/state`；安装/收藏/启用走新模块接口。
- 本地物化目录使用 `server-skills`/`server-agents` 现有目录约定，但版本键改为资源 revision/ETag。

## 6. 策略、额度、反馈、更新

- 策略：登录后拉 `/api/v1/desktop/policy`，缓存到 `desktop-policy.json`；CLI 强制点继续读缓存。
- 额度：`/api/v1/billing/account` + `/entries`；低余额提示用 `/api/v1/billing/alerts`。
- 反馈：新建 `POST /api/v1/feedback`，线程 `GET/POST /api/v1/feedback/{id}/messages`。
- 更新：公开 `GET /api/v1/releases/electron/manifest`，产物支持 Range；旧版客户端切换前必须先上线。
- 审计：只上报工具/审批/策略事件；模型调用由 proxy 写 `model_calls`，不得重复计费。

## 7. 实施顺序

1. 新增 `packages/services/src/server-v2/`：OAuth PKCE、token 存储、API Key、profile、models。
2. 登录 UI 改为“浏览器登录 + 回环回调”，保留旧登录作为 feature flag 回退。
3. 模型目录/Provider 同步与 CLI 运行时 API Key 注入。
4. 资源 resolve + 技能/专家用户态 + 套件。
5. 额度/策略/反馈/更新。
6. 删除旧 `reactor-server` 接线，跑 E2E：登录、刷新、401 轮换、chat/messages、技能/专家、额度、策略、更新、反馈。

## 8. 验收

- 浏览器回环登录成功，refresh 轮换，登出撤销。
- API Key 创建/轮换/撤销；模型调用 200；401 自动轮换一次。
- 模型目录正确写入 provider，聊天可选模型；旧 provider 不重复。
- 技能/专家/套件按授权下发，用户态可安装/收藏/启用。
- 额度/流水/告警、策略缓存、反馈线程、更新检查均可用。
- 无令牌/API Key 落配置文件；日志不含凭据。

## 9. 待补

- `api/agent.yaml` 尚未包含批次 1–3 的 Reactor 路由，需要补契约后再生成客户端类型。
- Agent API 的真实 OAuth Bearer 链路尚未做浏览器外 E2E。
- 旧 `/v1/models`、`/v1/embeddings`、`/v1/rerank` 是否保留为兼容端点待产品确认。
- 技能市场的 `use` 计数、experts favorite/featured、`/api/v1/resources/resolve`、
  `/api/v1/me/permissions`、`/api/v1/billing/alerts` 已封装但客户端无调用方（非回归：
  旧桌面端同样没有这些调用；接入属增强，不属收口）。
- 反馈三件套（`/api/v1/feedback*`）客户端未接线：旧桌面端从未有过反馈上报链路，
  端点已就绪，属新功能接线而非缺口回归。

### 9.1.1 2026-11-28 适配缺口收口（对照旧服务端 226 条路由全面盘点后）

- **B1 自动更新**：无需改码。桌面 `ManifestUpdateProvider` 本就请求
  `/api/v1/releases/electron/manifest`（与 V2 updates 模块同路径），endpointOrigin
  指向自建 V2 即生效；非法平台返回 400 已实测（路由与校验链路可用）。
- **A1 月度用量**：V2 新增 `reactor/usagesummary` 模块
  （`GET /api/v1/desktop/usage/summary?groupBy=model&from&to`，聚合 `model_calls`
  按 `models.model_id` 分组，响应形状对齐旧 `ReactorUsageSummary`）；桌面
  `getUsageOverview` 接入后 `monthTokens` 恢复服务端权威值，`percent/quotaExceeded`
  按 `policy.quota.monthlyTokenLimit` 计算。`myQuota` 保持 `null`：V2 额度是积分
  口径（billing_quotas.credits_per_cycle），不冒充 token。真实数据实测通过
  （本机有 E2E 调用记录时返回非零聚合）。
- **A2 自助改密**：V2 适配器新增 `openChangePasswordPage()`（打开
  `${serverUrl}/change-password`）；账号设置页「修改密码」卡在 V2 模式退化为
  「前往网页修改密码」按钮（`useReactorServer` 按 `in` 探测能力），旧 JWT 模式
  表单不变。内嵌表单直抛 Unsupported 的死路已消除。
- **A3 技能更新徽标**：迁移 000096 新增 `user_skill_state.installed_at`；安装/重装
  （含套件）写入，`/skills/*` 响应携带 `state.installedAt` 与 `contentUpdatedAt`
  （`skills.updated_at`）。桌面映射 `hasUpdate = installed && contentUpdatedAt >
  installedAt`；sync 每轮本就重写技能文件（内容始终最新），对启用技能在重写后调用
  install 归位 installed_at（legacy /refresh 语义），徽标随之复位。
- **B2/B3 定性**：反馈三件套与 use/enabled/featured 统计为「旧端未接线」，
  不构成回归；后续按增强单独立项。

### 9.1 2026-11-28 夜间实施结果

- `node.ts` 默认装配 `createServerV2Service`；`ZCODE_REACTOR_SERVER_API=legacy` 才回退旧 JWT。
- 登录页 `loginMode=oauth` 时只显示服务端地址 + 浏览器登录；强制改密自动打开 Web 改密页并清本地会话。
- 模型目录按 `protocol` 拆分三个企业 provider；专家预设模型解析到对应 provider。
- 技能/专家同步器切到 V2，真实 OAuth 下完成 ZIP 解包落盘、manifest 物化、安装/卸载/启停 E2E；
  `curation.autoInstall` 幂等自动安装，用户卸载后由服务端 dismissal 阻止再次装回。
- 知识缓存同步改走 `/api/v1/{standards,terminology,rule-libraries}`；反馈兼容路由使用 V2 Bearer。
- 网关真实 E2E 覆盖 `/v1/chat/completions`、`/v1/responses`、`/v1/messages` 及 chat → Anthropic 转换。
- 托管 MCP 改走 V2 connectors gateway：按需创建 `mcp:invoke` Key，URL 为
  `/mcp/connectors/{id}`，登出撤销；真实 MCP initialize E2E 通过。
- CLI 模型请求 401 会以 `model-auth-rejected` 触发 Host 轮换企业 Key，并只重试一次；
  非账号 provider 有 refresh hook 时同样最多重试一次。

## 10. 已完成的接口预检（2026-11-28）

用本机 control `:8800` + PostgreSQL 真实库，向 `oauth_grants`/`oauth_tokens` 注入一次性
测试 token（未改业务代码），以 `Authorization: Bearer` 调用：

- `GET /api/v1/me` → 200，身份正确。
- `GET /api/v1/models` → 200，返回 `models/total_count/model_gateway`。
- `POST /api/v1/resources/resolve` → 200，返回 `available/rules/skills/connectors/issues/version`。
- `GET /api/v1/skills`、`/experts`、`/skills/state`、`/experts/installed`、`/bundles` → 200。
- `GET /api/v1/billing/account`、`/billing/entries`、`/billing/alerts` → 200。
- `GET /api/v1/desktop/policy` → 200，返回 `policy`。
- `POST /api/v1/api-keys` → 201，返回 `mk_` 前缀；`DELETE /api/v1/api-keys/{id}` → 204。
- `POST /api/v1/feedback`、`/feedback/{id}/messages` 待接入客户端后再做完整线程 E2E。

这证明桌面端 P5 所需的主干 Agent API 鉴权与响应形状已可用；尚未覆盖的部分是浏览器
OAuth 回环、refresh 轮换、API Key 401 自动轮换与桌面端实际装配。

## 11. P5 适配器边界（2026-11-28 实现对齐）

- **profile**：以 `GET /api/v1/me` 为准，不使用旧 `/api/auth/v1/profile`。V2 用户仅返回
  `id/name/email/role/must_change_password`；适配器把
  `must_change_password` 映射为 `mustChangePassword`，部门字段因 V2 无等价值返回 `null`。
- **浏览器 OAuth**：桌面登录改由 host 启动 `loginServerV2WithLoopback`，经系统浏览器完成
  OAuth 2.1 + PKCE；旧内嵌账号密码表单字段不再参与 V2 登录。refresh 使用滚动轮换，
  并发只刷新一次；refresh 失败只能要求重新登录，禁止回退旧 JWT/gateway-token。
- **MCP**：旧 relay 仍不存在；适配器改用 V2 connectors gateway，按需创建独立
  `mcp:invoke` Key，并注入 `/mcp/connectors/{id}`。`getManagedMcpRelayAuth()` 仍返回
  `null`，不再作为托管 MCP 的主路径。
- **direct 模型**：V2 `/api/v1/models` 不下发旧 `direct_base_url`、`direct_api_key`、
  `provider_name`，因此适配器不创建直连 provider，所有聊天模型统一走
  `model_gateway.base_url`。provider overlay 的 `api.type` 是 provider 级，所以适配器按
  `openai_chat_completions` / `openai_responses` / `anthropic` 拆分企业 provider。
- **改密**：V2 改密接口依赖浏览器会话 + CSRF；登录发现 `mustChangePassword` 时自动打开
  `/change-password` 并清本地令牌，避免进入无法完成的桌面表单门禁。
- **用量**：billing account/entries 只提供积分与流水，没有旧 usage summary 的 token 聚合；
  适配器保留 `monthTokens/percent/myQuota = null`，通过 `getBillingSnapshot()` 暴露账单事实。

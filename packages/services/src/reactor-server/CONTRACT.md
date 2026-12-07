# reactor-server

桌面端企业接入模块。旧 `reactorServer*` 仍服务旧 JWT/gateway-token 契约；
`serverV2Auth.ts` / `serverV2Client.ts` 是迁移到 Server-V2 OAuth + API Key 的新链路。

不变量：

- access/refresh token 与 API Key 只由 host 持久化到 `ICredentialService`，不写 provider 配置文件。
- OAuth 回调只接受 `127.0.0.1` 回环地址、`/oauth/callback` 路径和匹配的 `state`；一次登录只消费一个 code。
- refresh 轮换必须保存新 refresh token；refresh 失败只能要求重新登录，不静默降级。
- 模型请求使用的 API Key 每次由 Host 现场解析；provider 里只保留哨兵值。
- Server-V2 的模型/资源/额度事实由服务端持有；本模块只做读取、缓存和命令转发。
- 回环回调页由 Host 独占渲染，成功页明确区分「授权已接收」与「桌面端完成登录」；
  不显示授权码，成功与失败均提供返回 Reactor 的按钮，失败页保留重试指引。
  页面采用中性背景、单一品牌强调、轻量状态动画，并适配明暗主题、窄屏和减少动态效果。

与其它模块的交集：

- `node.ts` 负责装配 host 侧服务、凭据库、provider 设置和浏览器打开动作。
- `packages/ui` 只通过服务描述符读取状态与发起登录/刷新，不直接拼接 OAuth URL。
- CLI 运行时只从 Host 获取解析后的 API Key，不读取凭据库。

## Server-V2 原生适配器（P5）

`serverV2Service.ts` 实现现有 `IReactorServerService`，并已由 `node.ts` 默认装配。
只有显式设置 `ZCODE_REACTOR_SERVER_API=legacy` 时才回退旧 JWT/gateway-token 实现；
同一进程不会在登录失败后自动降级。

### 状态所有者

```text
OAuth 浏览器
  → loginServerV2WithLoopback
  → ServerV2Service（唯一写入口）
      ├─ ICredentialService: reactor:v2:*
      ├─ IProviderSettingsService: 现有企业 provider overlay
      ├─ reactorPolicyCache: desktop-policy.json
      └─ ReactorUsageReporting: audit-outbox.jsonl
```

- V2 access/refresh token 只写 `reactor:v2:tokens`，不覆盖旧的 `reactor:accessToken` /
  `reactor:refreshToken`；API Key 只写 `reactor:v2:modelApiKey`，真值不进入 provider 配置。
- 企业 provider 继续使用 `REACTOR_SERVER_PROVIDER_NAME`、哨兵
  `managed-by-reactor-server` 和 `reactor:providerId` 锚点。provider 仍是唯一的模型
  overlay 事实，本适配器不新增第二套 provider 配置。
- 策略缓存仍写现有 `desktop-policy.json`，用量/审计仍走现有 outbox，不复制本地资源目录。

### 时序与失败语义

```text
login
  → OAuth tokens
  → 持久化 V2 token
  → GET /api/v1/me
  → mustChangePassword? 结束登录并交给阻断式改密流程
  → POST /api/v1/api-keys (model:invoke)
  → GET /api/v1/models
  → 写 enterprise provider
  → 拉策略 + 启动用量/审计上报

401 on Agent API
  → refresh 单飞（滚动保存新 refresh）
  → 原请求仅重试一次
  → 仍 401 / refresh 失败：清 V2 会话并要求重新登录，绝不回退旧实现或直连上游
```

### 接口映射

| 旧接口能力                 | Server-V2 适配                                                                                |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `login`                    | OAuth 2.1 + PKCE 回环；`username` / 密码字段不参与 V2 登录；首次改密自动打开 Web 改密页       |
| `getStatus`                | V2 token 过期时静默 refresh 探测；不读旧 JWT                                                  |
| `profile`                  | `GET /api/v1/me`，`must_change_password` → `mustChangePassword`                               |
| `syncModels`               | `GET /api/v1/models`，仅 `kind=text`/`chat` 或缺省 kind；按协议拆分企业 provider              |
| `resolveGatewayAuth`       | 现场读 `reactor:v2:modelApiKey`，不缓存、不落 provider                                        |
| `refreshPolicy`            | `GET /api/v1/desktop/policy`，写既有策略缓存；401 明确失败                                    |
| `getUsageOverview`         | 策略 quota + 本地上报状态；另暴露 `getBillingSnapshot()` 读取 account/entries                 |
| `flushUsageReports`        | 现有 outbox → `POST /api/v1/desktop/audit/batch`（按 V2 单批 200 条切片）                     |
| `getManagedMcpRelayAuth`   | 旧 relay 固定 `null`；托管 MCP 改由 `getManagedMcpConnection()` + `/mcp/connectors/{id}` 注入 |
| skills / experts / bundles | 已由 V2 专用同步器接入 `withSession()`，落盘接口与旧同步器一致                                |

### V2 无等价或需后续产品/UI 决策

- 旧内嵌账号密码表单不再等价：`loginMode=oauth` 时 UI 只保留服务端地址和“浏览器登录”。
  登录发现 `mustChangePassword` 时自动打开 `/change-password` 并清本地会话。
- `changePassword`：OAuth 会话仍抛 `ServerV2UnsupportedError`，必须跳网页（V2 改密端点
  要求浏览器会话与 CSRF）；密码会话走 `/auth/change-password`，服务端吊销旧会话后用保存的
  账号名与新密码自动重登，保持「无需重新登录」契约。
- V2 不提供旧 `direct_base_url` / `direct_api_key` / `provider_name` 下发，所有聊天模型
  统一走 `model_gateway`；适配器不伪造直连 provider。
- V2 billing account/entries 以积分/流水为主，不把积分换算成 token；账单事实通过
  `getBillingSnapshot()` 单独暴露。`monthTokens` 走 `/api/v1/desktop/usage/summary`，
  `myQuota` 走 `/api/v1/desktop/quota/me`（桌面策略 `monthlyTokenLimit` 作分母、当月
  `model_calls` 作分子，同源）；取不到时仍诚实回落 null。
- `/api/v1/me` 增补 `groups`；适配器把第一个分组映射为 `deptId`（UUID 字符串）与
  `deptPath`（组名），不伪造数字部门 id。
- V2 未提供旧 MCP relay 数据面；适配器不再伪造 relay 凭据，而是按需创建独立
  `mcp:invoke` Key，并把策略中的托管连接映射到 `/mcp/connectors/{id}`。
- 模型目录未下发的能力按 `false`/缺省处理，不猜测为 true。provider overlay 的
  `api.type` 是 provider 级字段，因此按 `openai-chat-completions` /
  `openai-responses` / `anthropic-messages` 拆分企业 provider，并按模型解析实际 provider。

# Server-V2 MCP 凭据加密 spec v1

> 状态：实施中（2026-11-28）
>
> 目标：把 MCP 连接器静态凭据接入与模型密钥相同的 AES-256-GCM 信封加密，
> 消除数据库中可直接读取的 OAuth 客户端密钥、认证 Header、OAuth access/refresh token。

## 1. 边界

- 加密层复用 `internal/secret`：`enc:v1:<nonce>:<ciphertext>`，AES-256-GCM，
  主密钥只从 `MONKEYAI_SECRET_KEY` 读取。
- 不改变 MCP 对外 API 的响应契约：Header 名称可以展示，Header 值永不返回；
  OAuth 客户端密钥和 token 继续属于 hidden 字段。
- 加密是存储层能力，不改变无法读取旧明文数据的兼容语义：未带 `enc:v1:` 前缀的值
  继续按明文读取，并在启动迁移时原地加密。
- 未配置 `MONKEYAI_SECRET_KEY` 时保持现有明文行为，只记录启动警告，便于本地开发；
  生产环境必须配置。
- 不新增表、不新增迁移。加密字段仍在现有列中，避免改上游 schema 和 sqlc 生成物。

## 2. 状态所有权

| 状态 | 所有者 | 存储 | 读取方 |
| --- | --- | --- | --- |
| MCP OAuth 客户端密钥 | control | `connectors.oauth_client_secret` | MCP OAuth token 交换 |
| HTTP Header 值 | control | `connector_credentials.http_headers` JSONB 的 value | MCP 工具发现、调用、连接测试 |
| OAuth access token | control | `connector_credentials.oauth_access_token` | MCP 工具调用 |
| OAuth refresh token | control | `connector_credentials.oauth_refresh_token` | 刷新 access token |

唯一写入路径：

- 连接器保存/OAuth 动态注册：`mcp` 模块。
- 凭证保存/OAuth 回调/刷新：`mcp` 模块。
- 历史数据：启动时 `EncryptExisting`。

不允许在 API handler 之外的临时对象里长期保存解密结果；解密只发生在即将使用凭据的
短路径内，使用后不写回资源视图。

## 3. 存储格式

### 3.1 OAuth 客户端密钥

`connectors.oauth_client_secret` 直接存单个信封字符串。

### 3.2 Header

只加密 Header value，保留 Header name：

```json
{
  "Authorization": "enc:v1:...",
  "X-Api-Key": "enc:v1:..."
}
```

这样 `header_names`、连通性测试和空值保留逻辑仍可用，且 API 不会泄露值。

### 3.3 OAuth token

`oauth_access_token`、`oauth_refresh_token` 各存单个信封字符串。空字符串保持空。

## 4. 读写规则

1. 写入前调用 `secret.Seal`；已带 `enc:v1:` 的值幂等跳过。
2. 仅在实际发起 OAuth 交换、刷新或 MCP HTTP 请求前调用 `secret.Open`。
3. 状态判断只用“是否为空”和过期时间，不需要解密 token；避免无谓扩散。
4. 解密失败必须返回明确错误，不能把密文当作凭据发给上游，也不能静默降级。
5. 日志不得包含 Header 值、客户端密钥或 token；错误信息使用固定文案和字段名。

## 5. 启动迁移

新增 `mcp.EncryptExisting(ctx, pool)`：

- 扫描 `connectors.oauth_client_secret`、`connector_credentials.http_headers`、
  `connector_credentials.oauth_*_token`。
- 只处理非空且不带 `enc:v1:` 前缀的值。
- 单行单事务更新；任一行失败返回错误，阻止服务在“以为已加密”的状态下启动。
- 返回加密行数，日志只记录数量。
- 幂等：重复启动不重复加密。

启动顺序：`secret.ConfigureFromEnv` → `mcp.EncryptExisting` → 注册 MCP 模块。

## 6. 验收场景

- 配置合法 32 字节密钥后保存 Header 凭证，库内 JSON value 为 `enc:v1:`，
  接口只返回 Header 名称。
- 配置 OAuth 客户端和 token 后，库内相关列均为 `enc:v1:`。
- MCP 工具发现/调用使用解密后的 Header；OAuth access token 失效时能用解密后的
  refresh token 刷新，并把新 token 重新加密落库。
- 不配置密钥时，保存/读取行为与当前版本一致。
- 启动迁移把历史明文一次加密；第二次启动加密数为 0。
- 密钥错误/密文损坏时请求失败且不把密文发往上游；数据库原值不被覆盖。
- `go build ./...`、`go vet ./...`、`go test ./internal/mcp ./internal/secret ./internal/app` 通过。

## 7. 风险

- 由于列仍是 text/JSONB，直接 SQL 查询会看到密文；这属于预期，运维排障不得尝试
  在 SQL 中解密。
- 主密钥轮换不在本期范围；轮换需要重新加密全量密文，另行设计。

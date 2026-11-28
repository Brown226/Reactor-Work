# OpenAI Embeddings 模型网关

状态：implemented。适用于 `POST /v1/embeddings`，不改变知识库内部的
`model.EmbedText` 单文本路径。

## 目标与边界

- 旧知识库和 OpenAI SDK 需要继续使用 `model:invoke` API Key 调用批量向量模型。
- 公网入口、模型可见性、User-Agent 门禁、协议校验、网络策略、计费与
  `model_calls` 必须复用现有模型代理，不为 embeddings 另建鉴权或计费旁路。
- 上游响应原样转发；非 2xx 不转换为成功。代理只在不改变状态码的前提下记录用量。
- 不新增表或迁移。`/v1/models` 仍由 control 的
  `reactor/gatewaycompat` 提供，embeddings 占位路由删除。

## 所有者与请求流

| 状态/动作 | 唯一所有者 |
| --- | --- |
| 公网 `/v1` 分流 | `web/nginx.conf` 与 `internal/app/plane.go` |
| API Key、UA、模型可见性、协议 | `internal/proxy` + `model.Service.Resolve` |
| 批量输入校验 | `internal/proxy` |
| 上游请求、网络策略、TLS/系统代理 | `internal/proxy` |
| 计费预留与结算 | `internal/billing`，经 `app.modelBilling` 适配 |
| 调用记录 | `internal/billing` 的 `model_calls` 或自配模型的 `model.RecordCall` |

```text
client
  -> nginx: /v1/embeddings
  -> proxy role
  -> UA allowlist
  -> API key(model:invoke) + model visibility
  -> protocol=openai_embeddings + input validation
  -> billing reservation (outputless model)
  -> upstream BaseURL/embeddings (model id rewritten)
  -> upstream status/body passthrough
  -> usage parser (prompt_tokens, total_tokens)
  -> model_calls + billing finish
```

## 接口契约

`POST /v1/embeddings`

- 鉴权：沿用 `X-Api-Key` 优先于 `Authorization: Bearer`；scope 为
  `model:invoke`。鉴权失败仍是 401。
- UA：沿用 `MONKEYAI_GATEWAY_USER_AGENTS` 大小写敏感包含匹配。
- 模型：使用 `model_id@uuid`；必须对当前用户可见，且模型协议必须是
  `openai_embeddings`。类型或协议不匹配返回 400。
- 请求体：JSON 对象，最大 32 MiB。
- `input` 支持：
  - `string`
  - `string[]`，最多 2048 项
  - `number[]`，最多 8192 个整数 token
  - `number[][]`，最多 2048 个输入，每个最多 8192 个整数 token
- 非空字符串和空数组无效；混合数组、浮点 token、负数 token、`null` 和
  其他类型返回 400。错误体使用 OpenAI 风格 `error` 对象，并带 `param`。
- 明确拒绝 `stream: true`。成功响应不做流式改写。
- 除 `model` 外不新增、不删除上游参数；`model` 改写为模型的真实上游 ID。
- 上游路径为模型 BaseURL 下的 `/embeddings`，继续使用现有网络策略、
  系统代理和 TLS 行为。
- 上游 4xx/5xx 的状态码和响应体原样返回。
- 成功响应保留上游 `data` 顺序与 `index`，并保留 `usage`。代理不构造或
  补齐向量。

限制常量：

| 限制 | 值 |
| --- | --- |
| 请求体 | 32 MiB |
| 批量输入数 | 2048 |
| 单个 token 数组 | 8192 |
| token 值 | 0..2147483647 的整数 |

## 计费与用量

Embedding 是“无输出 token”模型：协议定义只有 prompt/input tokens，
`total_tokens` 应与 prompt tokens 一致；`output_tokens` 固定为 0。

计费适配器把模型类型信息传入 `billing.Request`：

- `Outputless=true` 只表示该模型没有输出 token，不按 URL 特判。
- 对 outputless 模型，不再要求 `advanced_config.context_window_tokens` 和
  `max_output_tokens`；这两项不是向量模型的协议字段。
- 预留按请求 `input` 的 JSON 原始字节数加固定余量作为输入 token 上界。
  该上界只用于冻结额度，结算仍使用上游返回的 prompt tokens。
- 快照价格将 output 单价置 0；既有 chat/responses/messages 的输出上限和
  输出计费逻辑不变。
- 响应 `usage.prompt_tokens` 记录为 input tokens，`total_tokens` 用于一致性
  校验，`output_tokens` 写 0。成功且用量可信时交易进入正常结算；
  缺失或冲突的 usage 保留 unknown，不伪造零费用成功。

时序：

```text
proxy                         billing                    upstream
  | Begin(outputless,inputBound) |                          |
  |----------------------------->| reserve input upper bound|
  |                              |                          |
  | POST /embeddings -------------------------------------->|
  |<------------------------------------ status + body -----|
  | parse prompt/total, output=0 |                          |
  | Finish(actual usage) ------->| charge actual input      |
  |                              | upsert model_calls       |
```

## 入口分流

`/v1/embeddings` 是执行面路由，必须在 `internal/app/plane.go` 和
`web/nginx.conf` 中同时加入 proxy 分流。control 不再注册该路径；`/v1/models`
仍由 control 提供，`/v1/rerank` 已由后续 rerank 设计接入同一执行面。

## 验收

1. 路由注册测试覆盖 `POST /v1/embeddings`，并验证 plane 与 nginx 清单一致。
2. 代理测试覆盖四种 `input` 形状、批量/数组/请求体限制、错误体、协议不匹配、
   UA/API Key、模型名改写、上游 4xx/5xx 透传。
3. 用量测试覆盖 `prompt_tokens`/`total_tokens`、`output_tokens=0`、缺失 usage
   的保守处理，以及 chat/responses/messages 回归。
4. 计费测试使用没有 `context_window_tokens`/`max_output_tokens` 的 embedding
   模型，确认不会返回 `model_limits_required`，并验证 `model_calls` 与交易用量。
5. `go test ./internal/proxy ./reactor/gatewaycompat ./internal/app`、
   `go test ./...`、`go vet ./...`、`go build ./...` 通过（集成测试按数据库
   环境执行，未执行时明确标注）。

## 非目标

- 不修改 Web 管理台、知识库业务或向量模型探测逻辑；rerank 由独立设计补齐。
- 不新增数据库迁移。
- 不把 embedding 结果缓存、分批重试或自动拆包；客户端仍需遵守批量上限。

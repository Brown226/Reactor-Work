# Server-V2 重排序网关（Rerank）设计

> 状态：实现中（2026-11-28）

## 1. 目标与边界

补齐旧版网关的 `POST /v1/rerank` P1 能力：

- 模型目录新增 `kind=rerank`、`protocol=cohere_rerank`，由管理台创建、测试、启停和授权。
- 只允许启用且对调用者可见的 rerank 模型执行；对话、向量、生图和视频模型不能借
  `/v1/rerank` 绕过协议校验。
- 请求体原样转发到模型 `base_url` 的 `/rerank`，仅按模型记录重写 `model`；不归一化
  Cohere/Jina 的 `top_n`、`documents`、`results` 等字段。
- 复用 `model:invoke` 密钥校验、User-Agent 允许列表、模型可见性、网络代理、TLS 校验、
  计费预留/结算、`model_calls` 用量记录。
- 上游 4xx/5xx 原样返回，不把失败改写成 200。

不在本设计内：embeddings、KB、管理台整体改版、跨协议回执转换、备用模型 failover。

## 2. 状态所有者

| 状态 | 所有者 | 说明 |
| --- | --- | --- |
| 模型类型、协议、地址、密钥、授权 | `models` 表（`internal/model`） | rerank 记录不可被其他协议端点复用 |
| 调用身份与 scope | `apikey` / `model:invoke` | 与聊天、向量同一套调用密钥 |
| 上游请求与回执状态 | `internal/proxy` | 只决定路由、重写 model、透传状态码 |
| 预留、结算、账本 | `internal/billing` | rerank 是无输出模型，按输入上界预留 |
| 调用明细 | `model_calls` | 输入 token、输出固定 0、结果/错误码 |

## 3. 请求与协议

### 3.1 管理 API

创建/更新模型时提交：

```json
{
  "model_id": "BAAI/bge-reranker-v2-m3",
  "display_name": "BGE Reranker",
  "kind": "rerank",
  "protocol": "cohere_rerank",
  "provider": "passthrough",
  "base_url": "https://api.example.com/v1",
  "api_key": "...",
  "credit_multiplier": 1,
  "authorization": { "group_ids": ["..."], "user_ids": [] }
}
```

- `advanced_config` 必须为空；不要求上下文窗口或最大输出 token。
- `image_config`、`image_pricing`、`video_config`、`video_pricing`、
  `embedding_config` 必须为空。
- `POST /api/admin/v1/models/{id}/probe` 对 rerank 使用
  `{query:"ping", documents:["ping","pong"], top_n:1}`，只有上游返回非空
  `results` 或 `data` 才判定为有效。

### 3.2 执行端点

`POST /v1/rerank`：

```json
{
  "model": "BAAI/bge-reranker-v2-m3@<model-record-id>",
  "query": "如何申请年假",
  "documents": ["文档 A", "文档 B"],
  "top_n": 1
}
```

- 入站请求体只做 JSON 对象与 `stream` 校验；`stream:true` 返回 400
  `rerank_stream_unsupported`。其余字段交给上游判断。
- 模型解析后若记录协议不是 `cohere_rerank`，返回 400 协议不匹配，不请求上游。
- 转发路径为 `base_url` + `/rerank`；`model` 重写为模型记录的 `model_id`。
- 出站请求带 `Authorization: Bearer <upstream key>` 与 `X-Api-Key`，并沿用代理的
  网络代理、TLS 与网络黑名单策略。

### 3.3 模型目录

`GET /v1/models` 继续由 `reactor/gatewaycompat` 读取可用模型，rerank 记录下发：

```json
{
  "id": "BAAI/bge-reranker-v2-m3@<uuid>",
  "object": "model",
  "owned_by": "reactor",
  "model_type": "rerank",
  "kind": "rerank",
  "display_name": "BGE Reranker"
}
```

不再注册 `POST /v1/rerank` 的 501 占位；该路径由执行面 proxy 注册。
桌面端 `runSyncModels` 只把 `modelType` 为 `null` 或 `chat` 的条目写入会话模型
下拉，rerank 的 `model_type=rerank` 不会被误当成聊天模型。

## 4. 计费与用量

### 4.1 事件顺序

```text
client --POST /v1/rerank--> proxy
  proxy: 校验 UA/密钥 -> 解析模型与可见性 -> 协议校验
  proxy: billing.Begin(Outputless=true, InputTokenBound=query+documents 字节上界)
  proxy: 转发 {base_url}/rerank
  upstream --2xx usage/results--> proxy
  proxy: 解析 usage；缺失时按 query+documents 本地估算输入 token
  proxy: billing.Finish(input, output=0) -> 结算/待核对
  proxy: 写 model_calls（输出 token 恒为 0）
```

### 4.2 规则

- rerank 归类为 `Outputless`，**不读取** `max_tokens`、
  `max_completion_tokens`、`max_output_tokens`，不会触发聊天输出限制校验。
- 预留输入上界 = `query` 与 `documents` 原始 JSON 字节数 + 16（再加每文档少量余量），
  保证不低于实际 token 数；使用全局输入单价和模型 `credit_multiplier` 预留。
- 结算优先使用上游 `usage.prompt_tokens` / `usage.input_tokens` /
  `usage.total_tokens`；缺失时使用本地 tokenizer/heuristic 对 `query` 与
  `documents` 文本估算。输出 token 始终为 0。
- 上游报错不产生成功用量：4xx 按已知零用量结算，5xx/网络错误进入现有失败/待核对路径。
- 估算或上游 usage 超过预留上界时沿用现有 `reservation_exceeded` 未知交易机制，
  不做静默补扣。

## 5. 入口分流

- `internal/app/plane.go` 的 `executionRoutes` 增加 `/v1/rerank`。
- `web/nginx.conf` 的 `$monkeyai_target` 规则增加 `/v1/rerank`。
- `plane_test.go` 同时断言 Go 分流与 nginx 清单一致。

## 6. 验收场景

1. 管理台创建 `kind=rerank` 模型（`provider=passthrough`、`protocol=cohere_rerank`），
   空高级配置被接受，错误协议/供应商/混用配置被拒绝。
2. rerank 探测请求发往 `{base_url}/rerank`，非空 `results` 判定有效，上游错误按状态码返回。
3. `/v1/rerank` 校验 UA 与 `model:invoke` 密钥，未授权/不可见模型不请求上游。
4. 请求 `model` 被重写为上游 `model_id`，其余字段与字节语义保持；上游 429/500
   状态码和响应体原样返回。
5. 流式请求被 400 拒绝；旧 gatewaycompat 不再返回 rerank 501。
6. 有 `usage` 时按 usage 结算；无 `usage` 时按 query/documents 估算并成功结算，
   输出 token 为 0，不要求上下文窗口或最大输出 token。
7. 网络代理、TLS 校验与网络黑名单继续由 `internal/proxy` 统一生效。
8. `/v1/models` 下发 rerank 的 `kind`/`model_type=rerank`，且不泄露上游密钥。

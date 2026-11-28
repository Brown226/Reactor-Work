# 模型网关跨协议转换（spec）

日期：2026-11-28

## 背景

旧 `server/packages/server/src/gateway/protocol-convert.ts` 支持 Anthropic Messages
与 OpenAI Chat Completions 的请求体互转，让同一模型配置可以用不同协议的客户端调用。
Server-V2 目前按入站路径固定协议：`/v1/chat/completions` 只接受
`openai_chat_completions`，`/v1/messages` 只接受 `anthropic`，协议不一致直接 400。
本规格只补齐这两种协议之间的请求、非流式响应和流式 SSE 转换，不猜测未知协议。

## 目标

- 客户端继续使用原协议和原模型 ID，无需改模型配置即可调用另一种协议的对话上游。
- 请求体、非流式回执、流式 SSE 都按客户端协议输出，不能把上游协议形状直接透传。
- 转换后的上游 URL、鉴权、模型名、网络代理仍来自 `Target`，复用现有鉴权、UA、
  可见性、网络策略、计费、usage 和审计。
- 无法安全转换时明确失败，不伪造成功，不输出半帧事件。

## 协议与状态所有者

| 环节 | 所有者 |
| --- | --- |
| 入站协议 | `internal/proxy.protocolForPath`（由请求路径决定） |
| 上游协议 | `model.models.protocol` → `proxy.Target.Protocol` |
| 转换判定、请求改写、响应转换 | `internal/proxy` |
| 上游地址、鉴权、模型名 | `internal/model.Service` 解析出的 `Target` |
| 计费预留/结算/实际执行模型 | `internal/billing` |
| usage 解析 | `internal/proxy.usageCapture`（始终解析上游协议） |
| 调用记录与审计 | `internal/proxy.logCall`、`audits` |

只有以下组合进入转换：

- `openai_chat_completions` 入站 + `anthropic` 上游；
- `anthropic` 入站 + `openai_chat_completions` 上游。

`openai_responses`、`openai_embeddings`、`cohere_rerank` 不参与转换；入站与上游不一致
时继续返回 400 `model_protocol_mismatch`。`Target.Protocol` 为空时保持现有透传行为。

## 请求转换

### 公共规则

- 先按 `Target.Protocol` 转换请求体，再按 `Target.UpstreamModel` 改写 `model`；转换
  函数本身不读取数据库、不读密钥。
- `stream` 原样保留；转换不把流式请求改成非流式。
- 只转换对话必需字段；嵌套结构逐项校验。无法表达的字段按下面规则明确丢弃或 400，
  不允许把原字段直接塞给另一种协议。
- 请求转换在计费 `Begin` 之前完成；400 不创建计费预留、不打上游。
- 图片只支持 Anthropic `base64`/`url` 与 OpenAI `image_url`；data URL 拆回
  `media_type + data`，非 data URL 按远程 URL 传递。
- `tool_use`/`tool_calls` 与 `tool_result`/`role:"tool"` 双向映射；工具参数在
  Anthropic 侧是 JSON 对象，在 OpenAI 侧是 JSON 字符串。

### Anthropic Messages → OpenAI Chat Completions

| Anthropic | OpenAI |
| --- | --- |
| `system`（字符串或 text 块数组） | 首条 `role:"system"` 消息，多个文本用换行拼接 |
| `messages[].content[].text` | `content` 文本 |
| `messages[].content[].image` | `image_url`（base64 转 data URL） |
| `messages[].content[].tool_use` | assistant `tool_calls` |
| `messages[].content[].tool_result` | 独立 `role:"tool"` 消息，且排在 assistant 之后 |
| `max_tokens` | `max_tokens` |
| `stop_sequences` | `stop` |
| `tools[].name/description/input_schema` | `tools[].function` |
| `tool_choice` | `auto` / `required` / `none` / 指定 function |

明确丢弃：`system` 中的非 text 块、工具定义的 `cache_control`、无实际内容的空文本块。
明确 400：`thinking`、`top_k`、`mcp_servers`、`container`、非 text/image/tool_use/
tool_result 的内容块、带图片等非文本块的 `tool_result`、未知顶层字段。

### OpenAI Chat Completions → Anthropic Messages

| OpenAI | Anthropic |
| --- | --- |
| `role:"system"` 消息 | 顶层 `system`，多条用换行拼接 |
| `content` 字符串 / text 部件 | text 块 |
| `image_url` | base64 或 url 图片源 |
| assistant `tool_calls` | `tool_use` 块 |
| `role:"tool"` + `tool_call_id` | 追加到 user 回合的 `tool_result` 块 |
| `max_tokens` / `max_completion_tokens` | `max_tokens` |
| `stop` 字符串/数组 | `stop_sequences` |
| `tools[].function` | `name/description/input_schema` |
| `tool_choice` | `auto` / `any` / `none` / 指定 tool |
| `parallel_tool_calls:false` | `tool_choice.disable_parallel_tool_use:true` |

Anthropic 要求 `max_tokens`；两者都缺省时使用 4096，并在 spec 与日志中保持可追溯。

明确丢弃：`stream_options`（V2 始终在流式回执中给出 usage）、`user`、`metadata`、
`store`、`service_tier`、`image_url.detail`、消息级 `name`。
明确 400：`n != 1`、`best_of`、`logprobs`、`top_logprobs`、`response_format`、
`reasoning_effort`、`presence_penalty`、`frequency_penalty`、`seed`、`audio`、
非 text/image 的内容部件、`developer` 等未知角色、未知顶层字段。

`temperature`、`top_p` 超出 Anthropic 的 `[0,1]` 范围时返回 400，不做静默截断。

## 非流式响应转换

上游 2xx JSON 在 `ModifyResponse` 中整块读取并转换；转换失败时在写响应头之前返回
502，响应体使用客户端协议的错误形状：

- Anthropic 客户端：`{"type":"error","error":{"type":"api_error","message":"..."}}`
- OpenAI 客户端：`{"error":{"type":"upstream_error","code":"protocol_conversion_failed","message":"..."}}`

### Anthropic Messages → OpenAI Chat Completions

- `content` 文本块拼成 assistant `content`；`tool_use` 转 `tool_calls`，参数对象
  `JSON.stringify`；无文本且有工具时 `content:null`。
- `stop_reason`：`end_turn`/`stop_sequence` → `stop`，`max_tokens` → `length`，
  `tool_use` → `tool_calls`，`refusal` → `content_filter`。
- `usage`：`prompt_tokens = input_tokens + cache_creation_input_tokens +
  cache_read_input_tokens`，`completion_tokens = output_tokens`，
  `total_tokens` 为两者之和；`prompt_tokens_details.cached_tokens =
  cache_read_input_tokens`（大于 0 时输出）。
- `id`/`model` 保留上游值；缺失时分别回退到 `chatcmpl-converted` 和请求模型。

### OpenAI Chat Completions → Anthropic Messages

- 文本拼成 text 块；`tool_calls` 转 `tool_use`，参数必须能解析为 JSON 对象，否则
  转换失败。
- `finish_reason`：`stop` → `end_turn`，`length` → `max_tokens`，
  `tool_calls`/`function_call` → `tool_use`，`content_filter` → `refusal`，
  缺失/`null` → `end_turn`。
- `usage`：`input_tokens = max(prompt_tokens - cached_tokens, 0)`，
  `cache_read_input_tokens = cached_tokens`，`output_tokens = completion_tokens`。
- `type:"message"`、`role:"assistant"`、`stop_sequence:null`；`id` 缺失时回退到
  `msg_converted`。

## 流式 SSE 转换

### 管道

`response.Body = 协议转换器(usageCapture(上游 Body))`：

- 内层 `usageCapture` 始终按上游协议解析 usage、首字耗时和终止事件；
- 外层转换器按客户端协议逐事件编码；
- 转换器输出完整 SSE 事件后才交给 ReverseProxy，不允许半帧。

转换时上游 `Accept-Encoding` 强制为 `identity`；若客户端明确拒绝 identity
（`identity;q=0`）则在打上游前返回 406。上游仍返回 gzip 时由转换器解压并移除
`Content-Encoding`/`Content-Length`；不支持其他响应编码。

### OpenAI Chat Completions SSE → Anthropic Messages SSE

- 首个有效 chunk 触发 `message_start`，`content` 为空，`usage.input_tokens` 取
  已见 usage（通常为 0，见下文限制）。
- 文本 `choices[].delta.content` → `content_block_delta.text_delta`；按需先发
  `content_block_start`。
- `delta.tool_calls[]` → `content_block_start.tool_use` + `input_json_delta`；
  OpenAI tool index 映射为 Anthropic content block index。
- `finish_reason` 只记录，不立即终止；收到 `[DONE]` 后统一 `content_block_stop`、
  `message_delta`（stop_reason + output_tokens）、`message_stop`，保证后到的
  usage-only chunk 不被丢弃。
- `reasoning_content`/`reasoning` 属于 OpenAI 扩展推理字段，明确丢弃（Anthropic
  客户端无法消费）。
- 上游 `error` chunk → Anthropic `event: error`，不伪造 `message_stop`。
- `[DONE]` 前没有 `finish_reason`、或流结束没有 `[DONE]` 且没有 finish_reason，
  都输出 Anthropic `error` 事件并结束。

### Anthropic Messages SSE → OpenAI Chat Completions SSE

- `message_start` → 首个 `chat.completion.chunk`，`delta.role:"assistant"`。
- `content_block_delta.text_delta` → `delta.content`。
- `content_block_start.tool_use` → `delta.tool_calls[{index,id,type:"function",
  function:{name,arguments:""}}]`；`input_json_delta.partial_json` → 同 index 的
  `function.arguments` 增量。
- `message_delta` → `finish_reason` chunk；`message_stop` → usage chunk（有 usage 时）
  + `data: [DONE]`。
- `thinking_delta`/`signature_delta`/`citations_delta` 明确丢弃；未知内容块类型
  输出 OpenAI `error` chunk，不继续猜测。
- 上游 `error` 事件 → OpenAI `{"error":{...}}` chunk；不追加 `[DONE]`。
- 没有 `message_stop` 或没有 `message_delta.stop_reason` 就结束，输出 OpenAI
  `error` chunk。

### 不可回滚

流式响应一旦向客户端写出 200/SSE 头，就不能再改状态码或撤回已发送事件。转换中途
失败时只能输出客户端协议的 error 事件并结束；计费按已经解析到的上游 usage 结算，
缺失时按现有规则记 `usage_unknown`/失败。该限制必须由测试覆盖。

### 流式 usage 限制

OpenAI Chat 通常只在流的最后给出 usage，而 Anthropic `message_start` 必须带
`input_tokens`。转换器在 `message_start` 先写 0，并在 `message_delta` 中补充已解析到
的 `input_tokens`/cache usage（Anthropic SDK 忽略未知扩展字段）。V2 计费与
`model_calls` 始终使用上游 usage 解析结果，不依赖转换后的回执。

## 错误语义

- 请求字段无法转换：400，错误体使用客户端协议形状，包含字段名，不调用上游、不计费。
- 入站/上游协议不属于两种可转换协议：400 `model_protocol_mismatch`。
- 上游非 2xx：状态码和错误体原样透传，不做协议改写；usage 按现有失败路径记录。
- 上游 2xx 但非流式回执无法解析/映射：502 `protocol_conversion_failed`。
- 流式转换失败：已写出的部分保留，随后输出客户端协议 error 事件并结束。
- 上游 2xx 但客户端请求是流式、上游返回非 SSE：502 `protocol_conversion_failed`。
- 不支持 `br`/`zstd` 等响应编码：转换场景返回 502；不会静默把压缩字节当 JSON。

## 计费、usage 与审计

- 计费预留使用转换后的上游请求体计算 `max_tokens` 等上限；`requested_model_id`
  仍为客户端请求的模型记录，`executed_model_id` 为实际目标。
- usage 始终由内层 `usageCapture` 解析上游协议；转换不改变 upstream path 对应的
  用量解析器。上游缺 usage 时沿用现有本地估算，不因转换跳过估算。
- 流式转换器不参与计费；计费只依赖 usageCapture 的解析结果，避免两套口径。
- 日志/审计沿用 `model.call.completed`、`model.usage.*`、fallback 审计；不新增
  凭据或请求正文日志。转换失败的错误码为 `protocol_conversion_failed`。
- 不恢复旧版 direct key/直连字段；转换后的上游鉴权仍只来自 `Target.APIKey`。

## 安全限制

- 只允许 `openai_chat_completions` 与 `anthropic` 两种协议互转；未知协议不猜测。
- 上游 URL 仍经 `parseBaseURL`/`llmurl.JoinPath` 与网络策略；转换不新增第二出口。
- 不把 `Authorization`/`X-Api-Key`/内部 session 头透传给上游；沿用现有 header
  清理和 `Target` 鉴权。
- 图片 data URL 只做协议字段拆分，不下载、不解析像素；远程 URL 只作为字符串传递，
  不改变现有网络策略对上游地址的校验。
- 转换错误响应不回显上游密钥或内部地址；只输出字段名/错误类型和脱敏消息。

## 验收场景

1. Anthropic 入站、OpenAI 上游：`system`、`tools`、base64/URL 图片、`stop_sequences`、
   `max_tokens`、`tool_use`/`tool_result` 正确转换，上游收到 `/chat/completions`。
2. OpenAI 入站、Anthropic 上游：system、tools、data URL 图片、stop、`max_tokens`/
   `max_completion_tokens`、tool_calls/tool 消息正确转换，上游收到 `/messages`。
3. 非流式 Anthropic 回执 → OpenAI：文本、tool_calls、stop_reason、usage/cache 正确。
4. 非流式 OpenAI 回执 → Anthropic：文本、tool_use、stop_reason、usage/cache 正确。
5. OpenAI 流式 → Anthropic：文本事件、工具事件、usage、`message_stop` 顺序正确；
   `[DONE]` 后的 usage-only chunk 不丢。
6. Anthropic 流式 → OpenAI：role chunk、文本 delta、tool arguments delta、
   finish_reason、usage chunk、`[DONE]` 顺序正确。
7. 流式上游 error / 非法事件：输出客户端协议 error，不输出半帧或伪造终止事件。
8. 入站与上游协议相同：请求体和响应字节不经过转换（保持现有透传）。
9. 不支持字段（如 Anthropic `thinking`、OpenAI `n:2`、未知顶层字段）：400，且上游
   未收到请求。
10. 上游 400/500：原状态码和错误体透传，不触发转换成功。
11. 上游非流式回执无法转换：502 客户端协议错误体，计费按失败/已知 usage 结算。
12. 流式转换成功后：`model_calls` usage 来自上游协议，`requested_model_id`/
    `executed_model_id` 正确，审计不记录请求正文或密钥。

## 未覆盖

- `openai_responses` 与 Anthropic/OpenAI Chat 的互转。
- 多候选/n>1、音频、PDF/文件、原生 web search、Anthropic thinking 内容回放。
- 流式转换后的 gzip 重新压缩；转换场景统一输出 identity。
- 跨协议备用模型切换；fallback 仍要求同协议。

## 实际验证（2026-11-28）

- `go test ./internal/proxy`：通过（含请求转换、非流式回执、两种流式 SSE、
  同协议不转换、上游错误透传、转换失败 502/SSE error）。
- `go build ./...`：通过。
- `go vet ./internal/proxy`：通过。
- fallback 仍为同协议；本次未修改 `failover.go`/`failover_test.go`/迁移/桌面包。

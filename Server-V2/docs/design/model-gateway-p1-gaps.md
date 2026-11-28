# 模型网关 P1 未完成项与后续设计

> 状态：设计记录（2026-11-28）

本文记录本轮未安全落地的网关能力，避免用占位实现或隐藏全局链伪装完成。

## 1. 跨协议请求/回执转换

> 2026-11-28 更新：已按
> `docs/specs/2026-11-28-gateway-cross-protocol-conversion.md` 落地，覆盖请求、
> 非流式回执与流式 SSE；本节保留当时的设计判断，实际实现以 spec 为准。

### 现状

- V2 执行面按入站路径确定协议：`/v1/chat/completions` 只接受
  `openai_chat_completions`，`/v1/messages` 只接受 `anthropic`。
- 模型记录本身就是协议所有者，没有旧版“同名模型挂多个 provider”的双键结构。
- `internal/proxy` 的用量解析、流式事件解析和计费都绑定入站协议；直接透传另一种
  协议的回执会让用量识别失败，甚至把成功调用记成未知交易。

### 本轮结论

不做“只转请求、不转回执”的半实现。最低可用的跨协议能力应同时满足：

1. 请求体转换：OpenAI Chat ↔ Anthropic Messages（system/messages/tools/
   tool_choice/图片/`max_tokens`）。
2. 非流式回执转换：文本、tool_use/tool_calls、stop_reason、usage 一一映射。
3. 流式回执转换：至少 `message_start` / `content_block_delta` /
   `message_stop` 与 OpenAI SSE `choices[].delta` / `[DONE]` 互转；否则明确拒绝
   跨协议流式请求，不能把另一种 SSE 形状交给客户端。
4. 计费仍按**入站模型记录**结算；转换后的回执必须保留 usage，缺失时按现有估算器
   从原始请求估算，避免出现 `usage_unknown`。

### 建议落点

- 新纯函数包 `internal/proxy/convert`（或 `internal/protocol`），不依赖数据库。
- `proxyContext` 增加 `inboundProtocol` 与 `upstreamProtocol`；仅两者不同才进入转换。
- `modifyResponse` 在 `newUsageCapture` 之前完成非流式回执转换；流式转换用
  `io.Pipe` 逐事件转换并在同一管道内喂给 usage capture。
- 上游错误保持原状态码；错误体转换是独立决策，先不自动改写，避免掩盖真实错误。

## 2. 429/5xx 备用模型切换（failover）

### 现状

V2 没有“备用模型/备用上游”字段，也没有旧版同名模型多 provider 的目录语义。
模型 ID 唯一指向一条记录；授权、价格、协议都由这条记录决定。

### 本轮结论（已按下方最小设计落地）

不自造隐藏全局链。若直接按“同 kind 的任意可见模型”重试，会带来：

- 用户只被授权模型 A，却被静默切到未授权模型 B；
- 主模型价格与备用模型价格不同，账本归属错误；
- 请求协议/能力不同，重试可能产生另一种失败；
- 幂等键与请求哈希无法表达“实际执行模型”。

### 最小可用设计

1. `models` 增加 `fallback_model_id uuid NULL`，只能指向同
   `kind`/`protocol` 的模型，管理台显式配置并做授权校验。
2. 调用时先解析主模型和备用模型，二者都必须对调用者可见；备用不可见时视为未配置。
3. 仅 429/5xx 且尚未向客户端输出时触发；4xx（除 429）不切换，流式已输出
   不切换。
4. 账本按实际执行模型记录；同一计费事务更新 `resource_id` 与价格快照，并在
   `usage`/审计中同时保留 `requested_model_id`、`executed_model_id`。备用模型
   必须同计费倍率，因此价格与主模型一致，不会把备用调用记到主模型。
5. 请求哈希包含主模型与备用模型链，保证幂等语义稳定。

实际实现见 `docs/specs/2026-11-28-model-gateway-explicit-fallback.md` 与迁移
`000090_reactor_model_fallback`。与最初设想不同的是：切换成功后同一计费事务的
`resource_id` 更新为实际执行模型，`usage` 同时保留 `requested_model_id` 与
`executed_model_id`，因此 `model_calls` 和账本不会记到主模型。

跨协议转换仍不做：本轮 fallback 强制同协议，避免把另一种 SSE/usage/错误形状
直接交给客户端。

## 3. `/v1/models` 直连字段兼容

旧版 `/v1/models` 曾下发：

- `direct_base_url`
- `direct_api_key`
- `provider_name`

用于桌面端绕过网关直连上游。V2 当前安全基线不恢复：

- `direct_api_key` 会让任何持有 `model:invoke` 密钥的客户端拿到上游真实密钥，
  扩大泄露面，且无法按模型/用户粒度轮换；
- `direct_base_url` 单独下发会诱导客户端自行拼接密钥，形成未审计的第二出口；
- `provider_name` 只是直连分组展示，没有独立安全价值。

### 新客户端替代契约

- 所有模型调用统一走 `model_gateway.base_url`（`/api/v1/models` 响应中的
  `model_gateway` 字段），认证用 `api_key`。
- `/v1/models` 只下发模型身份与能力字段；不包含任何上游地址或密钥。
- 需要“直连”的场景改由服务端网络代理/出口 IP 解决，不把上游凭据交给客户端。
- 若未来必须恢复直连，需要新增独立的 `direct_access` 授权位、按用户/模型签发短期
  凭据、密钥轮换与审计记录，不能复用 `model:invoke` 的可见性。
- 当前桌面端 `reactorServerClient.ts` 已把缺失的 `direct_base_url` /
  `direct_api_key` / `provider_name` 解析为 `null` 并回退到网关 provider，
  因此本轮不恢复字段不会阻断现有客户端，只会失去“客户端出口 IP 直连”能力。

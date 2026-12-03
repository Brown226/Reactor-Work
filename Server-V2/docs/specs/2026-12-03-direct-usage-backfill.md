# 直连用量回流（方案 B）

> 状态：已实施并完成端到端验证（2026-12-03）

## 1. 问题

开启 `direct_enabled` 后，模型请求由客户端直接打到上游，不经过网关。网关写入的
`model_calls` 因此没有任何记录，导致：

- 运营与计费 → 组合用量报表、扣费明细看不到这部分调用
- 平台运营看板（`reactor/platformops`）的请求数、token、平台归属全部漏计
- 后续想按额度限额时，直连流量不计入余额

## 2. 方案

客户端本来就会把直连调用作为 `model_call` 审计事件上报，事件里已带
`usage.model`、`usage.inputTokens/outputTokens`、`usage.cacheReadTokens` 与
`usage.directBaseUrl`（后者只在直连时出现，网关调用不填，避免重复记账）。

服务端在审计入库成功后，对满足以下条件的审计事件回流一条 `model_calls`：

- `action = model_call`
- `usage.directBaseUrl` 非空（直连标记）
- `usage.model` 非空
- `outcome` 为空或 `ok`
- 至少有一个非零 token

回流字段与网关口径一致：

| 字段 | 取值 |
| --- | --- |
| `input_tokens` | `usage.inputTokens`（含缓存命中） |
| `cached_input_tokens` | `usage.cacheReadTokens`，上限截到 `input_tokens` |
| `output_tokens` | `usage.outputTokens` |
| `cache_hit` | `cached_input_tokens > 0` |
| `first_token_duration_ms` | 审计 `durationMs` |
| `source` | 固定 `desktop_direct` |
| `request_id` | 审计 `event_id`，用于幂等 |

## 3. 幂等与边界

- `model_calls` 是按 `started_at` 分区的表，唯一索引必须包含分区列，无法只对
  `request_id` 建唯一约束。因此回流前先查 `source='desktop_direct' AND request_id=...`
  是否已存在，存在则跳过；并保留一个普通索引加速该查询。
- 模型按 `model_id` 匹配 `models` 表；找不到（已删除或改名）则跳过，不伪造外键。
- 回流失败只记 warn 日志，不影响审计入库本身。
- `source` 列区分来源，统计时可据此区分“网关实测”与“客户端上报”。

## 4. 已知局限

- token 数来自客户端自报，**不能作为收费依据**；可用于趋势、异常发现和额度预警。
- 不提供首字延迟以外的性能指标（网关侧的 `response_duration_ms` 等无法获得）。
- 若客户端关闭上报或上报失败，这部分用量仍然缺失。

## 5. 验收

1. 发送一条带 `directBaseUrl` 的 `model_call` 审计事件，`model_calls` 出现一条
   `source='desktop_direct'` 记录，token 与缓存数一致。
2. 重复发送同一事件，`model_calls` 仍只有一条。
3. 不带 `directBaseUrl` 的事件不回流。
4. 该记录能被用量报表查询（`model_calls JOIN models`）看到。

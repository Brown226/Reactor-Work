# 模型网关显式失败切换（spec）

日期：2026-11-28

## 背景

旧 `server/` 网关在同名模型挂多个 provider 时，会对 429/5xx 自动切换备用
provider。Server-V2 的 `internal/proxy` 只解析一条模型记录，没有备用模型配置。
按“当前用户可见的同类模型”随机重试会带来越权、错价和错账，因此本规格只实现
管理员显式配置、同协议、同 kind、同计费类别的单次 fallback。

## 状态所有者

| 环节 | 所有者 |
| --- | --- |
| 主/备用模型配置与保存校验 | `internal/model.Service`、`internal/model.Postgres` |
| 调用时主/备用模型可见性 | `internal/model.Service.Resolve` + `ResolveFallback` SQL |
| 429/5xx 切换判定与上游重试 | `internal/proxy` |
| 预留事务、价格快照、实际执行模型 | `internal/billing` |
| 管理台编辑 | `Server-V2/web/src/pages/admin/models-page.tsx` |
| 切换审计 | `audits`（`action=fallback`） |

## 数据模型

`models` 新增可空自引用外键：

```sql
fallback_model_id uuid REFERENCES models(id) ON DELETE SET NULL
```

- 不允许指向自身。
- 只允许系统模型配置备用模型；个人模型接口不开放该字段。
- 保存时由服务端校验备用模型存在、启用且未删除。
- 只允许 `kind`、`protocol`、`credit_multiplier` 与主模型一致；向量模型还要求
  `embedding_config.dimension` 一致；主模型声明视觉能力时备用模型也必须支持视觉。
- 生图、视频模型不接入本网关，保存时的备用配置返回明确错误。
- 备用模型授权仍按模型自身的 `resource_access_grants` 管理；保存配置不会复制或
  扩大调用者授权。

迁移：`000090_reactor_model_fallback`（只追加，不回填业务数据）。

## 调用时序

1. `Resolve(credential, model)` 认证调用密钥并解析主模型。
2. 若主模型配置了 `fallback_model_id`，用同一 `user_id` 执行独立的
   `ResolveFallback`，要求备用模型 `enabled`、未删除、属于系统模型、对当前用户
   可见且具备 system 资源使用资格。
3. 主/备任一不满足兼容条件时，仅保留主模型，不报错、不向客户端暴露备用配置。
4. 向主上游发送一次请求。
5. 主上游返回 429 或 5xx，且响应尚未写入客户端时，最多尝试一次备用模型。
6. 切换前在同一计费预留事务上写入实际执行模型；写入失败则不切换。
7. 备用模型返回什么状态就向客户端返回什么状态；再失败不进行第三次请求。
8. 主上游 4xx（429 除外）、2xx、网络错误或流式响应已开始输出时不切换。

“未向客户端输出”由 `httputil.ReverseProxy.ModifyResponse` 的位置保证：该回调在
写响应头和响应体之前执行。流式 200 响应进入 `usageCapture` 后不会再触发切换。

## 计费与审计

- 请求开始仍只创建一次 `billing_transactions` 预留，不因切换重复 Begin/Start/
  冻结；备用调用失败时按零用量结算/释放。
- 切换时把同一事务的 `resource_id` 更新为备用模型，并重算价格快照。因此
  `model_calls.model_id`、账本 `item_name` 与交易归属都记录实际执行模型。
- 事务 `usage` 同时写入 `requested_model_id` 和 `executed_model_id`；账本元数据
  带 `executed_model_id`，审计 `requested_model_id`/`executed_model_id` 均保留。
- 仅允许同 `credit_multiplier` 的备用模型，因此切换不会改变计费倍率或单价；
  预留按主模型配置计算，结算按实际 token 用量和同一价格快照计算。
- 切换审计写入 `audits`：`category=model`、`action=fallback`、
  `target_id=备用模型 UUID`，参数只包含模型 ID、状态码，不包含请求正文或密钥。

## 跨协议转换

本轮不实现 OpenAI Chat ↔ Anthropic Messages 转换。原因是 V2 的请求改写、流式
SSE、usage、终止事件、错误形状和计费解析都绑定入站协议；只转请求会造成回执
形状和用量解析不一致，属于半转换。fallback 因此强制同协议，跨协议配置在保存和
运行时都被拒绝。

## 验收场景

1. 主模型 429，备用模型 200：客户端收到备用响应，只发生一次切换。
2. 主模型 500，备用模型 200：同上。
3. 主模型 400：不切换，原错误透传。
4. 主模型 200 流式已输出：即使后续流中断也不切换。
5. 备用模型隐藏、越权、停用或协议/kind/倍率不一致：不切换，原错误透传。
6. 备用模型再次 429/5xx：只尝试一次，返回备用错误。
7. 未配置 fallback：行为与现有代理一致。
8. 切换成功：`model_calls.model_id`、账本元数据和审计均指向备用模型；同一请求
   只有一个计费交易，不重复冻结/结算。

## 实际验证（2026-11-28）

- `go build ./...`、`go vet ./...`：通过。
- `go test ./... -run '^$'`：全包测试编译通过（未执行全量测试）。
- `go test ./internal/model ./internal/proxy ./internal/audit ./migrations`：通过。
- `go test ./internal/billing -run TestSwitchModelRecordsExecutedModelInCallAndLedger`：
  真实 PostgreSQL 隔离 schema 通过，验证 `model_calls.model_id`、交易
  `resource_id`/`item_name`/`usage.executed_model_id` 和账本元数据均为备用模型。
- `go test ./internal/app -run TestModelFallbackAuditRecordsExecutedModel`：
  真实 PostgreSQL 通过，验证 `audits.action=fallback`、
  `target_id=executed_model_id`、请求/实际模型参数和调用者。
- 迁移 `000090` 在临时 schema 按顺序执行全部 up 后，执行 down 再 up：列从存在
  变为不存在，再恢复存在；同 schema 已清理。
- Web：`pnpm build`、`pnpm typecheck`、定向 `eslint` 通过。
- 未完成：`pnpm test` 有一个与本次无关的 `ja-JP pages.skills` 词条缺失；
  `pnpm test:browser:models` 在既有 `add-defaults` 断言（16000 vs 16384）处失败；
  `TestResourceIntegration` 在既有 OAuth 子场景失败。上述均未在本任务中修改。


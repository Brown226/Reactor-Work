# 模型批量导入与批量修改

日期：2026-11-28

## 背景

旧版 `server/packages/server/src/gateway/admin-routes.ts` 提供
`POST /admin/models/import` 与 `POST /admin/models/bulk-patch`。Server-V2 已有单条模型的
创建、修改、启停和删除，但缺少批量导入与批量浅更新；管理台只能对选中模型逐条发请求。

本规格补齐 Server-V2 的等价能力，同时保持现有模型加密、授权、审计和数据库约束不被绕过。

## 状态所有者

- 模型事实与事务写入：`internal/model.Service` + `internal/model.Postgres`。
- HTTP DTO 与批量逐条结果：`internal/model/admin.go`。
- 管理台选择状态和批量输入：`web/src/pages/admin/models-page.tsx` 与
  `web/src/components/model-bulk-actions.tsx`。
- 审计：现有 `internal/audit` 管理 API 中间件自动记录请求、响应状态和脱敏后的请求体。
- 仓库不新增第二套缓存或队列；批量操作逐条落库，单条失败不回滚已成功项。

## 业务键与唯一约束

系统模型业务键：

```
(model_id, protocol, base_url)
```

- 仅约束 `ownership_type = 'system' AND deleted_at IS NULL` 的行；个人模型不受影响。
- `base_url` 在写入前统一 `TrimSpace` 并去掉末尾 `/`。
- 新增迁移 `000088_reactor_model_identity_key` 创建部分唯一索引
  `models_system_identity_key`；迁移前检测已有重复键并给出明确错误，不自动删除数据。
- 批量修改 `base_url` 命中其他系统模型时，该条返回唯一键冲突，其他条目继续处理。

## 导入 API

`POST /api/admin/v1/models/import`

请求体支持两种形式：

```json
[{ "model_id": "gpt-4.1", "display_name": "GPT-4.1", "...": "..." }]
```

或：

```json
{ "models": [{ "model_id": "gpt-4.1", "display_name": "GPT-4.1", "...": "..." }] }
```

限制：

- 单次最多 500 条。
- 请求体最大 2 MiB。
- 空数组、超过数量上限或超过体积上限返回 400/413，不进入逐条处理。

单条字段与现有 `SaveInput` 对齐：`model_id`、`display_name`、`protocol`、`kind`、
`provider`、`provider_options`、`image_config`、`image_pricing`、`video_config`、
`video_pricing`、`base_url`、`proxy_id`、`api_key`、`advanced_config`、
`credit_multiplier`、`fallback_model_id`、`authorization`、`tag_ids`。

### 新建规则

- `model_id`、`protocol`、`base_url` 必填。
- `display_name` 缺省时使用 `model_id`。
- `kind` 缺省为 `text`；文本/向量/重排模型的 `provider` 缺省为 `passthrough`。
- `credit_multiplier` 缺省为 1。
- `api_key` 必填，落库继续走 `secret.Seal` 加密。
- `authorization` 必填且至少有一个用户/分组或全员授权。
- 复用 `Service.Create` 的协议、kind、能力、价格、代理、向量维度和生图/视频校验。

### 已存在规则（幂等）

- 按业务键命中系统模型时执行更新；不新建第二条。
- 未提交的可选字段保留原值：`display_name`、`kind`、`provider`、`provider_options`、
  `image_config`、`image_pricing`、`video_config`、`video_pricing`、`proxy_id`、
  `advanced_config`、`credit_multiplier`、`fallback_model_id`、`authorization`、`tag_ids`。
  未提交 `fallback_model_id` 时保留原备用模型。
- `api_key` 为空时保留原密钥；非空时更新并重新加密。
- `enabled` 永不被导入改变，人工停用的模型不会因重新导入被启用。
- 更新内容与现有模型完全一致时返回 `skipped`，不写库、不更新 `updated_at`。
- 若业务键未命中但并发创建触发唯一键冲突，重新读取后按“已存在”处理一次。

### 重复键

- 同一请求内出现相同业务键时，第一条正常处理，后续条目返回 `error`，错误码文案为
  `duplicate_key`，避免请求内顺序覆盖。

### 逐条结果

成功写入部分不回滚。响应：

```json
{
  "total": 3,
  "created": 1,
  "updated": 1,
  "skipped": 0,
  "failed": 1,
  "items": [
    { "index": 0, "id": "uuid", "model_id": "a", "protocol": "openai_responses", "base_url": "https://x/v1", "status": "created" },
    { "index": 1, "id": "uuid", "model_id": "b", "protocol": "openai_responses", "base_url": "https://x/v1", "status": "updated" },
    { "index": 2, "model_id": "c", "protocol": "openai_responses", "base_url": "https://x/v1", "status": "error", "error": "base_url 必须是有效的 HTTP(S) 地址" }
  ]
}
```

`status` 取值：`created`、`updated`、`skipped`、`error`。

## 批量修改 API

`PATCH /api/admin/v1/models/bulk`

请求：

```json
{
  "ids": ["uuid"],
  "display_name": "统一名称",
  "enabled": false,
  "advanced_config": { "context_window_tokens": 128000 },
  "credit_multiplier": 1.5,
  "protocol": "openai_responses",
  "kind": "text",
  "provider": "passthrough",
  "base_url": "https://example.com/v1",
  "proxy_id": "",
  "image_config": null,
  "image_pricing": null,
  "video_config": null,
  "video_pricing": null,
  "tag_ids": [],
  "authorization": { "all_users": true, "user_ids": [], "group_ids": [] }
}
```

规则：

- 单次最多 500 个 id；重复 id 去重；空 id 列表返回 400。
- 仅允许修改上述字段；`model_id`、`api_key` 不在批量接口中开放。
- 未提交字段不得覆盖。`advanced_config` 只覆盖提交的子字段，其余子字段保留。
- `image_config` / `image_pricing` / `video_config` / `video_pricing` 提交时整体替换对应字段，
  由现有 `Service.Update` 做 kind、协议、能力和价格校验。
- `enabled` 与其它字段在同一条模型事务内更新；未提交时保留原启停状态。
- 每条先读取现有系统模型；个人模型返回逐条错误，不修改。
- 复用现有 `Service.Update` 的代理、生图/视频能力、向量不可变和授权校验。
- 业务键冲突（例如批量改 `base_url` 命中其他模型）返回逐条错误，其他条目继续。
- 与现有内容完全一致时返回 `skipped`。

响应与导入一致，使用 `total`、`updated`、`skipped`、`failed`、`items`；批量修改不会产生
`created`，该计数为 0。

## 安全与审计

- 路由挂在现有 `/api/admin/v1` 管理路由下，沿用 `RequireAdmin`、根分组和审计中间件。
- 审计 action 显式映射为 `import` 与 `bulk_update`；请求体由审计层默认脱敏，导入的
  `models` 数组不会被写入审计明细。
- 模型密钥仍由仓库层 `secret.Seal` 加密；响应不返回密钥。
- 授权仍由 `replaceGrants` 写入 `resource_access_grants`；批量接口不直接操作该表。
- 模型表当前没有 revision/ETag 字段，本次不引入新的乐观锁口径；批量修改按 id 定位并逐条
  校验，不提供绕过 `updated_at`/唯一索引的写入路径。

## 管理台

- 系统模型页增加“批量导入”按钮：支持粘贴 JSON 或选择 JSON 文件，限制 500 条/2 MiB。
- 批量操作菜单增加“批量修改”：可设置显示名、启停、上下文、最大输出、视觉/推理能力、
  积分倍率；留空表示不修改。
- 批量导入、批量修改和批量启停共用逐条结果弹层，展示新增/更新/跳过/失败计数及每条
  `model_id` 或 id、错误原因。
- 成功后刷新模型列表；失败项保留在结果中，不阻塞已成功项。

## 验收场景

1. 同一份导入请求执行两次：第一次 `created`，第二次 `skipped`，数据库只有一条。
2. 导入一条合法模型和一条非法模型：合法项落库，非法项返回 `error`，整体不 500。
3. 同一批次重复业务键：第一条成功，后续返回 `duplicate_key`。
4. 导入已存在模型只改显示名：`updated`；未提交的 key、授权、密钥、启停状态不变。
5. 批量修改只提交 `display_name`：`base_url`、高级配置、授权、标签、密钥和 `enabled` 不变。
6. 批量修改同时提交 `enabled` 和 `display_name`：同一事务生效。
7. 批量修改个人模型或不存在 id：逐条错误，其他 id 继续。
8. 批量修改把 `base_url` 改成另一个系统模型的业务键：该条唯一键冲突，其他条目继续。
9. 超过 500 条或请求体超过 2 MiB：请求被拒绝，不产生写入。
10. 非管理员调用两个端点：由现有管理中间件返回 401/403。

## 风险

- 唯一索引在已有重复系统模型的库上会阻止迁移；迁移会先报出重复键，需人工合并。
- 批量导入的向量模型会触发维度探测；单次 500 条可能耗时较长，前端显示提交中并逐条返回。
- 批量修改允许改 `protocol`/`kind`/`base_url` 等高风险字段，必须依赖逐条 Service 校验；
  管理台默认只暴露简单字段，API 仍对高级字段做同样的校验。

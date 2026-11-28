# Server-V2 旧版模型网关兼容

## 范围

旧版 TS 网关对外提供 `GET /v1/models`、`POST /v1/embeddings`、`POST /v1/rerank`。
V2 的 `internal/proxy` 已提供 `POST /v1/embeddings` 与 `POST /v1/rerank`；本模块只补
旧客户端需要的 `GET /v1/models`。

本模块只处理这些兼容入口，不改变 V2 的业务状态、模型目录或代理协议。

## 决策与证据

| 端点 | 决策 | 依据 |
| --- | --- | --- |
| `GET /v1/models` | 在独立 `reactor/gatewaycompat` 模块补齐 | `internal/proxy` 只注册 chat/responses/messages；`GET /api/v1/models` 返回 V2 自有分页形状，不能直接满足 OpenAI SDK；`model.Service.AgentModels` 已封装当前用户可见模型 |
| `POST /v1/embeddings` | 由 `internal/proxy` 提供 | 复用 `model:invoke`、UA、模型可见性、协议校验、网络策略、计费和 usage；本模块不再注册占位路由 |
| `POST /v1/rerank` | 由 `internal/proxy` 提供 | 新增 `kind=rerank`、`protocol=cohere_rerank` 模型后，复用同一套密钥、可见性、网络策略、计费和 usage；本模块不再注册占位路由 |

未实现端点必须返回明确的错误，不能返回伪造的 200 或空成功结果。rerank 的 501
占位已删除。

## 鉴权

兼容入口沿用模型代理现有调用密钥，不新增网关 JWT 或第二套 key：

1. 使用 `internal/proxy.Credential` 提取凭据，`X-Api-Key` 优先于 `Authorization: Bearer`。
2. 使用 `internal/apikey.Service.Authenticate(..., "model:invoke")` 校验。
3. 校验失败返回 401 和 OpenAI 风格错误体。

该流程与 `/v1/chat/completions` 的调用密钥提取、scope 和撤销语义一致。

## `GET /v1/models`

每次请求实时读取 `model.Service.AgentModels(ctx, userID)`，因此只包含当前用户已启用的系统授权模型、自有模型和分享模型。不缓存全局目录，不能按路径或模型名猜测可见性。

成功响应至少包含 OpenAI 兼容字段：

```json
{
  "object": "list",
  "data": [
    {
      "id": "upstream-model@model-uuid",
      "object": "model",
      "created": 0,
      "owned_by": "reactor"
    }
  ]
}
```

- `id` 使用 `/api/v1/models` 的 `model` 字段，即 `model_id@uuid`，可直接作为 `/v1/chat/completions` 等请求的 `model`。
- `created` 固定为 0，与旧网关一致。
- `owned_by` 固定为 `reactor`，不暴露上游地址或密钥。
- 额外携带 `display_name`、`kind`、`model_type`、上下文/最大输出和已知能力，便于旧客户端过滤；未知能力不猜测为 true。
- 空目录返回 200 和 `{"object":"list","data":[]}`。
- 目录读取失败返回 500，不能吞错后返回空数组。

## Embeddings 与后续实现

- Embeddings 已在 `internal/proxy` 实现：支持 OpenAI 常见 `input` 形状、批量上限、
  上游 `/embeddings` 转发、上游状态透传、`prompt_tokens`/`total_tokens` 用量记录；
  公网入口分流到 proxy，`/v1/models` 仍由 control 提供。
- Rerank 已在 `internal/proxy` 实现：独立的 `kind=rerank` / `protocol=cohere_rerank`
  模型，转发到 `{base_url}/rerank`，支持上游状态透传、无输出 token 计费和用量估算；
  公网入口分流到 proxy，`/v1/models` 仍由 control 提供。

## 装配

模块实现 `extension.Module`，由 control 进程的宿主扩展列表显式注册；不修改 `internal/app`。

`GET /v1/models` 不是执行面路由，公网入口默认转发到 backend/control。
`POST /v1/embeddings` 与 `POST /v1/rerank` 是执行面路由，公网入口转发到 proxy。
若旧客户端绕过公网入口直连 proxy 端口，proxy 当前不会注册扩展公开路由；
该场景需要单独的集成方案，不能由本模块自动发现。

### 直连 proxy 的最小核心 patch（未实施）

仅在确认旧客户端必须直连 proxy 端口时考虑：

1. `internal/app/execution.go` 的 `proxyHandler`：在 `initializeModules` 后调用模块的 `RegisterPublic(router)`。
2. `cmd/server/main.go`：proxy 角色也注册本模块（当前所有 Reactor 模块只在非 proxy 角色注册）。
3. `internal/app/plane.go` 与 `web/nginx.conf`：把对应 `/v1` 路由加入 proxy 分流，并同步 `plane_test.go`。

影响面：proxy 进程将承担目录读取和 API key 校验，入口分流语义也会改变；本模块本身不修改这些核心文件。

## 测试

```bash
cd Server-V2/backend
go test ./reactor/gatewaycompat
go vet ./reactor/gatewaycompat
go build ./...
```

测试覆盖缺失/无效 key、空目录、OpenAI 响应形状、可见目录透传、embeddings/rerank
不重复注册；测试使用假凭据，不依赖真实密钥或数据库。

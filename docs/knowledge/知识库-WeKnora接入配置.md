# 知识库（WeKnora）接入配置

> **已废弃（2026-11-30）**：桌面端不再嵌入 WeKnora 网页、不再建号/注入登录态。
> 公共知识库改为 MCP 接入，见 [知识库-WeKnora-MCP接入.md](知识库-WeKnora-MCP接入.md)。
> 本文仅保留作历史排障记录。

知识库引擎部署在服务器（`psar-smart-review`，基于 WeKnora v0.9.0），
Reactor 桌面端只做两件事：**展示知识库前端**、**让 Agent 通过 MCP 检索**。

设计与决策依据见 [spec](../未完成/未完成-知识库-WeKnora远端接入-spec-v1.md)。

---

## 一、桌面端展示（无感登录）

### 1.1 服务地址

在应用设置中填写（`AppSettings`）：

| 字段 | 说明 | 示例 |
| --- | --- | --- |
| `knowledgeBaseUrl` | WeKnora API 根 | `https://psar.example.com/api/v1` |
| `knowledgeWebUrl` | 前端页面地址（可省略，默认由上面推导） | `https://psar.example.com` |

### 1.2 管理员凭据

建号与重置密码需要 WeKnora 的 **SystemAdmin** 账号。通过环境变量注入，
**不要**写进设置文件（会随设置导出泄漏）：

```bash
REACTOR_KNOWLEDGE_ADMIN_EMAIL=admin@example.com
REACTOR_KNOWLEDGE_ADMIN_PASSWORD=<管理员密码>
```

> 为什么是部署级配置而不是用户偏好：一套 WeKnora 对应一份管理员凭据，
> 属于服务端部署参数，不属于终端用户的选择。

### 1.3 用户映射规则

Reactor 登录用户（identity 的 `uid`）首次打开知识库时自动建号：

```text
weknoraUsername = "reactor_" + uid          // 超长时截断 + 稳定哈希后缀
weknoraEmail    = uid + "@reactor.local"    // 保留域名，不投递
weknoraPassword = 随机生成，safeStorage 加密保存
```

- 建号接口**幂等**：邮箱已存在则返回既有用户，重复调用安全。
- 同一 uid 在多台机器登录 → 同一个 WeKnora 用户（符合「按人隔离」）。
- 密码若被外部重置，登录失败时自动用管理员权限重置一次再重试。

### 1.4 用户可见行为

| 场景 | 行为 |
| --- | --- |
| 首次打开 | 自动建号 + 登录 + 注入，无任何输入 |
| 再次打开 | 命中 token 缓存，直接进入 |
| token 临近过期 | 提前 5 分钟重新登录 |
| 服务不可达 | 提示「知识库服务不可用」，不影响对话 |
| 未配置地址 | 提示去设置填写 |

---

## 二、Agent 检索（MCP）

WeKnora 自带 MCP server（`mcp-server/weknora_mcp_server.py`），
支持 `stdio` / `sse` / `http` 三种传输，20+ 工具（`hybrid_search`、
`list_knowledge_bases`、`list_knowledge`、`get_knowledge` 等）。

### 2.1 推荐：HTTP 传输

在 `.mcp.json`（或 MCP 设置页）加入：

```json
{
  "mcpServers": {
    "weknora": {
      "type": "http",
      "url": "http://<weknora-host>:8000/mcp",
      "headers": {
        "Authorization": "Bearer <MCP_SERVER_AUTH_TOKEN>"
      },
      "timeoutMs": 30000
    }
  }
}
```

服务器侧启动方式：

```bash
WEKNORA_BASE_URL=http://127.0.0.1:8080/api/v1 \
WEKNORA_API_KEY=<API Key> \
MCP_SERVER_AUTH_TOKEN=<访问令牌> \
MCP_TRANSPORT=http MCP_HOST=0.0.0.0 MCP_PORT=8000 \
python mcp-server/weknora_mcp_server.py
```

### 2.2 备选：stdio（本机部署时）

```json
{
  "mcpServers": {
    "weknora": {
      "type": "stdio",
      "command": "python",
      "args": ["<path>/mcp-server/weknora_mcp_server.py"],
      "env": {
        "WEKNORA_BASE_URL": "http://127.0.0.1:8080/api/v1",
        "WEKNORA_API_KEY": "<API Key>"
      }
    }
  }
}
```

### 2.3 已知限制：Agent 检索不按人隔离

WeKnora 的 API Key **不绑定用户**（`TenantAPIKey` 无 `UserID` 字段，
只有 tenant + KB 白名单）。因此：

- **前端展示**按人隔离（每人独立 WeKnora 用户）；
- **Agent 检索**共用一个 API Key，能看到该 Key 授权范围内的全部知识库。

若业务要求 Agent 也按人隔离，需要 WeKnora 侧支持「按用户签发 API Key」
或 JWT 透传。当前按 spec §6.2 的方案 A 实施，并在文档与 UI 中如实说明。

---

## 三、验证清单

| # | 步骤 | 期望 |
| --- | --- | --- |
| 1 | 配置 `knowledgeBaseUrl` + 管理员环境变量，重启 | 日志出现 `[knowledge] 整合已安装；服务地址=…` |
| 2 | 首次打开知识库 | 无输入直接进入已登录界面 |
| 3 | 查看 WeKnora 管理页用户列表 | 出现 `reactor_<uid>` 用户 |
| 4 | 换一个 Reactor 账号登录再打开 | WeKnora 中出现第二个用户 |
| 5 | 让 Agent 调用 `list_knowledge_bases` | 返回知识库列表 |
| 6 | 让 Agent 调用 `hybrid_search` | 返回命中片段，引用可定位 |
| 7 | 检查 renderer / 日志 | 无 token、无密码 |

---

## 四、故障排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `CONFIG_MISSING` | 地址或管理员凭据未配 | 补配置后重启 |
| `ADMIN_LOGIN_FAILED` | 管理员账号密码错 | 核对环境变量 |
| `USER_PROVISION_FAILED` | 管理员无 SystemAdmin 权限 | 在 WeKnora 提权 |
| 注入后仍跳登录页 | token 未生效或被清除 | 点「重新登录」；查看日志注入结果 |
| Agent 检索为空 | API Key 权限或 KB 未授权 | 检查 Key 的 `KnowledgeBaseIDs` |

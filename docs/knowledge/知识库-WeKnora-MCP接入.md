# 公共知识库（WeKnora）MCP 接入

> 2026-11-30 起，Reactor 不再嵌入 WeKnora 的网页，也不再为终端用户建 WeKnora 账号。
> WeKnora 只作为**公共知识库**，通过它内置的 MCP Server 给 Agent 调用。
>
> 历史方案（网页嵌壳 + 登录态注入）见
> [未完成-知识库-WeKnora远端接入-spec-v1.md](../未完成/未完成-知识库-WeKnora远端接入-spec-v1.md)，
> 已退役。

本地个人知识库不需要这份配置，开箱即用；见
[未完成-知识库-本地优先-v2.md](../未完成/未完成-知识库-本地优先-v2.md)。

---

## 一、在 WeKnora 侧建 MCP 端点

前置：WeKnora 版本包含内置 MCP Server（设置页有「发布与集成 → MCP Server」）。

1. 进入「设置 → 发布与集成 → MCP Server」，新建端点。
2. **知识库范围**：只勾选要对外共享的公共库。留空表示该租户下全部可见库，
   公共场景建议显式勾选。
3. **工具**：只勾只读组，默认不要勾写入/删除：

   | 工具 | 用途 |
   | --- | --- |
   | `list_knowledge_bases` | 列出可用知识库 |
   | `search_knowledge` | 语义/混合检索 |
   | `grep_chunks` | 关键词/片段检索 |
   | `list_documents` | 列文档 |
   | `read_document` | 读原文 |
   | `ask` | 让 WeKnora 内部 Agent 回答（可选） |

   `add_document` / `update_document` / `delete_document` 属于写入组，
   公共只读端点不要勾选。
4. 保存后**立即复制 token**（只显示一次）。端点地址形如：

   ```text
   https://<weknora-host>/mcp/<endpoint_id>
   ```

5. 建议同时设置速率限制（端点自带 `rate_limit_per_minute`）。

## 二、在 Reactor 里添加 MCP 服务器

1. 打开「设置 → MCP」→ 新建服务器。
2. 类型选 **Streamable HTTP**。
3. URL 填上一步的端点地址。
4. Headers 增加：

   ```text
   Authorization: Bearer <endpoint token>
   ```

5. 保存后应看到工具列表包含 `search_knowledge`、`read_document` 等。
   若连不上，先确认 WeKnora 端点处于启用状态、token 未过期。

## 三、验证

在对话里让 Agent 检索公共库，例如：

> 用公共知识库搜一下「XX 规范」里关于 … 的要求

Agent 应调用 `search_knowledge`（或 `grep_chunks`）并给出带文档标题的结果。
如果 Agent 只用了本地库，检查 MCP 服务器是否启用、工具是否在允许列表里。

## 四、凭据与权限边界

- WeKnora 的 MCP 端点是**租户级共享凭据**，不是用户级：拿到 token 的人可以在
  Reactor 之外直接调用。因此只适合「全员可读」的公共库。
- 内部/部门内容不要用共享 token 下发到客户端。两条可行路径：
  1. 企业网关代理：桌面端带用户身份请求网关，由网关换取 WeKnora 权限；
  2. 按用户发端点：登录后为该用户创建只读端点，token 加密存本地，可单独吊销。
- token 轮换：在 WeKnora 端点页重置 token 后，同步更新 Reactor 的 MCP 配置。
- 不要把 token 写进日志、示例或提交。

## 五、与本地知识库的分工

| 场景 | 走哪条 |
| --- | --- |
| 个人资料、离线检索、本机文件 | 本地知识库（桌面端） |
| 企业公共规范、全员共享文档 | WeKnora MCP 端点 |
| 部门内部资料 | 暂不落地；需要时按上面的网关代理/按用户端点方案扩展 |

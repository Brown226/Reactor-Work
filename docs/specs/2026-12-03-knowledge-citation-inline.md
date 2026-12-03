# 知识库引用的句内角标与原文浮层

> 状态：已实施（2026-12-03）。浮层高亮在「分块 id 仍有效」时生效，见 §5 已知限制。

## 1. 背景

Agent 调用 `Knowledge` 工具检索后，回答里需要能点开来源看原文。此前只有一条链路：
模型主动把工具返回的 `citationMarkdown` 原样写进回答。实测（2026-12-03）模型几乎不照做，
工具结果里 362 处 citationMarkdown，回答正文里 0 处，用户看不到任何来源。

## 2. 目标

1. 回答里的每个来自检索的结论，句末带一个可点角标 `[1]`，一句一引。
2. 点角标在旁边弹出浮层，展示原文上下文并高亮被引用的片段。
3. 浮层提供「原文」按钮，跳到知识库页面并直接打开该文档。
4. 模型不写引用时，工具卡片下方仍固定给出一排可点来源。

## 3. 协议

引用链接：

```
https://reactor.invalid/knowledge-cite?kb=<kbId>&doc=<docId>&chunk=<chunkId>&title=<标题>&q=<正文前80字>
```

- `.invalid` 是保留域名，永不联网；用 https 形状是为了穿过 Markdown sanitize 的协议白名单。
- `q` 是**兜底指纹**：文档重新解析会换掉 chunk id，历史引用靠它按正文重新定位。

## 4. 状态所有者与链路

| 环节 | 所有者 | 说明 |
| --- | --- | --- |
| 生成 citationMarkdown | `apps/zcode-cli/.../tool/handlers/knowledge.ts` | 唯一权威来源，含 kb/doc/chunk/title/q |
| 序列化给模型 | 同上 `formatModelContent` | 每条片段后附 `来源链接：<链接>` |
| 渲染角标 | `components/ai-elements/message.tsx` | 按 chunk 分配编号，同一 chunk 复用 |
| 浮层与定位 | `knowledge/KnowledgeCitationLink.tsx` | 拉 content + chunks，重定位后高亮 |
| 跳转知识库 | `lib/knowledgeNavigation.ts` + `App.tsx` | hash + 自定义事件，切换主视图 |
| 工具卡来源兜底 | `ToolCallBlocks/renderers/knowledge.tsx` | 模型没写引用时的保底入口 |

事件顺序（跳转）：点击「原文」→ 改 `location.hash` → 派发 `reactor:knowledge-navigation`
→ `App` 切 `workspaceMainView=knowledge` → 知识库页按 `?doc=` 打开阅读器。

## 5. 已知限制

- **浮层高亮依赖 chunk id 有效**。分块 id 由 sidecar 用 `uuid4` 随机生成，文档每次重新解析
  都会换一批。历史回答里的旧 chunk id 查不到时：
  - 若链接带 `q`，按正文指纹在现有分块里重定位，重定位成功照常高亮；
  - 重定位也失败，退回展示整篇原文开头并提示「引用片段已随文档重新解析失效」。
- **根治需要改 sidecar**：把分块 id 改成按 (docId, ordinal, content) 派生的确定性哈希。
  该改动会重建所有既有分块 id，属于后端数据迁移，本次未做。
- 本次只对「浮层内容」做了运行时验证（Markdown 渲染、角标配色、跳转打开阅读器）。
  **高亮（`.ko-citation-md__mark`）未拿到有效引用的端到端证据**：实测环境里现存的 9 条
  引用全部是 chunk 已失效的历史引用，走的都是兜底分支。

## 6. 验收

1. 提问触发知识库检索，回答句末出现角标，点开弹出浮层。
2. 浮层内容按 Markdown 渲染（标题、引用块、列表），不是原始源码。
3. 角标颜色随主题自适应：浅色主题深色字，深色主题浅色字。
4. 浮层点「原文」，跳到知识库并打开对应文档阅读器。
5. 模型不写引用时，工具卡片下方仍有一排可点来源。

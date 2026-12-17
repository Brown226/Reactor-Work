# review-skills（审查技能·内置插件）

> **2026-12-17 已下线**：`review-skills` 不再默认启用、不在插件市场露出。综合审查由 Agent 自身完成；文档解析后如检测到标准引用，会自动触发 `KnowledgeCheck` 做标准核对。本目录仅保留作历史参考与回退。

文件审查板块的 **1 个技能**——「综合审查」（`review-comprehensive`），**随安装包内置**，不经企业服务端下发，离线（内网无公网）环境下同样可用。

草稿区不再提供审查类型快捷卡片；用户直接在输入框提出审查请求（如「全面审查这份报告」「帮我校对这份文件」「核对引用的标准是否现行有效」）即可，由综合审查技能统一处理。模型先通读全文、按文档体裁确定评审维度并给出整篇评审意见；`KnowledgeCheck` 只在核对标准引用时按需取证。

## 为什么是内置插件而不是服务端技能

- 审查技能是**产品能力**，不是组织数据：所有用户拿到的判定规则与输出格式都应一致，
  不该依赖「管理员先导入一次」这个前置动作。
- 服务端技能库留给**企业自建技能**（组织内部规范、部门模板），两者互不冲突：同名时
  workspace > server > plugin > user（见 `packages/ui/src/mentions/providers/skillsMentionProvider.ts`）。

## 目录

```
.zcode-plugin/plugin.json        插件清单（skills: "skills"）
skills/review-comprehensive/     综合审查（模型通读全文、按体裁自定维度出评审意见）
```

## 数据边界

技能只固化**判定规则与输出格式**。需要真值的地方一律走端侧数据：

- 标准编号/名称/状态 → `KnowledgeCheck`（`action=standards`），读 `~/.reactor/knowledge/standards.json`；
- 术语白名单 → `KnowledgeCheck`（`action=terminology`）；规范库 → `action=rules`。

这些缓存的来源是管理台（企业服务端），技能自身不联网、也不内置标准数据。

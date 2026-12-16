# review-skills（审查技能·内置插件）

文件审查板块的 **1 个技能**——「综合审查」（`review-comprehensive`），**随安装包内置**，不经企业服务端下发，离线（内网无公网）环境下同样可用。

草稿区不再提供审查类型快捷卡片；用户直接在输入框提出审查请求（如「全面审查这份报告」「帮我校对这份文件」「核对引用的标准是否现行有效」）即可，由综合审查技能统一处理。模型先通读全文、按文档体裁确定评审维度并给出整篇评审意见；确定性工具（`ProofreadScan` / `KnowledgeCheck`）只承担取证职责。

## 为什么是内置插件而不是服务端技能

- 审查技能是**产品能力**，不是组织数据：所有用户拿到的判定规则、输出格式、错词表都应一致，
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

- 确定性校对扫描 → `ProofreadScan`（core 内置工具，一次解包 docx 正文/页眉页脚并扫描
  218 组错别字、标点、单位大小写、全角字母数字；错词表在 core 的 `proofread-dictionary.ts`，
  自动读 `~/.reactor/knowledge/terminology.json` 做白名单过滤）；
- 标准编号/名称/状态 → `KnowledgeCheck`（`action=standards`），读 `~/.reactor/knowledge/standards.json`；
- 术语白名单 → `KnowledgeCheck`（`action=terminology`）；规范库 → `action=rules`。

这三份缓存的来源是管理台（企业服务端），技能自身不联网、也不内置标准数据。

# 审查入口收口：去卡片、仅保留综合审查技能

**日期**：2026-12-16　**状态**：实施中

## 规则

文件审查不再在草稿区展示任何快捷卡片，也不设立「综合审查为默认入口」的设定。内置插件 `review-skills` 只保留 `review-comprehensive` 一个技能，移除原有的 5 个专项技能（`review-proofread` / `review-consistency` / `review-compare` / `review-contract` / `review-standard-check`）；用户通过自然语言提出审查请求时由技能描述触发综合审查。核心工具 `ProofreadScan` / `KnowledgeCheck` / `ReportReviewIssues` / `ExportReviewReport` 与结果面板、报告导出保持不变；错别字表以 core 的 `proofread-dictionary.ts` 为唯一来源。

## 影响与验收

- 草稿区不再渲染 `DraftReviewQuickActions`，提示词池无 review 条目，相关文件与回归测试删除；`chat.draft.review.heading` 文案移除。
- 插件清单、bootstrap / SEA / 远端资产清单只要求 `skills/review-comprehensive/SKILL.md`，插件版本同步为 0.4.0。
- `ProofreadScan` 词表对账测试改为校验内置词表 218 条且无重复；指向已删除技能文件的注释与文档同步更新。
- 验收：UI 相关测试（工具名/结果读取/分组/采纳）、core 审查测试与工具契约通过；类型检查、lint、架构检查无新增问题。

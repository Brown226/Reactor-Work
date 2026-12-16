import type { ScheduledAutomationTemplate } from "@/settings/automationTemplateCatalog.js";

/**
 * 内置定时任务模板（企业内网兜底目录）。
 *
 * 正常情况下模板由服务端 `/api/v1/client/scenes` 的 `scheduled-task` 场景下发；
 * Server-V2 暂未实现该运营目录、客户端也未配置云端地址时，自动化页会变成
 * 「无可用模板」。这里在服务端完全没有该场景时提供一组本地默认模板，
 * 字段与 `mapScheduledTemplates` 的映射结果保持一致（description/prompt 同源）。
 *
 * 文案可按交付需要直接修改；点击模板只预填新建表单，不会自动创建任务。
 */
export const BUILTIN_SCHEDULED_AUTOMATION_TEMPLATES: readonly ScheduledAutomationTemplate[] =
  [
    {
      id: "builtin-morning-dev-brief",
      title: { cn: "晨会动态", en: "Morning dev brief" },
      description: {
        cn: "汇总今天的代码变更和待跟进事项。",
        en: "Summarize today's code changes and follow-ups.",
      },
      prompt: {
        cn: "汇总今天的代码变更和待跟进事项。",
        en: "Summarize today's code changes and follow-ups.",
      },
      cronExpr: "0 9 * * 1-5",
      icon: "target",
    },
    {
      id: "builtin-noon-risk-review",
      title: { cn: "午间风险检查", en: "Noon risk review" },
      description: {
        cn: "检查当前项目的风险与阻塞项。",
        en: "Review risks and blockers in the current project.",
      },
      prompt: {
        cn: "检查当前项目的风险与阻塞项。",
        en: "Review risks and blockers in the current project.",
      },
      cronExpr: "0 12 * * 1-5",
      icon: "activity",
    },
    {
      id: "builtin-evening-release-notes",
      title: { cn: "晚间发布说明", en: "Evening release notes" },
      description: {
        cn: "整理今天的发布说明草稿。",
        en: "Draft release notes for today's changes.",
      },
      prompt: {
        cn: "整理今天的发布说明草稿。",
        en: "Draft release notes for today's changes.",
      },
      cronExpr: "0 18 * * 1-5",
      icon: "file",
    },
    {
      id: "builtin-weekly-project-list",
      title: { cn: "每周项目清单", en: "Weekly project list" },
      description: {
        cn: "汇总本周项目进展与下周计划。",
        en: "Summarize this week's project progress and next week's plan.",
      },
      prompt: {
        cn: "汇总本周项目进展与下周计划。",
        en: "Summarize this week's project progress and next week's plan.",
      },
      cronExpr: "0 9 * * 1",
      icon: "list",
    },
  ];

import { useMemo } from "react";
import type { Locale, ZCodeProvider, AgentSummary } from "@zcode/shared";
import { useSubagents } from "@/hooks/useSubagents.js";
import { buildSubagentMentionMarkdown } from "@/mentions/mentionMarkdown.js";
import { filterMentionItemsWithOptions } from "@/mentions/mentionSearch.js";
import type { MentionCategoryResult, MentionItem } from "@/mentions/mentionTypes.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

type SubagentMentionInput = Pick<
  AgentSummary,
  "id" | "name" | "description" | "path" | "scope" | "source" | "enabled" | "modelSelection"
>;

function getSubagentSourcePriority(agent: SubagentMentionInput): number {
  // 数值越小越优先；与运行时 applyRuntimePrecedence 的同名结果对齐（§4.4：server 遮蔽 user/workspace）。
  if (agent.source === "server") {
    return -1;
  }
  if (agent.scope === "workspace") {
    return 0;
  }
  if (agent.source === "user") {
    return 1;
  }
  return 2;
}

function getSubagentSourceLabel(agent: SubagentMentionInput, locale?: Locale): string {
  const zh = locale === "zh-CN";
  if (agent.source === "server") {
    return zh ? "企业" : "Enterprise";
  }
  if (agent.scope === "workspace") {
    return zh ? "工作区" : "Workspace";
  }
  if (agent.source === "plugin") {
    return zh ? "插件" : "Plugin";
  }
  if (agent.source === "built-in") {
    return zh ? "内置" : "Built-in";
  }
  return zh ? "用户" : "User";
}

/**
 * 内置专家的中文展示名与说明。
 *
 * 运行时下发的是英文名称（`general-purpose` / `Explore`）和英文描述，这两条是内置
 * profile 的固定文案；插入载体仍然是 `@name`，所以只改展示层（displayLabel），
 * 与插件 `displayLabel` 同一套语义。其它语言回退运行时原文。
 */
const BUILTIN_SUBAGENT_ZH: Record<string, { name: string; description: string }> = {
  "general-purpose": {
    name: "通用",
    description:
      "通用子智能体：研究复杂问题、搜索代码并执行多步骤任务；不确定能否在前几次就找到目标时，交给它搜索。",
  },
  explore: {
    name: "探索",
    description:
      "只读检索子智能体：在大量文件、目录和命名约定中做广度搜索，只返回结论而不读全文，不做评审。",
  },
};

export function mapSubagentsToMentionItemsForTest(
  agents: SubagentMentionInput[],
  locale?: Locale,
): MentionItem[] {
  const uniqueAgentsByName = new Map<string, SubagentMentionInput>();
  for (const agent of agents) {
    if (!agent.enabled) {
      continue;
    }
    const key = agent.name.trim().toLowerCase();
    if (!key) {
      continue;
    }
    const current = uniqueAgentsByName.get(key);
    if (!current || getSubagentSourcePriority(agent) < getSubagentSourcePriority(current)) {
      uniqueAgentsByName.set(key, agent);
    }
  }

  return [...uniqueAgentsByName.values()].map((agent) => {
    const sourceLabel = getSubagentSourceLabel(agent, locale);
    const builtinZh =
      locale === "zh-CN" && agent.source === "built-in"
        ? BUILTIN_SUBAGENT_ZH[agent.name.trim().toLowerCase()]
        : undefined;
    const model = agent.modelSelection
      ? `${agent.modelSelection.providerId}/${agent.modelSelection.modelId}`
      : undefined;
    const descriptionText = builtinZh?.description ?? agent.description;
    return {
      id: `subagent:${agent.id}`,
      category: "subagents",
      label: agent.name,
      ...(builtinZh ? { displayLabel: builtinZh.name } : {}),
      description: descriptionText ? `${sourceLabel} · ${descriptionText}` : sourceLabel,
      value: agent.name,
      markdown: buildSubagentMentionMarkdown(agent.name),
      keywords: [
        agent.name,
        agent.description,
        agent.scope,
        agent.source,
        sourceLabel,
        builtinZh?.name ?? "",
        builtinZh?.description ?? "",
        model ?? "",
        agent.path,
      ],
      data: {
        path: agent.path,
        scope: agent.scope,
        source: agent.source,
        model,
      },
    } satisfies MentionItem;
  });
}

export function useSubagentsMentionProvider(
  workspacePath: string | null,
  provider: ZCodeProvider,
  query: string,
  enabled: boolean,
  emptyText: string,
  title: string,
): MentionCategoryResult {
  const { agents, loading, error } = useSubagents(workspacePath, provider);
  const { locale } = useZCodeIntl();

  const allItems = useMemo(
    () => mapSubagentsToMentionItemsForTest(agents, locale),
    [agents, locale],
  );

  const items = useMemo(
    () =>
      filterMentionItemsWithOptions(allItems, query, {
        // Bugfix：subagent 候选通常数量很少，空 query 时也是执行入口。
        // 复用通用 mention 的 3 条预览会把第 4 个之后的 agent 藏起来，用户误以为没加载。
        requireQuery: false,
      }),
    [allItems, query],
  );

  return {
    items: enabled ? items : [],
    loading,
    error: error ? new Error(error) : null,
    emptyText,
    title,
  };
}

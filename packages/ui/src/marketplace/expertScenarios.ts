import type { ServerAgentDefinition } from "@zcode/shared";

/**
 * 专家广场「按场景浏览」的数据装配。
 *
 * 背景：市场页原来只有「分类 chips + 卡片网格」一层结构，用户必须读懂每个专家的
 * `persona` / `description` 才知道该选谁。场景栏把入口前移到「我要干什么」：
 * 一个场景一张卡，卡内直接列出该场景下最值得点的 2–3 位专家，点击即召唤。
 *
 * 数据来源不新增服务端字段：场景 = 分类 chips 去掉「全部」，顺序沿用 `deriveCategories`
 * 的「条目多的在前」，与筛选栏同源，避免两套分类漂移。
 *
 * 为什么单独成文件：装配规则（取几个场景、每个场景取几位、怎么排序）属于产品口径，
 * 放在页面里会与筛选/排序/搜索状态混在一起，后续调整（例如加策展权重）不好定位。
 */

/** 场景栏一屏可见 3 张，超过的部分横滑；场景多于该值才值得渲染（否则和 chips 重复）。 */
export const EXPERT_SCENARIO_MIN_COUNT = 2;

/** 单个场景最多列几位专家：3 位是「一屏 3 张卡、每张卡 3 行」的整理上限。 */
const MAX_AGENTS_PER_SCENARIO = 3;

/** 场景栏最多渲染几个场景：超过后横滑成本高于直接看 chips。 */
const MAX_SCENARIOS = 6;

export interface ExpertScenario {
  /** 场景标识：分类码的小写形式，用于埋点 / 测试定位。 */
  id: string;
  /** 场景标题：已按当前语言解析过的分类文案。 */
  label: string;
  agents: ServerAgentDefinition[];
}

/**
 * 场景封面图（可选）。
 *
 * 参考项目为每个场景配了 webp 插画，但那是第三方素材（MIT 只覆盖代码，不覆盖素材），
 * 且新增分类必须补图。这里默认不配图：没有条目时回落成渐变底 + 纯文字，
 * 只对确实需要的场景按分类码补一张，避免把「加分类」变成「加图片」。
 */
export const EXPERT_SCENARIO_ARTWORK: Partial<Record<string, string>> = {};

interface BuildExpertScenariosInput {
  agents: readonly ServerAgentDefinition[];
  /** `deriveCategories` 的结果：包含开头的 `all`，按条目数降序。 */
  categories: readonly string[];
  /** 分类码 → 当前语言文案（未知码原样返回）。 */
  labelOf: (code: string) => string;
}

/** 场景内排序：已安装优先，其次使用量，最后热度——「能直接用」的排最前面。 */
function compareScenarioAgents(left: ServerAgentDefinition, right: ServerAgentDefinition): number {
  if (left.installed !== right.installed) return left.installed ? -1 : 1;
  if (left.uses !== right.uses) return right.uses - left.uses;
  return right.hot - left.hot;
}

function matchesCategory(agent: ServerAgentDefinition, code: string): boolean {
  const target = code.toLowerCase();
  const fields = [agent.category ?? "", ...agent.tags];
  return fields.some((field) => field.trim().toLowerCase() === target);
}

export function buildExpertScenarios({
  agents,
  categories,
  labelOf,
}: BuildExpertScenariosInput): ExpertScenario[] {
  const scenarios: ExpertScenario[] = [];
  for (const code of categories) {
    if (code === "all") continue;
    const members = agents.filter((agent) => matchesCategory(agent, code));
    if (members.length === 0) continue;
    scenarios.push({
      id: code.toLowerCase(),
      label: labelOf(code),
      agents: [...members].sort(compareScenarioAgents).slice(0, MAX_AGENTS_PER_SCENARIO),
    });
    if (scenarios.length >= MAX_SCENARIOS) break;
  }
  return scenarios;
}

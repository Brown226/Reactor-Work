/**
 * [本地定制] 主持人改写：群主先出一份 JSON 计划，再按计划派工。
 *
 * 为什么要这道工序：只把用户原话广播给每个人，三个专家会各自理解、重复劳动；
 * 让群主先拆成「谁做什么、交什么」，成员拿到的是自己的任务书而不是同一句话。
 *
 * 为什么必须有超时回退：多一次模型往返就有多一次卡住的机会。判据是「等 8 秒」，
 * 超时 / 解析失败 / 群主没回，一律退回「原话直发」——宁可少一次改写，不能把消息卡死。
 */

/** 少于这个字数不值得拆（「继续」「好」这类短句只会让主持人浪费一轮）。 */
const PLAN_MIN_LENGTH = 14;

/** 分句后至少两段、总长过线也算「有活可拆」（「前端要页面，后端要接口」这种短句）。 */
const PLAN_MIN_CLAUSE_LENGTH = 10;

/** 等主持人出计划的上限：超过就按原话发。 */
export const PLAN_TIMEOUT_MS = 8000;

/** 计划最多派给多少人（防止一条消息把整群炸起来）。 */
const PLAN_MAX_TASKS = 6;

export interface PlanCandidate {
  id: string;
  name?: string;
  role?: string;
  instructions?: string;
}

export interface PlannedTask {
  botId: string;
  brief: string;
}

/**
 * 是否值得先让主持人拆一次。
 *
 * 三个条件同时成立才拆：群里有 ≥2 人、这句没 @ 任何人（点名已经是明确指令，
 * 再拆就是多此一举）、文本足够长（短句没有可拆的信息量）。
 */
export function shouldPlanGroupTurn(input: {
  members: PlanCandidate[];
  text: string;
}): boolean {
  if (input.members.length < 2) return false;
  if (
    input.members.some(
      (member) => member.name && input.text.includes(`@${member.name}`),
    )
  ) {
    return false;
  }
  return input.text.replace(/\s+/g, "").length >= PLAN_MIN_LENGTH ||
    (input.text
      .split(/[，,；;。\n]+/)
      .filter((clause) => clause.trim().length > 0).length >= 2 &&
      input.text.replace(/\s+/g, "").length >= PLAN_MIN_CLAUSE_LENGTH);
}

/** 给群主的规划指令：只要 JSON，不要散文。 */
export function buildPlanPrompt(input: {
  text: string;
  members: PlanCandidate[];
  roomName?: string;
}): string {
  const roster = input.members
    .map((member) => {
      const bits = [`id=${member.id}`, `名字=${member.name ?? ""}`];
      if (member.role?.trim()) bits.push(`职责=${member.role.trim()}`);
      if (member.instructions?.trim()) {
        bits.push(`说明=${member.instructions.trim().slice(0, 160)}`);
      }
      return `- ${bits.join(" · ")}`;
    })
    .join("\n");

  return [
    "<plan_request>",
    `你是群${input.roomName ? `「${input.roomName}」` : ""}的协调人。用户在群里说：`,
    "",
    "<user_message>",
    input.text.trim(),
    "</user_message>",
    "",
    "不要自己动手，也不要直接回答用户。只输出一个 JSON 对象，宿主会据此派工：",
    '{"tasks":[{"botId":"成员id","brief":"给这个成员的任务说明书"}]}',
    "",
    "规则：",
    `- botId 只能从下面的成员里选，原样照抄；最多 ${PLAN_MAX_TASKS} 个；`,
    "- 只列真正需要干活的成员，不需要的不要列；",
    "- brief 一到三句，写清「做什么、交什么、做到什么算完成」，不要复述用户原话；",
    "- 只输出 JSON，不要解释、不要 Markdown 代码块。",
    "",
    "<members>",
    roster,
    "</members>",
    "</plan_request>",
  ].join("\n");
}

/** 从模型回复里抠出计划；格式不对就是 `null`（调用方退回原话派工）。 */
export function parseHostPlan(
  reply: string,
  members: PlanCandidate[],
): PlannedTask[] | null {
  const text = (reply ?? "").trim();
  if (!text) return null;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const rawTasks = (parsed as { tasks?: unknown }).tasks;
  if (!Array.isArray(rawTasks)) return null;

  const known = new Set(members.map((member) => member.id));
  const out: PlannedTask[] = [];
  const seen = new Set<string>();
  for (const entry of rawTasks) {
    if (!entry || typeof entry !== "object") continue;
    const botId = String((entry as { botId?: unknown }).botId ?? "").trim();
    const brief = String((entry as { brief?: unknown }).brief ?? "").trim();
    if (!botId || !brief || !known.has(botId) || seen.has(botId)) continue;
    seen.add(botId);
    out.push({ botId, brief: brief.slice(0, 600) });
    if (out.length >= PLAN_MAX_TASKS) break;
  }
  // 一条都没解析出来 = 计划不可用：交给调用方回退，不要派一张空工单。
  return out.length > 0 ? out : null;
}
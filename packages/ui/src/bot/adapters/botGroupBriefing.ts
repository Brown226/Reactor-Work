/**
 * [本地定制] 群派工的上下文组装。
 *
 * 为什么单独一个文件：Reactor 的群聊是「一个话题 + 每个成员各自会话」，调度由应用
 * 侧完成（见 botStore 的 send）。之前派工时只拼了 `<group_goal>` + 用户原话，
 * 成员既不知道自己在团队里的职责，也读不到群公告、看不到其他成员说过什么，
 * 行为上就是「N 个陌生人各答一遍」。
 *
 * 这里按 Octop 团队准则的语义组装几块上下文（对应它的 AGENTS.md）：
 *   - `<team_agreement>`：群公告（房间约定），每个成员发言前都要读到；
 *   - `<team_roster>`：成员名单与职责，成员互相知道有谁；
 *   - `<your_role>`：自己的职责 + 创建时写的角色说明（instructions）；
 *   - `<recent_speaks>`：其他成员上一轮的结论，避免重复劳动；
 *   - `<group_goal>`：当前阶段目标与任务；
 *   - `<dispatch_rule>`：这一轮的边界（只做自己那份 / 群主只协调不执行）。
 *
 * 只做字符串组装，不读写存储，便于单测与复用。
 */

export interface BriefingMember {
  id: string;
  name: string;
  /** 侧栏标签（组织角色），如「研究」「行政」。 */
  role?: string;
  /** 创建时写的角色说明，给模型的指令。 */
  instructions?: string;
}

export interface BriefingGoal {
  objective?: string;
  stageTitle?: string;
  tasks?: string[];
}

export interface BriefingInput {
  /** 当前要派工的成员。 */
  self: BriefingMember;
  /** 群内全部成员（含 self）。 */
  members: BriefingMember[];
  /** 群主 id；缺省表示这个群没有指定协调人。 */
  adminId?: string;
  /** 这一轮一共几个人发言；>1 表示团队协作，要划清边界。 */
  speakerCount: number;
  /** 群公告（room.notice）。 */
  notice?: string;
  /** 当前阶段目标。 */
  goal?: BriefingGoal | null;
  /** 其他成员上一轮的结论（已经截断）。 */
  recentSpeaks?: Array<{ name: string; text: string }>;
  /** 自己的工作目录（Bot 设置里的「工作文件夹」）。 */
  workspace?: string;
}

/** 单条发言摘要的上限：太长会把上下文挤满，只留结论。 */
export const SPEAK_EXCERPT_LIMIT = 240;

const clip = (text: string, limit: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
};

const describeMember = (member: BriefingMember): string => {
  const bits = [member.role?.trim(), clip(member.instructions ?? "", 60)].filter(
    Boolean,
  );
  return bits.length > 0 ? `${member.name}（${bits.join("；")}）` : member.name;
};

/**
 * 组装一条派工消息的上下文前缀。
 *
 * 没有任何可用信息时返回空串，调用方直接发用户原话即可（保持旧行为）。
 */
export function buildGroupBriefing(input: BriefingInput): string {
  const { self, members, adminId, speakerCount, notice, goal, recentSpeaks, workspace } = input;
  const blocks: string[] = [];

  const agreement = notice?.trim();
  if (agreement) {
    blocks.push(
      ["<team_agreement>", "这是本群的共同约定，每次发言前都要遵守：", agreement, "</team_agreement>"].join(
        "\n",
      ),
    );
  }

  if (members.length > 0) {
    const lines = members.map((member) => {
      const marks = [
        member.id === self.id ? "你" : "",
        member.id === adminId ? "协调人" : "",
      ].filter(Boolean);
      const suffix = marks.length > 0 ? `［${marks.join(" · ")}］` : "";
      return `- ${describeMember(member)}${suffix}`;
    });
    blocks.push(
      ["<team_roster>", "这个群里的成员：", ...lines, "</team_roster>"].join("\n"),
    );
  }

  const roleLines: string[] = [`你在这个团队里是「${self.name}」。`];
  if (self.role?.trim()) roleLines.push(`职责标签：${self.role.trim()}`);
  if (self.instructions?.trim()) {
    roleLines.push("你的工作说明：", self.instructions.trim());
  }
  if (workspace?.trim()) {
    // [本地定制] 每人一个自己的工作目录：中间产物、草稿、交付物都放这里，
    // 不要往别人的目录或仓库根乱写。没有配置时（跟随工作区根）不输出这一块。
    roleLines.push(`你的工作目录：${workspace.trim()}`, "自己的中间产物与交付物放在这个目录里，不要写进其他成员的目录。");
  }
  blocks.push(["<your_role>", ...roleLines, "</your_role>"].join("\n"));

  const speaks = (recentSpeaks ?? []).filter(
    (entry) => entry.text.trim() !== "" && entry.name !== self.name,
  );
  if (speaks.length > 0) {
    blocks.push(
      [
        "<recent_speaks>",
        "其他成员上一轮的结论（不要重复他们已经做完的部分）：",
        ...speaks.map((entry) => `- ${entry.name}：${clip(entry.text, SPEAK_EXCERPT_LIMIT)}`),
        "</recent_speaks>",
      ].join("\n"),
    );
  }

  const goalLines: string[] = [];
  if (goal?.objective?.trim()) goalLines.push(`目标：${goal.objective.trim()}`);
  if (goal?.stageTitle?.trim()) goalLines.push(`当前阶段：${goal.stageTitle.trim()}`);
  for (const task of goal?.tasks ?? []) {
    if (task.trim()) goalLines.push(`- ${task.trim()}`);
  }
  if (goalLines.length > 0) {
    blocks.push(["<group_goal>", ...goalLines, "</group_goal>"].join("\n"));
  }

  if (speakerCount > 1) {
    const isAdmin = Boolean(adminId) && adminId === self.id;
    blocks.push(
      isAdmin
        ? [
            "<dispatch_rule>",
            "你是这个群的协调人，不是执行人：这一轮先说明你把这件活怎么分给成员、每人要交付什么，" +
              "然后交给他们去做。不要自己完成调研、写文件、改代码或跑命令——那些交给对应成员。",
            "</dispatch_rule>",
          ].join("\n")
        : [
            "<dispatch_rule>",
            "这一轮团队一起处理同一件事：只完成你职责范围内的部分，" +
              "不要替其他成员代做，也不要重复他们已经做完的结论。" +
              "结束时用一两句说明你交付了什么、还需要谁配合。",
            "</dispatch_rule>",
          ].join("\n"),
    );
  }

  return blocks.join("\n\n");
}

/** 派工消息 = 上下文 + 用户原话（原话单独包一层，避免和上下文混在一起被改写）。 */
export function buildDispatchText(briefing: string, text: string): string {
  return briefing
    ? `${briefing}\n\n<user_message>\n${text}\n</user_message>`
    : text;
}

/**
 * 主持人改写过的一轮：成员拿到的是任务书，不是用户原话。
 *
 * 与 `buildDispatchText` 的区别就在这里——Octop 团队准则明确「不要广播用户原话」，
 * 改写后每个人只看到自己的边界与交付点；原话只留在 `<group_context>` 里供查证。
 */
export function buildPlannedDispatchText(
  briefing: string,
  brief: string,
  original: string,
): string {
  const body = `<task_brief>\n${brief.trim()}\n</task_brief>`;
  const context = `<group_context>\n${original.trim()}\n</group_context>`;
  return briefing ? `${briefing}\n\n${body}\n\n${context}` : `${body}\n\n${context}`;
}

/**
 * 群主在一轮多人协作里只协调、不执行：禁掉所有会产生副作用的工具。
 *
 * 依据：Octop 团队准则的红线是「主持人自己尽量不要干活」，host 只保留派工/记忆/
 * 时间/发文件几个工具。Reactor 的成员能力来自同一个 Agent 运行时，没有独立的
 * host 工具集，所以这里用 per-turn denylist 把执行类工具摘掉。
 *
 * 只读工具（Read/Grep/Glob）保留：协调人需要看清材料才能把活分对。
 */
export const HOST_DENIED_TOOLS = [
  "Write",
  "Edit",
  "ApplyPatch",
  "Bash",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "Task",
];

/** 这一轮要不要给该成员上「只协调」约束。 */
export function hostDenylistFor(params: {
  memberId: string;
  adminId?: string;
  speakerCount: number;
}): string[] | undefined {
  const { memberId, adminId, speakerCount } = params;
  if (!adminId || speakerCount < 2) return undefined;
  return memberId === adminId ? HOST_DENIED_TOOLS : undefined;
}
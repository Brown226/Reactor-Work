/**
 * [本地定制] Agents 集群的界面文案。
 *
 * 单独成文件的原因：BotClusterView 已经接近 800 行的 lint 上限，把这组纯文案
 * 搬出来后视图只留一行 `labels={createBotClusterLabels(locale)}`。
 * 文案覆盖集群页（标题 / Tabs / 工具条 / 空态）、卡片和对话返回条。
 */
export function createBotClusterLabels(locale: string): Record<string, string> {
  const zh = locale.startsWith("zh");
  return {
    experts: zh ? "专家" : "Experts",
    teams: zh ? "团队" : "Teams",
    createExpert: zh ? "创建专家" : "Create expert",
    createTeam: zh ? "创建团队" : "Create team",
    teamsEmptyTitle: zh ? "还没有团队" : "No teams yet",
    teamsEmptyBody: zh
      ? "把几个专家组成团队，一起处理同一件事。"
      : "Put a few experts in a team so they can work on one thing together.",
    teamsCreateFirst: zh ? "创建第一个团队" : "Create the first team",
    refresh: zh ? "刷新" : "Refresh",
    order: zh ? "显示顺序" : "Order",
    orderRecent: zh ? "最近对话" : "Recent chats",
    orderCreated: zh ? "最近创建" : "Recently created",
    orderEarliest: zh ? "最早创建" : "Earliest created",
    agentsTitle: zh ? "Agents 集群" : "Agents",
    agentsSubtitle: zh
      ? "管理你的专家与团队，从卡片直接开始对话。"
      : "Manage your experts and teams, and start a conversation from a card.",
    searchExperts: zh ? "搜索专家" : "Search experts",
    searchTeams: zh ? "搜索团队" : "Search teams",
    expertsUnit: zh ? "位专家" : "experts",
    teamsUnit: zh ? "个团队" : "teams",
    membersUnit: zh ? "位成员" : "members",
    expertRole: zh ? "专家" : "Expert",
    expertsEmptyTitle: zh ? "还没有专家" : "No experts yet",
    expertsEmptyBody: zh
      ? "创建第一个专家，它会出现在这里。"
      : "Create your first expert to get started.",
    expertsCreateFirst: zh ? "创建第一个专家" : "Create the first expert",
    backToAgents: zh ? "Agents 集群" : "Agents",
    settings: zh ? "设置" : "Settings",
    pickAgent: zh ? "从卡片里选一个专家开始对话。" : "Pick an expert to start.",
    loading: zh ? "正在加载…" : "Loading…",
    untitled: zh ? "未命名" : "Untitled",
  };
}

import type { ProjectTree } from "@/project-sidebar/contract.js";

export interface BotWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
}

/**
 * Agents 集群的 Agent 列表来自全局项目树，但会话属于各自的 Agent 项目。
 * 读取/发送/审批等操作必须按 task 或项目主 root 路由 workspace；统一用当前视图的
 * workspace 会让跨工作区打开的会话冷恢复报 project.session-lineage-invalid，
 * 随后 sendText 被 proto.sessionNotFound 拒绝。
 */
export function createBotWorkspaceRouting(fallback: BotWorkspaceTarget) {
  const taskTargets = new Map<string, BotWorkspaceTarget>();
  const botTargets = new Map<string, BotWorkspaceTarget>();
  let loading: Promise<void> | null = null;
  let indexed = false;

  const targetOf = (
    workspacePath: string,
    workspaceIdentity: string | undefined,
  ): BotWorkspaceTarget => {
    const identity =
      workspaceIdentity?.trim() ||
      (workspacePath === fallback.workspacePath
        ? fallback.workspaceIdentity
        : undefined);
    return {
      workspacePath,
      ...(identity ? { workspaceIdentity: identity } : {}),
    };
  };

  const index = (tree: ProjectTree) => {
    for (const task of tree.tasks) {
      if (!task.workspacePath) continue;
      taskTargets.set(
        task.taskId,
        targetOf(task.workspacePath, task.workspaceIdentity),
      );
    }
    for (const project of tree.projects) {
      const root =
        project.roots.find((entry) => entry.isPrimary) ?? project.roots[0];
      if (!root) continue;
      botTargets.set(project.id, targetOf(root.rootPath, undefined));
    }
    indexed = true;
  };

  const ensureIndexed = (loadTree: () => Promise<ProjectTree>) => {
    if (loading) return loading;
    if (indexed) return Promise.resolve();
    loading = (async () => {
      try {
        index(await loadTree());
      } finally {
        loading = null;
      }
    })();
    return loading;
  };

  return {
    index,
    /** 新建的 deferred 草稿可能还没进任务索引，先记住它创建时使用的工作区。 */
    rememberTask(taskId: string, target: BotWorkspaceTarget) {
      taskTargets.set(taskId, target);
    },
    async forTask(
      taskId: string,
      loadTree: () => Promise<ProjectTree>,
    ): Promise<BotWorkspaceTarget> {
      const known = taskTargets.get(taskId);
      if (known) return known;
      await ensureIndexed(loadTree);
      return taskTargets.get(taskId) ?? fallback;
    },
    async forBot(
      botId: string,
      loadTree: () => Promise<ProjectTree>,
    ): Promise<BotWorkspaceTarget> {
      const known = botTargets.get(botId);
      if (known) return known;
      await ensureIndexed(loadTree);
      return botTargets.get(botId) ?? fallback;
    },
  };
}

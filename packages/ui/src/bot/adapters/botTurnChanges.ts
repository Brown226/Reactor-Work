/**
 * [本地定制] Bot 集群的「按轮次文件改动」适配。
 *
 * 从 BotClusterView 拆出，原因有两个：
 * 1. BotClusterView 已接近单文件 800 行上限，这批快照读取/聚合逻辑不该再堆进去；
 * 2. 它本质是「宿主 ZCodeTaskSnapshot → DS-Bot 改动卡」的适配，放在 adapters 更合适。
 *
 * 数据源：`getTaskSnapshot()` 返回的 `ZCodeTaskSnapshot`（= `ZCodeSessionFile`），
 * 同时带 `messages[].turnIndex` 与按 turn 分组的 `fileChanges`。
 */
import { computeLineChangeStat } from "@zcode/shared";
import { buildPerTurnChangeSummaries } from "@zcode/services";

/** 一轮的文件快照（改动审查端点用）。 */
export interface TurnFileChange {
  path: string;
  display: string;
  added: number;
  deleted: number;
  beforeContent: string | null;
  afterContent: string;
}

/** 一轮的文件改动摘要（宿主 `buildPerTurnChangeSummaries` 的输出形状 + 卡片别名）。 */
export interface TurnChangeSummary {
  fileCount: number;
  /** `ChangesCard` 读的别名（宿主字段叫 fileCount）。 */
  total: number;
  added: number;
  removed: number;
  /** `ChangesCard` 读的别名（宿主字段叫 removed）。 */
  deleted: number;
  files: Array<{ path: string; added: number; removed: number }>;
}

/** 改动摘要 + 「运行时 messageId → 持久化 turnIndex」映射。 */
export interface TurnChanges {
  summaries: Map<number, TurnChangeSummary>;
  turnByMessageId: Map<string, number>;
}

/** 只声明适配层实际用到的服务形状，避免把整个 useServices 类型拖进来。 */
export interface TurnChangesServices {
  zcodeTaskService: {
    getTaskSnapshot(params: {
      taskId: string;
      workspacePath: string;
      workspaceIdentity?: string;
      messageLimit?: number;
      toolLimit?: number;
    }): Promise<unknown>;
  };
}

export interface TurnChangesTarget {
  taskId: string;
  workspacePath: string;
  workspaceIdentity?: string;
}

/**
 * 读该会话的 per-turn 文件改动摘要，并建立 messageId → turnIndex 映射。
 *
 * 为什么需要映射：`readSessionMessages` 返回的运行时 `info` 没有 `turnIndex`，
 * 只有 `messageId`；`turnIndex` 在持久化消息上。两边通过 messageId 对齐。
 * 持久化消息还可能带 `mergedMessageIds`（投影合并前的原始消息 id），一并映射。
 *
 * 任何一步失败都返回 undefined：改动卡是附加信息，不该影响聊天渲染。
 */
export async function readTurnChanges(
  services: TurnChangesServices,
  target: TurnChangesTarget,
): Promise<TurnChanges | undefined> {
  try {
    const snapshot = await services.zcodeTaskService.getTaskSnapshot({
      taskId: target.taskId,
      workspacePath: target.workspacePath,
      ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
      messageLimit: 0,
      toolLimit: 0,
    });
    const fileChanges = (snapshot as { fileChanges?: unknown })?.fileChanges;
    if (!Array.isArray(fileChanges) || fileChanges.length === 0) return undefined;

    // 1) 建 messageId → turnIndex 映射。
    const turnByMessageId = new Map<string, number>();
    const persistedMessages = (snapshot as { messages?: unknown })?.messages;
    if (Array.isArray(persistedMessages)) {
      for (const message of persistedMessages) {
        const row = message as {
          id?: unknown;
          mergedMessageIds?: unknown;
          turnIndex?: unknown;
        };
        if (typeof row.turnIndex !== "number") continue;
        const ids: string[] = [];
        if (typeof row.id === "string") ids.push(row.id);
        if (Array.isArray(row.mergedMessageIds)) {
          for (const id of row.mergedMessageIds) {
            if (typeof id === "string") ids.push(id);
          }
        }
        for (const id of ids) turnByMessageId.set(id, row.turnIndex);
      }
    }

    // 2) 算每轮摘要。
    const summaries = buildPerTurnChangeSummaries(
      fileChanges as Parameters<typeof buildPerTurnChangeSummaries>[0],
    );
    const result = new Map<number, TurnChangeSummary>();
    for (const [turnIndex, summary] of summaries) {
      // 空摘要不挂：没有文件的轮次不该出现一张「改了 0 个文件」的卡片。
      if (!summary || summary.fileCount === 0 || summary.files.length === 0) continue;
      result.set(turnIndex, {
        fileCount: summary.fileCount,
        // `ChangesCard` 读的是 total / deleted；宿主摘要字段叫 fileCount / removed。
        // 不补这两个别名，卡片上的「N 个文件」会回退到 files.length（碰巧对），
        // 但删除行数会一直显示 0。
        total: summary.fileCount,
        added: summary.added,
        removed: summary.removed,
        deleted: summary.removed,
        files: summary.files.map((file) => ({
          path: file.path,
          added: file.added,
          removed: file.removed,
        })),
      });
    }
    if (result.size === 0) return undefined;
    return { summaries: result, turnByMessageId };
  } catch {
    return undefined;
  }
}

/**
 * 按轮次读文件快照（改动审查端点用）。
 *
 * 与 `readTurnChanges` 的区别：那个只返回统计摘要给卡片显示；这个返回
 * before/after 全文，给审查浮层算真正的行级 diff。数据都来自同一份
 * `getTaskSnapshot().fileChanges`，按 path 聚合「第一次写入前的原文 →
 * 最后一次写入后的正文」，与宿主 `buildPerTurnChangeSummaries` 的口径一致。
 */
export async function readTurnFileChangesFromSnapshot(
  services: TurnChangesServices,
  target: TurnChangesTarget,
  turnIndex: number,
): Promise<{ files: TurnFileChange[] } | null> {
  try {
    const snapshot = await services.zcodeTaskService.getTaskSnapshot({
      taskId: target.taskId,
      workspacePath: target.workspacePath,
      ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
      messageLimit: 0,
      toolLimit: 0,
    });
    const fileChanges = (snapshot as { fileChanges?: unknown })?.fileChanges;
    if (!Array.isArray(fileChanges)) return null;
    const turn = fileChanges.find(
      (entry) => (entry as { turnIndex?: unknown })?.turnIndex === turnIndex,
    ) as { snapshots?: unknown } | undefined;
    if (!turn || !Array.isArray(turn.snapshots) || turn.snapshots.length === 0) {
      return null;
    }

    // 同一文件在一轮里可能写多次：before 取第一次，after 取最后一次。
    const byPath = new Map<
      string,
      { beforeContent: string | null; afterContent: string; writeCount: number }
    >();
    for (const raw of turn.snapshots) {
      const entry = raw as {
        path?: unknown;
        beforeContent?: unknown;
        afterContent?: unknown;
        writeCount?: unknown;
      };
      if (typeof entry.path !== "string") continue;
      const beforeContent =
        typeof entry.beforeContent === "string" ? entry.beforeContent : null;
      const afterContent =
        typeof entry.afterContent === "string" ? entry.afterContent : "";
      const writeCount =
        typeof entry.writeCount === "number" ? entry.writeCount : 1;
      const existing = byPath.get(entry.path);
      if (existing) {
        existing.afterContent = afterContent;
        existing.writeCount += writeCount;
      } else {
        byPath.set(entry.path, { beforeContent, afterContent, writeCount });
      }
    }

    const files: TurnFileChange[] = Array.from(byPath.entries()).map(
      ([path, file]) => {
        const stat = computeLineChangeStat(file.beforeContent, file.afterContent);
        return {
          path,
          display: path,
          added: stat.added,
          deleted: stat.removed,
          beforeContent: file.beforeContent,
          afterContent: file.afterContent,
        };
      },
    );
    return files.length > 0 ? { files } : null;
  } catch {
    return null;
  }
}

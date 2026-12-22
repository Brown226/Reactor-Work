import { existsSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { zcodeTaskMetaSchema, zcodeTaskModeSchema } from "@zcode/shared";
import {
  insertRow,
  mergeCommonRows,
  openExistingSqlite,
  optionalText,
  quoteIdentifier,
  safeNumber,
  tableColumns,
  tableExists,
  updateRow,
  withAttachedSqlite,
} from "./sqlite.js";
import {
  buildLegacySnapshotPlan,
  restoreLegacySnapshotSession,
  scanLegacySnapshots,
  type LegacySnapshotPlan,
  type SnapshotIndexEntry,
} from "./snapshot.js";
import { liveSessionInfoMap, type SessionInfo } from "./sessions.js";

const TASK_COLUMNS_FALLBACKS: Record<string, string> = {
  cli_created_at: "NULL",
  cli_title: "''",
  cli_updated_at: "NULL",
  created_at: "0",
  updated_at: "0",
  title: "''",
  provider: "NULL",
  mode: "''",
  archived: "0",
  deleted: "0",
  cli_deleted: "0",
};

function selectColumnExpression(columns: string[], column: string): string {
  return columns.includes(column)
    ? quoteIdentifier(column)
    : `${TASK_COLUMNS_FALLBACKS[column] ?? "NULL"} AS ${quoteIdentifier(column)}`;
}

function parseMeta(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function metaTaskId(raw: unknown): string {
  const meta = parseMeta(raw);
  return typeof meta?.taskId === "string" ? meta.taskId.trim() : "";
}

/**
 * 旧索引合并进来的行只带部分 meta（多数缺 traceId），而 taskIndexRepo 读取时按
 * zcodeTaskMetaSchema 校验，缺字段会逐行刷 warn 并丢掉展示字段。
 * 这里按 schema 必填项补齐并归一 provider；已合法则返回 null，避免无意义写入。
 */
function normalizeTaskMetaJson(
  row: Record<string, unknown>,
  taskId: string,
  session?: SessionInfo,
): string | null {
  const meta = parseMeta(row.meta_json) ?? {};
  const workspacePath =
    optionalText(meta.workspacePath) ||
    optionalText(row.workspace_path) ||
    session?.directory.trim() ||
    "";
  if (!workspacePath) return null;
  const next: Record<string, unknown> = { ...meta };
  if (optionalText(next.taskId) !== taskId) next.taskId = taskId;
  if (!optionalText(next.traceId)) {
    next.traceId = session?.traceId || `zcode-${taskId}`;
  }
  if (typeof next.title !== "string" || !next.title) {
    next.title =
      optionalText(row.title) || optionalText(row.cli_title) || session?.title.trim() || "";
  }
  if (!optionalText(next.workspacePath)) next.workspacePath = workspacePath;
  const createdAt = safeNumber(row.cli_created_at) || safeNumber(row.created_at);
  if (!Number.isInteger(next.createdAt) || safeNumber(next.createdAt) < 0) {
    next.createdAt = createdAt || session?.timeCreated || 0;
  }
  const updatedAt = safeNumber(row.cli_updated_at) || safeNumber(row.updated_at);
  if (!Number.isInteger(next.updatedAt) || safeNumber(next.updatedAt) < 0) {
    next.updatedAt = updatedAt || session?.timeUpdated || safeNumber(next.createdAt) || 0;
  }
  if (!zcodeTaskModeSchema.safeParse(next.mode).success) {
    next.mode = zcodeTaskModeSchema.safeParse(row.mode).success ? row.mode : "build";
  }
  next.provider = "glm";
  if (!zcodeTaskMetaSchema.safeParse(next).success) return null;
  // meta 已经合法且 provider 正确时不重写，避免每次启动都无意义 UPDATE。
  if (zcodeTaskMetaSchema.safeParse(meta).success && meta.provider === "glm") return null;
  return JSON.stringify(next);
}

export function isReservationMeta(metaJson: unknown): boolean {
  if (typeof metaJson !== "string") return true;
  const trimmed = metaJson.trim();
  if (trimmed === "" || trimmed === "{}") return true;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      typeof (parsed as { taskId?: unknown }).taskId !== "string" ||
      (parsed as { taskId: string }).taskId.trim() === ""
    );
  } catch {
    return true;
  }
}

export interface TaskMergeResult {
  mergedTasks: number;
}

/** 把旧任务索引任务行按公共列合并进当前索引库；已有行不覆盖。 */
export function mergeTaskIndexDatabases(
  targetPath: string,
  sourcePaths: readonly string[],
): TaskMergeResult {
  const result: TaskMergeResult = { mergedTasks: 0 };
  const usableSources = sourcePaths.filter((sourcePath) => {
    if (sourcePath === targetPath || !existsSync(sourcePath)) return false;
    try {
      return statSync(sourcePath).size > 0;
    } catch {
      return false;
    }
  });
  if (usableSources.length === 0) return result;
  const target = openExistingSqlite(targetPath, "current tasks-index");
  if (!target) return result;
  try {
    if (!tableExists(target, "tasks")) return result;
    for (const sourcePath of usableSources) {
      const probe = openExistingSqlite(sourcePath, "legacy tasks-index");
      if (!probe) continue;
      probe.close();
      withAttachedSqlite(target, sourcePath, (alias) => {
        if (!tableExists(target, "tasks", alias)) return;
        target.exec("BEGIN IMMEDIATE");
        try {
          result.mergedTasks += mergeCommonRows(target, "tasks", alias);
          target.exec("COMMIT");
        } catch (error) {
          try {
            target.exec("ROLLBACK");
          } catch {
            /* 回滚失败不能覆盖原始错误。 */
          }
          throw error;
        }
      });
    }
  } finally {
    target.close();
  }
  return result;
}

export interface TaskRepairResult {
  repairedTasks: number;
  createdTasks: number;
}

function repairOneTaskWithSession(
  db: DatabaseSync,
  row: Record<string, unknown>,
  session: SessionInfo,
  columns: string[],
): boolean {
  const oldTaskId = optionalText(row.task_id);
  const workspaceKey = optionalText(row.workspace_key);
  if (!oldTaskId || !workspaceKey) return false;
  const targetTaskId = session.id || oldTaskId;
  const meta = parseMeta(row.meta_json);
  const existingMetaTaskId = metaTaskId(row.meta_json);
  const existingTitle = optionalText(row.title);
  const existingCliTitle = optionalText(row.cli_title);
  const sessionTitle = session.title.trim();
  const createdAt = safeNumber(row.created_at);
  const updatedAt = safeNumber(row.updated_at);
  const timeCreated = session.timeCreated > 0 ? session.timeCreated : createdAt;
  const timeUpdated = session.timeUpdated > 0 ? session.timeUpdated : updatedAt;
  const patch: Record<string, unknown> = {};
  const movingTaskId = targetTaskId !== oldTaskId;
  if (movingTaskId) {
    const existingTarget = db
      .prepare("SELECT 1 AS present FROM tasks WHERE task_id = ? LIMIT 1")
      .get(targetTaskId);
    if (existingTarget) {
      // 同一会话已有可用任务行时，旧 legacy id 行只归档，避免留下打开即 Session not found 的重复标题。
      return (
        updateRow(
          db,
          "tasks",
          { archived: 1 },
          "workspace_key = ? AND task_id = ?",
          [workspaceKey, oldTaskId],
        ) > 0
      );
    }
    patch.task_id = targetTaskId;
  }

  if (!existingTitle && safeNumber(row.title_overridden) !== 1) {
    patch.title = sessionTitle || "Untitled session";
  }
  if (columns.includes("cli_title") && !existingCliTitle) {
    const title = existingTitle || sessionTitle || "Untitled session";
    if (title) patch.cli_title = title;
  }
  if (columns.includes("cli_created_at") && row.cli_created_at == null && timeCreated > 0) {
    patch.cli_created_at = timeCreated;
  }
  if (
    columns.includes("cli_updated_at") &&
    row.cli_updated_at == null &&
    (timeUpdated > 0 || timeCreated > 0)
  ) {
    patch.cli_updated_at = timeUpdated || timeCreated;
  }
  if (row.provider !== "glm") patch.provider = "glm";
  if (createdAt <= 0 && timeCreated > 0) patch.created_at = timeCreated;
  if (updatedAt <= 0 && (timeUpdated > 0 || timeCreated > 0)) {
    patch.updated_at = timeUpdated || timeCreated;
  }
  if (!optionalText(row.mode)) patch.mode = "build";

  const needsMetaRepair =
    !meta ||
    !existingMetaTaskId ||
    existingMetaTaskId !== targetTaskId ||
    (meta.provider !== undefined && meta.provider !== "glm");
  if (needsMetaRepair && columns.includes("meta_json")) {
    const normalized: Record<string, unknown> = meta ? { ...meta } : {};
    normalized.taskId = targetTaskId;
    normalized.provider = "glm";
    if (!optionalText(normalized.title)) {
      normalized.title = existingTitle || sessionTitle || "Untitled session";
    }
    if (!optionalText(normalized.workspacePath)) {
      normalized.workspacePath =
        optionalText(row.workspace_path) || session.directory || undefined;
    }
    if (!optionalText(normalized.workspaceIdentity) && optionalText(row.workspace_identity)) {
      normalized.workspaceIdentity = optionalText(row.workspace_identity);
    }
    if (typeof normalized.createdAt !== "number" && timeCreated > 0) {
      normalized.createdAt = timeCreated;
    }
    if (typeof normalized.updatedAt !== "number" && (timeUpdated > 0 || timeCreated > 0)) {
      normalized.updatedAt = timeUpdated || timeCreated;
    }
    if (!optionalText(normalized.mode)) {
      normalized.mode = optionalText(row.mode) || "build";
    }
    if (!optionalText(normalized.traceId) && session.traceId) {
      normalized.traceId = session.traceId;
    }
    patch.meta_json = JSON.stringify(normalized);
  }
  if (Object.keys(patch).length === 0) return false;
  return (
    updateRow(
      db,
      "tasks",
      patch,
      "workspace_key = ? AND task_id = ?",
      [workspaceKey, oldTaskId],
    ) > 0
  );
}

function createTaskForSession(db: DatabaseSync, columns: string[], session: SessionInfo): boolean {
  const directory = session.directory.trim();
  if (!directory) return false;
  const createdAt =
    session.timeCreated > 0 ? session.timeCreated : session.timeUpdated || Date.now();
  const updatedAt = session.timeUpdated > 0 ? session.timeUpdated : createdAt;
  const title = session.title.trim() || "Untitled session";
  const traceId = session.traceId || `zcode-${session.id}`;
  const meta = {
    taskId: session.id,
    traceId,
    title,
    workspacePath: directory,
    createdAt,
    updatedAt,
    mode: "build",
    provider: "glm",
    ...(session.workspaceId ? { workspaceHash: session.workspaceId } : {}),
  };
  try {
    return insertRow(db, "tasks", {
      workspace_key: directory,
      workspace_path: directory,
      workspace_identity: null,
      task_id: session.id,
      title,
      task_status: null,
      provider: "glm",
      mode: "build",
      model: null,
      created_at: createdAt,
      updated_at: updatedAt,
      archived: session.timeArchived ? 1 : 0,
      deleted: 0,
      title_overridden: 0,
      meta_json: JSON.stringify(meta),
      searchable_text: "",
      cli_title: title,
      cli_created_at: session.timeCreated > 0 ? session.timeCreated : null,
      cli_updated_at: session.timeUpdated > 0 ? session.timeUpdated : null,
      ...(columns.includes("cli_deleted") ? { cli_deleted: session.timeDeleted ? 1 : 0 } : {}),
    });
  } catch {
    // task_purge 触发器会拒绝永久删除中的任务重新出现；跳过不影响其他恢复。
    return false;
  }
}

/**
 * 用当前会话库回填任务元数据，并为没有任务索引的顶层交互会话补一条可见任务。
 */
export function repairTasksForSessions(
  tasksIndexPath: string,
  sessionDbPath: string,
): TaskRepairResult {
  const result: TaskRepairResult = { repairedTasks: 0, createdTasks: 0 };
  const tasksDb = openExistingSqlite(tasksIndexPath, "current tasks-index");
  if (!tasksDb) return result;
  try {
    if (!tableExists(tasksDb, "tasks")) return result;
    const sessionDb = openExistingSqlite(sessionDbPath, "current session db");
    if (!sessionDb) return result;
    try {
      if (!tableExists(sessionDb, "session")) return result;
      const sessions = liveSessionInfoMap(sessionDb);
      const columns = tableColumns(tasksDb, "tasks");
      const rows = tasksDb.prepare("SELECT * FROM tasks").all() as Array<
        Record<string, unknown>
      >;
      const represented = new Set<string>();
      for (const row of rows) {
        const taskId = optionalText(row.task_id);
        if (!taskId) continue;
        represented.add(taskId);
        const metaId = metaTaskId(row.meta_json);
        const session = sessions.get(taskId) ?? (metaId ? sessions.get(metaId) : undefined);
        if (!session) continue;
        if (repairOneTaskWithSession(tasksDb, row, session, columns)) {
          result.repairedTasks += 1;
        }
        represented.add(session.id);
      }
      for (const session of sessions.values()) {
        if (represented.has(session.id)) continue;
        if (session.parentId) continue;
        if (session.taskType && session.taskType !== "interactive" && session.taskType !== "fork") {
          continue;
        }
        if (!session.directory.trim()) continue;
        if (createTaskForSession(tasksDb, columns, session)) {
          result.createdTasks += 1;
          represented.add(session.id);
        }
      }
      return result;
    } finally {
      sessionDb.close();
    }
  } finally {
    tasksDb.close();
  }
}

export interface SnapshotRestoreResult {
  restoredSnapshotTasks: number;
  restoredSnapshotSessions: number;
}

function applySnapshotToTaskRow(
  db: DatabaseSync,
  row: Record<string, unknown>,
  plan: LegacySnapshotPlan,
  columns: string[],
): void {
  const workspaceKey = optionalText(row.workspace_key);
  const oldTaskId = optionalText(row.task_id);
  const patch: Record<string, unknown> = {
    provider: "glm",
  };
  if (safeNumber(row.title_overridden) !== 1) patch.title = plan.title;
  const existingMeta = parseMeta(row.meta_json) ?? {};
  const nextMeta = {
    ...existingMeta,
    ...(JSON.parse(plan.metaJson) as Record<string, unknown>),
    ...(optionalText(row.workspace_identity)
      ? { workspaceIdentity: optionalText(row.workspace_identity) }
      : {}),
  };
  if (columns.includes("meta_json")) patch.meta_json = JSON.stringify(nextMeta);
  patch.mode = plan.mode;
  if (plan.model) patch.model = plan.model;
  patch.created_at = Math.min(safeNumber(row.created_at) || plan.createdAt, plan.createdAt);
  patch.updated_at = Math.max(safeNumber(row.updated_at) || 0, plan.updatedAt);
  if (columns.includes("searchable_text")) patch.searchable_text = plan.searchableText;
  if (columns.includes("cli_title")) patch.cli_title = plan.title;
  if (columns.includes("cli_created_at") && row.cli_created_at == null) {
    patch.cli_created_at = plan.createdAt;
  }
  if (columns.includes("cli_updated_at")) patch.cli_updated_at = plan.updatedAt;
  if (plan.restoredTaskId !== oldTaskId) patch.task_id = plan.restoredTaskId;
  try {
    updateRow(
      db,
      "tasks",
      patch,
      "workspace_key = ? AND task_id = ?",
      [workspaceKey, oldTaskId],
    );
  } catch {
    // 新 task_id 已存在（例如恢复过的同会话）时，不覆盖已有任务行。
  }
}

export function restoreSnapshotTasks(
  tasksIndexPath: string,
  sessionDbPath: string,
  snapshotRoots: readonly string[],
): SnapshotRestoreResult {
  const result: SnapshotRestoreResult = {
    restoredSnapshotTasks: 0,
    restoredSnapshotSessions: 0,
  };
  const tasksDb = openExistingSqlite(tasksIndexPath, "current tasks-index");
  if (!tasksDb) return result;
  try {
    if (!tableExists(tasksDb, "tasks")) return result;
    const sessionDb = openExistingSqlite(sessionDbPath, "current session db");
    if (!sessionDb) return result;
    try {
      if (!tableExists(sessionDb, "session")) return result;
      const live = liveSessionInfoMap(sessionDb);
      const columns = tableColumns(tasksDb, "tasks");
      const rows = tasksDb.prepare("SELECT * FROM tasks").all() as Array<
        Record<string, unknown>
      >;
      const candidates = rows.filter((row) => {
        if (safeNumber(row.deleted) === 1) return false;
        const taskId = optionalText(row.task_id);
        if (!taskId || live.has(taskId)) return false;
        if (
          columns.includes("cli_deleted") &&
          row.cli_deleted != null &&
          safeNumber(row.cli_deleted) === 1
        ) {
          return false;
        }
        const reservation =
          isReservationMeta(row.meta_json) &&
          row.cli_created_at == null &&
          safeNumber(row.created_at) === 0 &&
          safeNumber(row.updated_at) === 0 &&
          !optionalText(row.title) &&
          !optionalText(row.cli_title);
        if (reservation) return false;
        return true;
      });
      if (candidates.length === 0) return result;
      const snapshotIndex = scanLegacySnapshots(snapshotRoots);
      for (const row of candidates) {
        const taskId = optionalText(row.task_id);
        const meta = parseMeta(row.meta_json);
        const entry = findSnapshotEntry(snapshotIndex, [
          taskId,
          metaTaskId(row.meta_json),
          optionalText(meta?.legacyTaskId),
          optionalText(meta?.acpSessionId),
        ]);
        if (!entry) continue;
        const plan = buildLegacySnapshotPlan(entry.path);
        if (!plan) continue;
        const restoredSession = restoreLegacySnapshotSession(sessionDb, plan);
        if (!restoredSession) continue; // 已有真实 session 时不覆盖
        applySnapshotToTaskRow(tasksDb, row, plan, columns);
        live.set(plan.restoredTaskId, {
          id: plan.restoredTaskId,
          projectId: plan.projectId,
          workspaceId: plan.workspaceHash,
          parentId: "",
          directory: plan.workspacePath,
          title: plan.title,
          timeCreated: plan.createdAt,
          timeUpdated: plan.updatedAt,
          timeArchived: null,
          timeDeleted: null,
          taskType: "interactive",
          traceId: plan.traceId,
        });
        result.restoredSnapshotTasks += 1;
        result.restoredSnapshotSessions += 1;
      }
      return result;
    } finally {
      sessionDb.close();
    }
  } finally {
    tasksDb.close();
  }
}

function findSnapshotEntry(
  index: Map<string, SnapshotIndexEntry>,
  keys: Array<string | undefined>,
): SnapshotIndexEntry | undefined {
  for (const key of keys) {
    if (!key) continue;
    const entry = index.get(key);
    if (entry) return entry;
  }
  return undefined;
}

export interface TaskMetaNormalizeResult {
  normalizedTasks: number;
}

/**
 * 旧索引合并进来的任务只带部分 meta（多数缺 traceId），而 taskIndexRepo 读取时按
 * zcodeTaskMetaSchema 校验，缺字段会逐行告警并退回空展示字段。这里统一补齐必填项，
 * 只写需要变化的行；纯预留行留给 removeGhostTaskReservations 删除，不在此补成合法任务。
 */
export function normalizeTaskMetas(
  tasksIndexPath: string,
  sessionDbPath: string,
): TaskMetaNormalizeResult {
  const result: TaskMetaNormalizeResult = { normalizedTasks: 0 };
  const tasksDb = openExistingSqlite(tasksIndexPath, "current tasks-index");
  if (!tasksDb) return result;
  try {
    if (!tableExists(tasksDb, "tasks")) return result;
    const columns = tableColumns(tasksDb, "tasks");
    if (!columns.includes("task_id") || !columns.includes("meta_json")) return result;
    const sessionDb = openExistingSqlite(sessionDbPath, "current session db");
    try {
      const sessions =
        sessionDb && tableExists(sessionDb, "session")
          ? liveSessionInfoMap(sessionDb)
          : new Map<string, SessionInfo>();
      const rows = tasksDb.prepare("SELECT * FROM tasks").all() as Array<
        Record<string, unknown>
      >;
      const pending: Array<{ metaJson: string; workspaceKey: string; taskId: string }> = [];
      for (const row of rows) {
        const taskId = optionalText(row.task_id);
        const workspaceKey = optionalText(row.workspace_key);
        if (!taskId || !workspaceKey) continue;
        const reservation =
          isReservationMeta(row.meta_json) &&
          safeNumber(row.cli_created_at) <= 0 &&
          safeNumber(row.created_at) === 0 &&
          safeNumber(row.updated_at) === 0 &&
          !optionalText(row.title) &&
          !optionalText(row.cli_title);
        if (reservation) continue;
        const metaId = metaTaskId(row.meta_json);
        const session = sessions.get(taskId) ?? (metaId ? sessions.get(metaId) : undefined);
        const metaJson = normalizeTaskMetaJson(row, taskId, session);
        if (metaJson) pending.push({ metaJson, workspaceKey, taskId });
      }
      if (pending.length === 0) return result;
      const update = tasksDb.prepare(
        "UPDATE tasks SET meta_json=? WHERE workspace_key=? AND task_id=?",
      );
      tasksDb.exec("BEGIN IMMEDIATE");
      try {
        for (const item of pending) update.run(item.metaJson, item.workspaceKey, item.taskId);
        tasksDb.exec("COMMIT");
      } catch (error) {
        try {
          tasksDb.exec("ROLLBACK");
        } catch {
          /* 回滚失败不能覆盖原始错误。 */
        }
        throw error;
      }
      result.normalizedTasks = pending.length;
      return result;
    } finally {
      sessionDb?.close();
    }
  } finally {
    tasksDb.close();
  }
}

/**
 * 上一版 repair-1 曾把“会话库暂缺但索引还在”的任务归档；本次合并旧会话后，
 * 只恢复那些在 repair-1 备份里仍为活跃、现在已有真实会话的任务，不碰用户手动归档项。
 */
export function unarchiveTasksRecoveredFromPreviousRepair(
  tasksIndexPath: string,
  previousRepairBackupTasksPath: string,
  sessionDbPath: string,
): number {
  const tasksDb = openExistingSqlite(tasksIndexPath, "current tasks-index");
  if (!tasksDb) return 0;
  try {
    const previousDb = openExistingSqlite(previousRepairBackupTasksPath, "previous repair backup");
    if (!previousDb) return 0;
    try {
      if (!tableExists(previousDb, "tasks") || !tableExists(tasksDb, "tasks")) return 0;
      const previousActive = new Set<string>();
      const previousRows = previousDb
        .prepare("SELECT workspace_key, task_id, archived FROM tasks")
        .all() as Array<{ workspace_key: string; task_id: string; archived: number }>;
      for (const row of previousRows) {
        if (safeNumber(row.archived) === 0) {
          previousActive.add(`${row.workspace_key}\u0000${row.task_id}`);
        }
      }
      if (previousActive.size === 0) return 0;
      const sessionDb = openExistingSqlite(sessionDbPath, "current session db");
      if (!sessionDb) return 0;
      try {
        if (!tableExists(sessionDb, "session")) return 0;
        const live = new Set(liveSessionInfoMap(sessionDb).keys());
        const currentRows = tasksDb
          .prepare("SELECT workspace_key, task_id, meta_json, archived FROM tasks WHERE archived=1")
          .all() as Array<{
          workspace_key: string;
          task_id: string;
          meta_json?: unknown;
          archived: number;
        }>;
        const toUnarchive = currentRows.filter(
          (row) =>
            previousActive.has(`${row.workspace_key}\u0000${row.task_id}`) &&
            (live.has(row.task_id) || live.has(metaTaskId(row.meta_json))),
        );
        if (toUnarchive.length === 0) return 0;
        const update = tasksDb.prepare(
          "UPDATE tasks SET archived=0 WHERE workspace_key=? AND task_id=? AND archived=1",
        );
        tasksDb.exec("BEGIN IMMEDIATE");
        try {
          for (const row of toUnarchive) update.run(row.workspace_key, row.task_id);
          tasksDb.exec("COMMIT");
        } catch (error) {
          try {
            tasksDb.exec("ROLLBACK");
          } catch {
            /* ignore */
          }
          throw error;
        }
        return toUnarchive.length;
      } finally {
        sessionDb.close();
      }
    } finally {
      previousDb.close();
    }
  } finally {
    tasksDb.close();
  }
}

export function removeGhostTaskReservations(tasksIndexPath: string): number {
  const db = openExistingSqlite(tasksIndexPath, "current tasks-index");
  if (!db) return 0;
  try {
    if (!tableExists(db, "tasks")) return 0;
    const columns = tableColumns(db, "tasks");
    if (!columns.includes("task_id") || !columns.includes("meta_json")) return 0;
    const rows = db
      .prepare(
        `SELECT task_id, workspace_key, meta_json,
          ${selectColumnExpression(columns, "cli_created_at")},
          ${selectColumnExpression(columns, "created_at")},
          ${selectColumnExpression(columns, "updated_at")},
          ${selectColumnExpression(columns, "title")},
          ${selectColumnExpression(columns, "cli_title")}
         FROM tasks`,
      )
      .all() as Array<{
      task_id: string;
      workspace_key: string;
      meta_json: string | null;
      cli_created_at: number | null;
      created_at: number | null;
      updated_at: number | null;
      title: string | null;
      cli_title: string | null;
    }>;
    const ghosts = rows.filter(
      (row) =>
        isReservationMeta(row.meta_json) &&
        // 启动准备阶段的任务库规范化会把缺省 cli_created_at 写成 0，空值判断必须同时接受 NULL 与 0。
        safeNumber(row.cli_created_at) <= 0 &&
        safeNumber(row.created_at) === 0 &&
        safeNumber(row.updated_at) === 0 &&
        !String(row.title ?? "").trim() &&
        !String(row.cli_title ?? "").trim(),
    );
    if (ghosts.length === 0) return 0;
    const hasReceipts = tableExists(db, "session_creation_commands");
    const deleteTask = db.prepare("DELETE FROM tasks WHERE workspace_key=? AND task_id=?");
    const deleteReceipt = hasReceipts
      ? db.prepare("DELETE FROM session_creation_commands WHERE session_id=?")
      : null;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const ghost of ghosts) {
        deleteTask.run(ghost.workspace_key, ghost.task_id);
        deleteReceipt?.run(ghost.task_id);
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* ignore */
      }
      throw error;
    }
    return ghosts.length;
  } finally {
    db.close();
  }
}

export function archiveDanglingTasks(tasksIndexPath: string, sessionDbPath: string): number {
  const tasksDb = openExistingSqlite(tasksIndexPath, "current tasks-index");
  if (!tasksDb) return 0;
  try {
    if (!tableExists(tasksDb, "tasks")) return 0;
    const columns = tableColumns(tasksDb, "tasks");
    if (!columns.includes("task_id") || !columns.includes("archived")) return 0;
    const sessionDb = openExistingSqlite(sessionDbPath, "current session db");
    if (!sessionDb) return 0;
    try {
      if (!tableExists(sessionDb, "session")) return 0;
      const liveSessions = new Set(liveSessionInfoMap(sessionDb).keys());
      const rows = tasksDb
        .prepare(
          `SELECT workspace_key, task_id, meta_json FROM tasks
           WHERE archived=0 AND ${columns.includes("deleted") ? "deleted=0 AND " : ""}${
             columns.includes("cli_deleted") ? "coalesce(cli_deleted,0)=0 AND " : ""
           }1=1`,
        )
        .all() as Array<{ workspace_key: string; task_id: string; meta_json?: unknown }>;
      const dangling = rows.filter(
        (row) => !liveSessions.has(row.task_id) && !liveSessions.has(metaTaskId(row.meta_json)),
      );
      if (dangling.length === 0) return 0;
      const archive = tasksDb.prepare(
        "UPDATE tasks SET archived=1 WHERE workspace_key=? AND task_id=? AND archived=0",
      );
      tasksDb.exec("BEGIN IMMEDIATE");
      try {
        for (const row of dangling) archive.run(row.workspace_key, row.task_id);
        tasksDb.exec("COMMIT");
      } catch (error) {
        try {
          tasksDb.exec("ROLLBACK");
        } catch {
          /* ignore */
        }
        throw error;
      }
      return dangling.length;
    } finally {
      sessionDb.close();
    }
  } finally {
    tasksDb.close();
  }
}

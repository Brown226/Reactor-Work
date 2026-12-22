import { existsSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import {
  mergeCommonRows,
  openExistingSqlite,
  safeNumber,
  tableColumns,
  tableExists,
  withAttachedSqlite,
} from "./sqlite.js";

export interface SessionInfo {
  id: string;
  projectId: string;
  workspaceId: string;
  parentId: string;
  directory: string;
  title: string;
  timeCreated: number;
  timeUpdated: number;
  timeArchived: number | null;
  timeDeleted: number | null;
  taskType: string;
  traceId: string;
}

const SESSION_CHILD_TABLES: ReadonlyArray<{ table: string; where: string }> = [
  { table: "message", where: "session_id IN (SELECT id FROM main.session)" },
  {
    table: "part",
    where: "session_id IN (SELECT id FROM main.session) AND message_id IN (SELECT id FROM main.message)",
  },
  { table: "session_entry", where: "session_id IN (SELECT id FROM main.session)" },
  { table: "session_input", where: "session_id IN (SELECT id FROM main.session)" },
  { table: "todo", where: "session_id IN (SELECT id FROM main.session)" },
  { table: "model_usage", where: "session_id IN (SELECT id FROM main.session)" },
  { table: "tool_usage", where: "session_id IN (SELECT id FROM main.session)" },
  { table: "turn_usage", where: "session_id IN (SELECT id FROM main.session)" },
  { table: "input_history", where: "session_id IN (SELECT id FROM main.session)" },
  { table: "session_target", where: "session_id IN (SELECT id FROM main.session)" },
  {
    table: "session_task_link",
    where: "child_session_id IN (SELECT id FROM main.session)",
  },
];

export interface SessionMergeResult {
  mergedSessions: number;
  mergedMessages: number;
  mergedParts: number;
  mergedSessionEntries: number;
  mergedRows: number;
}

/** 把旧会话库的 session 及关联表按公共列合并进当前作用域会话库；已有行不覆盖。 */
export function mergeSessionDatabases(
  targetPath: string,
  sourcePaths: readonly string[],
): SessionMergeResult {
  const result: SessionMergeResult = {
    mergedSessions: 0,
    mergedMessages: 0,
    mergedParts: 0,
    mergedSessionEntries: 0,
    mergedRows: 0,
  };
  const usableSources = sourcePaths.filter((sourcePath) => {
    if (sourcePath === targetPath || !existsSync(sourcePath)) return false;
    try {
      return statSync(sourcePath).size > 0;
    } catch {
      return false;
    }
  });
  if (usableSources.length === 0) return result;
  const target = openExistingSqlite(targetPath, "current session db");
  if (!target) return result;
  try {
    if (!tableExists(target, "session") || !tableColumns(target, "session").includes("id")) {
      throw new Error(`当前会话库缺少 session 表: ${targetPath}`);
    }
    for (const sourcePath of usableSources) {
      // 先验证源库可读；损坏旧库必须让迁移失败并由启动错误页提示，不能静默跳过历史数据。
      const probe = openExistingSqlite(sourcePath, "legacy session db");
      if (!probe) continue;
      probe.close();
      mergeOneSessionSource(target, sourcePath, result);
    }
  } finally {
    target.close();
  }
  return result;
}

function mergeOneSessionSource(
  target: DatabaseSync,
  sourcePath: string,
  result: SessionMergeResult,
): void {
  target.exec("PRAGMA foreign_keys = OFF");
  try {
    withAttachedSqlite(target, sourcePath, (alias) => {
      if (!tableExists(target, "session", alias)) return;
      const targetHasDeleted = tableColumns(target, "session").includes("time_deleted");
      const sourceHasDeleted = tableColumns(target, "session", alias).includes("time_deleted");
      // 目标还是旧 schema 时没有 time_deleted 列；不能把源库里已逻辑删除的会话复活成正常会话。
      const sessionWhere =
        !targetHasDeleted && sourceHasDeleted ? "coalesce(time_deleted, 0) = 0" : undefined;
      target.exec("BEGIN IMMEDIATE");
      try {
        const sessions = mergeCommonRows(target, "session", alias, sessionWhere);
        result.mergedSessions += sessions;
        result.mergedRows += sessions;
        for (const { table, where } of SESSION_CHILD_TABLES) {
          if (!tableExists(target, table, alias)) continue;
          const changed = mergeCommonRows(target, table, alias, where);
          if (table === "message") result.mergedMessages += changed;
          else if (table === "part") result.mergedParts += changed;
          else if (table === "session_entry") result.mergedSessionEntries += changed;
          result.mergedRows += changed;
        }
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
  } finally {
    try {
      target.exec("PRAGMA foreign_keys = ON");
    } catch {
      /* 连接即将关闭；恢复失败不覆盖原始错误。 */
    }
  }
}

export function readSessionInfoMap(db: DatabaseSync): Map<string, SessionInfo> {
  const map = new Map<string, SessionInfo>();
  if (!tableExists(db, "session")) return map;
  const rows = db.prepare("SELECT * FROM session").all() as Array<Record<string, unknown>>;
  for (const row of rows) {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id) continue;
    const timeDeleted = row.time_deleted == null ? null : safeNumber(row.time_deleted);
    map.set(id, {
      id,
      projectId: typeof row.project_id === "string" ? row.project_id : "",
      workspaceId: typeof row.workspace_id === "string" ? row.workspace_id : "",
      parentId: typeof row.parent_id === "string" ? row.parent_id : "",
      directory: typeof row.directory === "string" ? row.directory : "",
      title: typeof row.title === "string" ? row.title : "",
      timeCreated: safeNumber(row.time_created),
      timeUpdated: safeNumber(row.time_updated),
      timeArchived: row.time_archived == null ? null : safeNumber(row.time_archived),
      timeDeleted: timeDeleted && timeDeleted > 0 ? timeDeleted : null,
      taskType: typeof row.task_type === "string" ? row.task_type : "",
      traceId: typeof row.trace_id === "string" ? row.trace_id : "",
    });
  }
  return map;
}

export function liveSessionInfoMap(db: DatabaseSync): Map<string, SessionInfo> {
  const map = readSessionInfoMap(db);
  for (const [id, info] of map) {
    if (info.timeDeleted !== null && info.timeDeleted > 0) map.delete(id);
  }
  return map;
}

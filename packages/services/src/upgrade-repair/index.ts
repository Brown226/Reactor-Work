import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { stageAtLeast } from "@zcode/shared";
import { createServiceLogger } from "../logger/serviceLogger.js";
import {
  getConversationWorkspaceDir,
  getZCodeDataRootDir,
  getUserScopedAppConfigDir,
} from "../paths.js";
import type { UpgradeRepairOptions, UpgradeRepairReport } from "./contract.js";
import {
  repairLegacyAppSettings,
  repairLegacyPluginState,
  isLegacyDraftWorkspacePath,
} from "./settings.js";
import { mergeSessionDatabases } from "./sessions.js";
import { openExistingSqlite, tableColumns, tableExists } from "./sqlite.js";
import { resolveRepairSources, type UpgradeRepairPaths, type RepairSources } from "./sources.js";
import {
  archiveDanglingTasks,
  mergeTaskIndexDatabases,
  normalizeTaskMetas,
  removeGhostTaskReservations,
  repairTasksForSessions,
  restoreSnapshotTasks,
  unarchiveTasksRecoveredFromPreviousRepair,
} from "./tasks.js";

export type { UpgradeRepairOptions, UpgradeRepairReport } from "./contract.js";
export { isLegacyDraftWorkspacePath };
export { removeGhostTaskReservations };

const logger = createServiceLogger("upgrade-repair");

export const UPGRADE_REPAIR_REVISION = "1.5.9-repair-4";

interface UpgradeRepairMarker {
  revision?: unknown;
  appliedAt?: unknown;
  scope?: unknown;
}

export class UpgradeRepairError extends Error {
  readonly report: UpgradeRepairReport;
  constructor(report: UpgradeRepairReport, errors: string[]) {
    super(`旧版升级迁移失败：${errors.join("；")}`);
    this.name = "UpgradeRepairError";
    this.report = report;
  }
}

function readMarker(markerPath: string): UpgradeRepairMarker | null {
  try {
    return JSON.parse(readFileSync(markerPath, "utf8")) as UpgradeRepairMarker;
  } catch {
    return null;
  }
}

function writeMarker(markerPath: string, payload: Record<string, unknown>): void {
  mkdirSync(dirname(markerPath), { recursive: true });
  const tmp = `${markerPath}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameSync(tmp, markerPath);
  } catch (error) {
    try {
      writeFileSync(markerPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    } catch {
      throw error;
    }
  }
}

function nonEmptyFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile() && statSync(path).size > 0;
  } catch {
    return false;
  }
}

function copySqliteFileWithSidecars(source: string, target: string): boolean {
  if (!nonEmptyFile(source)) return false;
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now()}.upgrade-repair.tmp`;
  try {
    copyFileSync(source, temp);
    renameSync(temp, target);
    for (const suffix of ["-wal", "-shm"] as const) {
      const sidecar = `${source}${suffix}`;
      const targetSidecar = `${target}${suffix}`;
      if (!existsSync(sidecar)) continue;
      const sidecarTemp = `${targetSidecar}.${process.pid}.${Date.now()}.tmp`;
      try {
        copyFileSync(sidecar, sidecarTemp);
        renameSync(sidecarTemp, targetSidecar);
      } catch {
        try {
          copyFileSync(sidecar, targetSidecar);
        } catch {
          /* sidecar 缺失时 SQLite 会按主库恢复；不阻断整库复制。 */
        }
      }
    }
    return true;
  } catch (error) {
    try {
      copyFileSync(source, target);
      return true;
    } catch {
      throw error;
    }
  }
}

function backupFileIfMissing(source: string, target: string): void {
  if (!existsSync(source) || existsSync(target)) return;
  try {
    if (statSync(source).isDirectory()) return;
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  } catch (error) {
    throw Object.assign(new Error(`备份失败: ${source}`), { cause: error });
  }
}

function backupSqliteIfMissing(source: string, target: string): void {
  if (!existsSync(source) || existsSync(target)) return;
  mkdirSync(dirname(target), { recursive: true });
  try {
    copyFileSync(source, target);
    for (const suffix of ["-wal", "-shm"] as const) {
      if (!existsSync(`${source}${suffix}`) || existsSync(`${target}${suffix}`)) continue;
      copyFileSync(`${source}${suffix}`, `${target}${suffix}`);
    }
  } catch (error) {
    throw Object.assign(new Error(`备份失败: ${source}`), { cause: error });
  }
}

function directoryHasJsonFiles(root: string, depth = 0): boolean {
  if (depth > 5) return false;
  try {
    if (!existsSync(root)) return false;
    const entries = readdirSync(root, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (directoryHasJsonFiles(join(root, entry.name), depth + 1)) return true;
      } else if (entry.isFile() && entry.name.endsWith(".json")) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

function backupBeforeRepair(
  paths: UpgradeRepairPaths,
  revision: string,
  backupSessionDb: boolean,
): string {
  const backupDir = join(paths.backupDir, revision);
  mkdirSync(backupDir, { recursive: true });
  backupSqliteIfMissing(paths.targetTasksIndexPath, join(backupDir, "tasks-index.sqlite"));
  if (backupSessionDb) {
    backupSqliteIfMissing(paths.targetSessionDbPath, join(backupDir, "session-db", "db.sqlite"));
  }
  backupFileIfMissing(paths.settingsPath, join(backupDir, "setting.json"));
  backupFileIfMissing(paths.userConfigPath, join(backupDir, "cli-config.json"));
  backupFileIfMissing(
    join(paths.dataRoot, "v2", "credentials.json"),
    join(backupDir, "credentials.json"),
  );
  return backupDir;
}

function sqliteHasRows(path: string, table: string): boolean {
  if (!existsSync(path)) return false;
  try {
    if (!statSync(path).isFile() || statSync(path).size <= 0) return false;
  } catch {
    return true;
  }
  try {
    const db = openExistingSqlite(path, "repair work probe");
    if (!db) return false;
    try {
      if (!tableExists(db, table)) return true;
      const row = db.prepare(`SELECT 1 AS present FROM "${table}" LIMIT 1`).get();
      return Boolean(row);
    } finally {
      db.close();
    }
  } catch {
    // 已有非空但打不开的目标库视为需要处理，让备份与失败门禁接管。
    return true;
  }
}

function fileContainsAny(path: string, needles: readonly string[]): boolean {
  try {
    if (!existsSync(path)) return false;
    const text = readFileSync(path, "utf8");
    return needles.some((needle) => text.includes(needle));
  } catch {
    return false;
  }
}

function detectRepairWork(
  sources: RepairSources,
  paths: UpgradeRepairPaths,
  computerControlIncluded: boolean,
): boolean {
  for (const source of sources.legacySources) {
    if (nonEmptyFile(source.tasksIndexPath) || nonEmptyFile(source.sessionDbPath)) return true;
  }
  if (sources.snapshotRoots.some((root) => directoryHasJsonFiles(root))) return true;
  if (sqliteHasRows(paths.targetTasksIndexPath, "tasks")) return true;
  if (sqliteHasRows(paths.targetSessionDbPath, "session")) return true;
  if (
    fileContainsAny(paths.settingsPath, [
      ".reactor\\workspace\\draft-",
      ".reactor/workspace/draft-",
      ...(computerControlIncluded ? [] : ['"deskdive"']),
    ])
  ) {
    return true;
  }
  if (
    !computerControlIncluded &&
    (fileContainsAny(paths.userConfigPath, ["computer-use", "zcode-cua"]) ||
      existsSync(join(paths.dataRoot, "marketplaces", "zcode-plugins-official", "computer-use")) ||
      existsSync(join(paths.dataRoot, "marketplaces", "zcode-plugins-official", "zcode-cua")))
  ) {
    return true;
  }
  return false;
}

function ensureTargetDatabases(sources: RepairSources, paths: UpgradeRepairPaths): void {
  if (!nonEmptyFile(paths.targetTasksIndexPath)) {
    const source = sources.legacySources.find((entry) => nonEmptyFile(entry.tasksIndexPath));
    if (source) copySqliteFileWithSidecars(source.tasksIndexPath, paths.targetTasksIndexPath);
  }
  if (!nonEmptyFile(paths.targetSessionDbPath)) {
    const source = sources.legacySources.find((entry) => nonEmptyFile(entry.sessionDbPath));
    if (source) copySqliteFileWithSidecars(source.sessionDbPath, paths.targetSessionDbPath);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 修复只合 tasks 未同步对应 projects 行导致的孤儿 project_id：requireProject 会抛 project.not-found，
 * 卡死 requestRuntimePreferences 或首发创建。按根目录映射到现存未删项目，无对应项目则置 NULL。
 */
export function repairOrphanTaskProjects(tasksIndexPath: string): number {
  const db = openExistingSqlite(tasksIndexPath, "current tasks-index");
  if (!db) return 0;
  try {
    if (!tableExists(db, "tasks") || !tableExists(db, "projects")) return 0;
    const tCols = tableColumns(db, "tasks");
    if (!tCols.includes("project_id")) return 0;
    const pCols = tableColumns(db, "projects");
    const hasHostColumn = tCols.includes("host_id");
    const projects = db.prepare("SELECT project_id, host_id FROM projects").all() as Array<{
      project_id: string;
      host_id?: string | null;
    }>;
    const projectHostById = new Map(
      projects.map((p) => [String(p.project_id), p.host_id ?? "local"] as const),
    );
    const normPath = (value: unknown): string => {
      if (typeof value !== "string" || !value.trim()) return "";
      const normalized = value.trim().replaceAll("\\", "/").replace(/\/+$/g, "");
      return process.platform === "win32" ? normalized.toLowerCase() : normalized;
    };
    const projectByRoot = new Map<string, string>();
    if (tableExists(db, "project_roots")) {
      const rootRows = db
        .prepare(
          `SELECT r.project_id, r.root_path FROM project_roots r
           JOIN projects p ON p.project_id = r.project_id
           WHERE ${pCols.includes("deleted") ? "coalesce(p.deleted, 0) = 0" : "1=1"}`,
        )
        .all() as Array<{ project_id: string; root_path: string }>;
      for (const row of rootRows) {
        const key = normPath(row.root_path);
        if (key && !projectByRoot.has(key)) projectByRoot.set(key, String(row.project_id));
      }
    }
    const rows = db
      .prepare(
        `SELECT workspace_key, task_id, project_id, workspace_path, ${
          tCols.includes("root_path") ? "root_path" : "NULL AS root_path"
        } FROM tasks WHERE project_id IS NOT NULL`,
      )
      .all() as Array<{
      workspace_key: string;
      task_id: string;
      project_id: string;
      workspace_path: string;
      root_path?: string | null;
    }>;
    const orphans = rows.filter((row) => !projectHostById.has(String(row.project_id)));
    if (orphans.length === 0) return 0;
    const remap = db.prepare(
      `UPDATE tasks SET project_id = ?${hasHostColumn ? ", host_id = ?" : ""} WHERE workspace_key = ? AND task_id = ?`,
    );
    const clear = db.prepare(
      "UPDATE tasks SET project_id = NULL WHERE workspace_key = ? AND task_id = ?",
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of orphans) {
        const targetProjectId =
          projectByRoot.get(normPath(row.workspace_path)) ??
          projectByRoot.get(normPath(row.root_path));
        if (targetProjectId) {
          const targetHost = projectHostById.get(targetProjectId) ?? "local";
          if (hasHostColumn) {
            remap.run(targetProjectId, targetHost, row.workspace_key, row.task_id);
          } else {
            remap.run(targetProjectId, row.workspace_key, row.task_id);
          }
        } else {
          clear.run(row.workspace_key, row.task_id);
        }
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
    return orphans.length;
  } finally {
    db.close();
  }
}

export function runUpgradeRepairForCurrentScope(
  options: UpgradeRepairOptions = {},
): UpgradeRepairReport {
  const revision = UPGRADE_REPAIR_REVISION;
  const sources = resolveRepairSources(options);
  const { paths } = sources;
  const report: UpgradeRepairReport = {
    applied: false,
    revision,
    scope: paths.scope,
    deletedGhostTasks: 0,
    archivedDanglingTasks: 0,
    mergedLegacyScopes: [],
    mergedSessions: 0,
    mergedMessages: 0,
    mergedParts: 0,
    mergedTasks: 0,
    repairedTasks: 0,
    createdTasks: 0,
    normalizedTaskMetas: 0,
    restoredSnapshotTasks: 0,
    unarchivedRecoveredTasks: 0,
    rewroteSettings: false,
    cleanedPluginState: false,
    warnings: [],
  };
  const marker = readMarker(paths.markerPath);
  if (marker?.revision === revision) {
    // 本 scope 已完成当前版本修复：若它是真正的账号 scope（非 local、非系统用户名旧 scope），
    // 补写机器级来源合并标记，冻结后续切账号再合并旧目录。local / users/{osUsername} 不补写：
    // 1.1.1 老用户首次升级后若再登录切到企业 UUID scope，仍需把旧目录合并过去一次，否则旧对话会从界面消失。
    if (
      !paths.isLocalScope &&
      !sources.isOsUsernameScope &&
      !readMarker(paths.sourceMergeMarkerPath)
    ) {
      try {
        writeMarker(paths.sourceMergeMarkerPath, {
          done: true,
          revision,
          completedAt: new Date().toISOString(),
          inheritedFrom: "scope-repair-marker",
        });
      } catch {
        /* 标记写失败不影响本次秒退，下次启动再补。 */
      }
    }
    return report;
  }
  report.applied = true;
  const computerControlIncluded = options.computerControlIncluded ?? stageAtLeast("1.6");
  const errors: string[] = [];

  const hasWork = detectRepairWork(sources, paths, computerControlIncluded);
  if (hasWork) {
    try {
      const hasSessionMutation =
        sources.legacySources.some((source) => nonEmptyFile(source.sessionDbPath)) ||
        sources.snapshotRoots.some((root) => directoryHasJsonFiles(root));
      report.backupDir = backupBeforeRepair(paths, revision, hasSessionMutation);
    } catch (error) {
      errors.push(`backup failed: ${errorMessage(error)}`);
    }
  }

  if (errors.length === 0 && hasWork) {
    try {
      ensureTargetDatabases(sources, paths);
      const legacySessionDbs = sources.legacySources.map((source) => source.sessionDbPath);
      const sessionMerge = mergeSessionDatabases(paths.targetSessionDbPath, legacySessionDbs);
      report.mergedSessions = sessionMerge.mergedSessions;
      report.mergedMessages = sessionMerge.mergedMessages;
      report.mergedParts = sessionMerge.mergedParts;
      const legacyTaskIndexes = sources.legacySources.map((source) => source.tasksIndexPath);
      const taskMerge = mergeTaskIndexDatabases(paths.targetTasksIndexPath, legacyTaskIndexes);
      report.mergedTasks = taskMerge.mergedTasks;
      report.mergedLegacyScopes = sources.legacySources
        .filter(
          (source) => nonEmptyFile(source.tasksIndexPath) || nonEmptyFile(source.sessionDbPath),
        )
        .map((source) => source.label);
      const taskRepair = repairTasksForSessions(
        paths.targetTasksIndexPath,
        paths.targetSessionDbPath,
      );
      report.repairedTasks = taskRepair.repairedTasks;
      report.createdTasks = taskRepair.createdTasks;
      if (marker?.revision === "1.5.6-repair-1") {
        report.unarchivedRecoveredTasks = unarchiveTasksRecoveredFromPreviousRepair(
          paths.targetTasksIndexPath,
          join(paths.appConfigDir, "upgrade-backups", "1.5.6-repair-1", "tasks-index.sqlite"),
          paths.targetSessionDbPath,
        );
      }
      const snapshotResult = restoreSnapshotTasks(
        paths.targetTasksIndexPath,
        paths.targetSessionDbPath,
        sources.snapshotRoots,
      );
      report.restoredSnapshotTasks = snapshotResult.restoredSnapshotTasks;
      report.deletedGhostTasks = removeGhostTaskReservations(paths.targetTasksIndexPath);
      report.archivedDanglingTasks = archiveDanglingTasks(
        paths.targetTasksIndexPath,
        paths.targetSessionDbPath,
      );
      report.normalizedTaskMetas = normalizeTaskMetas(
        paths.targetTasksIndexPath,
        paths.targetSessionDbPath,
      ).normalizedTasks;
      repairOrphanTaskProjects(paths.targetTasksIndexPath);
    } catch (error) {
      errors.push(`data repair failed: ${errorMessage(error)}`);
    }
  }

  if (errors.length === 0) {
    try {
      const settingsResult = repairLegacyAppSettings(paths.settingsPath, {
        conversationWorkspace: getConversationWorkspaceDir(),
        computerControlIncluded,
      });
      report.rewroteSettings = settingsResult.changed;
    } catch (error) {
      errors.push(`settings repair failed: ${errorMessage(error)}`);
    }
    try {
      report.cleanedPluginState = repairLegacyPluginState(paths.userConfigPath, {
        computerControlIncluded,
        dataRoot: getZCodeDataRootDir(),
      });
    } catch (error) {
      errors.push(`plugin state repair failed: ${errorMessage(error)}`);
    }
  }

  report.warnings.push(...errors);
  if (errors.length === 0) {
    try {
      // 只有真正完成到账号 scope 的修复/合并后才冻结机器级来源合并；local 与系统用户名旧 scope
      // 仍允许切到企业 UID 时做一次旧数据合并（防旧对话在切 scope 后丢失）。
      if (!paths.isLocalScope && !sources.isOsUsernameScope) {
        writeMarker(paths.sourceMergeMarkerPath, {
          done: true,
          revision,
          scope: paths.scope,
          completedAt: new Date().toISOString(),
        });
      }
      writeMarker(paths.markerPath, {
        revision,
        scope: paths.scope,
        appliedAt: new Date().toISOString(),
        ...(report.backupDir ? { backupDir: report.backupDir } : {}),
        deletedGhostTasks: report.deletedGhostTasks,
        archivedDanglingTasks: report.archivedDanglingTasks,
        mergedLegacyScopes: report.mergedLegacyScopes,
        mergedSessions: report.mergedSessions,
        mergedTasks: report.mergedTasks,
        repairedTasks: report.repairedTasks,
        createdTasks: report.createdTasks,
        normalizedTaskMetas: report.normalizedTaskMetas,
        restoredSnapshotTasks: report.restoredSnapshotTasks,
        unarchivedRecoveredTasks: report.unarchivedRecoveredTasks,
        rewroteSettings: report.rewroteSettings,
        cleanedPluginState: report.cleanedPluginState,
        warnings: [],
      });
    } catch (error) {
      errors.push(`marker write failed: ${errorMessage(error)}`);
      report.warnings.push(errors.at(-1)!);
    }
  }

  logger.info(undefined, errors.length === 0 ? "升级修复执行完成" : "升级修复未完成", {
    revision,
    scope: paths.scope,
    applied: hasWork,
    backupDir: report.backupDir,
    deletedGhostTasks: report.deletedGhostTasks,
    archivedDanglingTasks: report.archivedDanglingTasks,
    mergedLegacyScopes: report.mergedLegacyScopes,
    mergedSessions: report.mergedSessions,
    mergedTasks: report.mergedTasks,
    repairedTasks: report.repairedTasks,
    createdTasks: report.createdTasks,
    normalizedTaskMetas: report.normalizedTaskMetas,
    restoredSnapshotTasks: report.restoredSnapshotTasks,
    unarchivedRecoveredTasks: report.unarchivedRecoveredTasks,
    rewroteSettings: report.rewroteSettings,
    cleanedPluginState: report.cleanedPluginState,
    warningCount: errors.length,
    errors,
  });
  if (errors.length > 0 && options.throwOnError) {
    throw new UpgradeRepairError(report, errors);
  }
  return report;
}

/** 每次 Host 启动兜底调用：清掉上次进程异常退出遗留的纯预留行。 */
export function cleanupOrphanTaskReservations(): number {
  const tasksIndexPath = join(getUserScopedAppConfigDir(), "tasks-index.sqlite");
  try {
    const removed = removeGhostTaskReservations(tasksIndexPath);
    if (removed > 0) {
      logger.info(undefined, "已清理无 CLI 事实的空壳预留任务", {
        path: tasksIndexPath,
        removed,
      });
    }
    return removed;
  } catch (error) {
    logger.warn(undefined, "启动清理空壳预留任务失败（已忽略）", {
      path: tasksIndexPath,
      error: errorMessage(error),
    });
    return 0;
  }
}

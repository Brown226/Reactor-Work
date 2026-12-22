/**
 * 用户数据命名空间的 marker 写入入口与升级兜底。
 *
 * 纯语义在 `@zcode/shared` 的 `userDataScope`，路径与 scope 解析在 `paths.ts`；
 * 这里只保留「Host 在登录态变更时同步落盘」这一件事——它是 Host 侧唯一的写者，
 * 否则两边各写一份 marker 会出现"日志说 A、磁盘是 B"的分叉。
 *
 * 为什么必须同步写：登录成功后 Renderer 会立即触发应用重启，marker 若还没落盘，
 * 新进程会按旧 scope 拉起数据，隔离当场失效（时序见方案文档 §3）。登出不重启，
 * 但 marker 仍要在 logout RPC 返回前写成 local，下一次启动才不会再进旧用户命名空间。
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  sanitizeZCodeDataScope,
  stringifyZCodeDataScopeMarkerFile,
  ZCODE_USER_SCOPED_DATA_DIR_NAME,
} from "@zcode/shared";
import { createServiceLogger } from "./logger/serviceLogger.js";
import {
  getAppConfigDir,
  getConversationWorkspaceDir,
  getZCodeDataRootDir,
  getZCodeDataScope,
  getZCodeDataScopeMarkerFilePath,
  getZCodeUserScopedDataRootDir,
  getUserScopedAppConfigDir,
} from "./paths.js";

const require = createRequire(import.meta.url);
type NodeSqliteModule = typeof import("node:sqlite");
const logger = createServiceLogger("upgrade-repair");

/** 原子写 marker（tmp + rename）：进程被 kill 的瞬间也不会留下半个 JSON。 */
export function writeZCodeDataScopeMarker(scope: string, uid?: string): void {
  const markerPath = getZCodeDataScopeMarkerFilePath();
  const temporaryPath = `${markerPath}.${process.pid}.tmp`;
  mkdirSync(getZCodeDataRootDir(), { recursive: true });
  try {
    writeFileSync(
      temporaryPath,
      stringifyZCodeDataScopeMarkerFile({
        scope: sanitizeZCodeDataScope(scope),
        ...(uid ? { uid } : {}),
        updatedAt: new Date().toISOString(),
      }),
      "utf8",
    );
    renameSync(temporaryPath, markerPath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}

/**
 * 修复 1.5.0 版本丢失用户作用域路径后留下的数据位置漂移：
 *
 * 1.5.0 把任务索引、会话库等写到了全局历史路径，而 1.1.1 老数据在 `users/{scope}` 下。
 * 恢复作用域路径后以 scoped 数据为准；如果某个 scoped 数据不存在而全局路径有内容，
 * 启动时把它复制到 scoped 路径兜底，避免用户刚升级后新产生的记录再次“消失”。
 * 只补缺失项：已存在的 scoped 数据永不覆盖，全局原文件也永不删除。
 */
export function rescueUnscopedDataForCurrentScope(): void {
  const scopedRoot = getZCodeUserScopedDataRootDir();
  if (!scopedRoot) return;
  const globalRoot = getZCodeDataRootDir();
  const hadScopedTasksIndex = existsSync(join(scopedRoot, "v2", "tasks-index.sqlite"));
  const rescue = (operation: () => void) => {
    try {
      operation();
    } catch (error) {
      // 兜底复制失败不能阻断启动；原数据仍在原位置，手工可恢复。
      console.warn("[userDataScope] 升级数据兜底失败（已忽略）:", error);
    }
  };

  const rescueSqlite = (relativePath: readonly string[]) => {
    const source = join(globalRoot, ...relativePath);
    const target = join(scopedRoot, ...relativePath);
    rescue(() => {
      if (existsSync(target) || !existsSync(source)) return;
      if (statSync(source).size <= 0) return;
      if (copyFileIfMissing(source, target)) {
        for (const suffix of ["-wal", "-shm"] as const) {
          const sidecar = `${source}${suffix}`;
          if (existsSync(sidecar)) copyFileIfMissing(sidecar, `${target}${suffix}`);
        }
      }
    });
  };

  // 任务列表数据库与旧版任务快照目录、Git 检查点索引、会话语料库。
  rescueSqlite(["v2", "tasks-index.sqlite"]);
  rescueSqlite(["cli", "db", "db.sqlite"]);
  rescue(() =>
    copyDirectoryIfMissing(join(globalRoot, "v2", "sessions"), join(scopedRoot, "v2", "sessions")),
  );
  rescue(() =>
    copyDirectoryIfMissing(
      join(globalRoot, "git-checkpoint-index"),
      join(scopedRoot, "git-checkpoint-index"),
    ),
  );
  if (hadScopedTasksIndex) {
    rescue(() => mergeLegacyTasksIndexIntoScoped(globalRoot, scopedRoot));
  }
}

/**
 * 两边都存在任务索引时，把全局旧库缺失的任务行合并进 scoped 库（INSERT OR IGNORE）。
 * 合并前先备份 scoped 库；按全局库 size/mtime 生成完成标记，相同内容不会每次启动重复合并。
 * 会话语料库结构复杂且有触发器/FTS，不做自动 SQL 合并，保留原文件供手工导入。
 */
function mergeLegacyTasksIndexIntoScoped(globalRoot: string, scopedRoot: string): void {
  const source = join(globalRoot, "v2", "tasks-index.sqlite");
  const target = join(scopedRoot, "v2", "tasks-index.sqlite");
  if (!existsSync(source) || !existsSync(target)) return;
  const sourceStat = statSync(source);
  if (sourceStat.size <= 0) return;
  const signature = `${source}:${sourceStat.size}:${sourceStat.mtimeMs}`;
  const markerPath = join(scopedRoot, "v2", "tasks-index-legacy-merge.json");
  try {
    const marker = JSON.parse(readFileSync(markerPath, "utf8")) as {
      sourceSignature?: unknown;
      mergedRows?: unknown;
    };
    if (marker.sourceSignature === signature) return;
  } catch {
    // 无标记或标记损坏：继续执行幂等合并。
  }
  const backupPath = `${target}.pre-legacy-merge.bak`;
  if (!existsSync(backupPath)) copyFileSync(target, backupPath);
  const { DatabaseSync } = require("node:sqlite") as NodeSqliteModule;
  const db = new DatabaseSync(target);
  try {
    db.exec("PRAGMA busy_timeout = 3000");
    db.prepare("ATTACH DATABASE ? AS legacy_tasks").run(source);
    try {
      const targetColumns = db
        .prepare("PRAGMA main.table_info(tasks)")
        .all()
        .map((row) => String((row as { name: unknown }).name));
      const sourceColumns = new Set(
        db
          .prepare("PRAGMA legacy_tasks.table_info(tasks)")
          .all()
          .map((row) => String((row as { name: unknown }).name)),
      );
      const commonColumns = targetColumns.filter((column) => sourceColumns.has(column));
      let mergedRows = 0;
      if (commonColumns.length > 0) {
        const columns = commonColumns
          .map((column) => `"${column.replaceAll('"', '""')}"`)
          .join(", ");
        db.exec("BEGIN IMMEDIATE");
        try {
          const result = db
            .prepare(
              `INSERT OR IGNORE INTO main.tasks (${columns}) SELECT ${columns} FROM legacy_tasks.tasks`,
            )
            .run();
          mergedRows = Number(result.changes ?? 0);
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }
      writeFileSync(
        markerPath,
        JSON.stringify({
          sourceSignature: signature,
          mergedRows,
          mergedAt: new Date().toISOString(),
        }),
        "utf8",
      );
    } finally {
      db.exec("DETACH DATABASE legacy_tasks");
    }
  } finally {
    db.close();
  }
}

/** 复制到同目录临时文件再改名，避免进程中途退出留下半个 SQLite 文件。 */
function copyFileIfMissing(source: string, target: string): boolean {
  if (existsSync(target)) return false;
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now()}.rescue.tmp`;
  try {
    copyFileSync(source, temp);
    renameSync(temp, target);
    return true;
  } catch (error) {
    rmSync(temp, { force: true });
    if (existsSync(target)) return false;
    throw error;
  }
}

function copyDirectoryIfMissing(source: string, target: string): void {
  if (existsSync(target) || !existsSync(source)) return;
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now()}.rescue.tmp`;
  try {
    cpSync(source, temp, { recursive: true });
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    if (!existsSync(target)) throw error;
  }
}

export const UPGRADE_REPAIR_REVISION = "1.5.6-repair-1";

interface UpgradeRepairMarker {
  revision?: unknown;
  appliedAt?: unknown;
  scope?: unknown;
}

export interface UpgradeRepairReport {
  applied: boolean;
  revision: string;
  scope: string;
  backupDir?: string;
  deletedGhostTasks: number;
  archivedDanglingTasks: number;
  rewroteSettings: boolean;
  warnings: string[];
}

/** 旧版无项目对话使用的临时草稿工作区；不属于当前 conversation workspace。 */
export function isLegacyDraftWorkspacePath(workspacePath: string): boolean {
  return /(?:^|[\\/])\.reactor[\\/]workspace[\\/]draft-[^\\/]+[\\/]?$/i.test(workspacePath.trim());
}

function openSqlite(path: string): DatabaseSync | null {
  if (!existsSync(path)) return null;
  try {
    const { DatabaseSync: Database } = require("node:sqlite") as typeof import("node:sqlite");
    const db = new Database(path);
    db.exec("PRAGMA busy_timeout = 3000");
    return db;
  } catch (error) {
    logger.warn(undefined, "升级修复打开 SQLite 失败，跳过该库", {
      path,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  try {
    return new Set(
      (
        db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{
          name?: unknown;
        }>
      ).map((row) => String(row.name ?? "")),
    );
  } catch {
    return new Set();
  }
}

function tableExists(db: DatabaseSync, table: string): boolean {
  return tableColumns(db, table).size > 0;
}

function isReservationMeta(metaJson: unknown): boolean {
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

/**
 * 删除当前作用域里“纯预留、无 CLI 事实”的空壳任务行及回执。
 * 返回删除行数；只做这一个精确特征，不动任何真实或已有 CLI 事实的任务。
 */
export function removeGhostTaskReservations(tasksIndexPath: string): number {
  const db = openSqlite(tasksIndexPath);
  if (!db) return 0;
  try {
    if (!tableExists(db, "tasks")) return 0;
    const columns = tableColumns(db, "tasks");
    if (!columns.has("task_id") || !columns.has("meta_json")) return 0;
    const col = (name: string, fallback: string) =>
      columns.has(name) ? name : `${fallback} AS ${name}`;
    const rows = db
      .prepare(
        `SELECT task_id, workspace_key, meta_json,
          ${col("cli_created_at", "NULL")},
          ${col("created_at", "0")},
          ${col("updated_at", "0")},
          ${col("title", "''")},
          ${col("cli_title", "''")}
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
        row.cli_created_at == null &&
        Number(row.created_at ?? 0) === 0 &&
        Number(row.updated_at ?? 0) === 0 &&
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
      db.exec("ROLLBACK");
      throw error;
    }
    return ghosts.length;
  } catch (error) {
    logger.warn(undefined, "清理空壳预留任务失败（已忽略）", {
      path: tasksIndexPath,
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  } finally {
    db.close();
  }
}

/** 每次 Host 启动兜底调用：清掉上次进程异常退出遗留的纯预留行。 */
export function cleanupOrphanTaskReservations(): number {
  const tasksIndexPath = join(getUserScopedAppConfigDir(), "tasks-index.sqlite");
  const removed = removeGhostTaskReservations(tasksIndexPath);
  if (removed > 0) {
    logger.info(undefined, "已清理无 CLI 事实的空壳预留任务", {
      path: tasksIndexPath,
      removed,
    });
  }
  return removed;
}

function collectSnapshotTaskIds(rootDirs: readonly string[]): Set<string> {
  const ids = new Set<string>();
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".json")) {
        ids.add(entry.name.replace(/\.deleted\.json$|\.json$/, ""));
      }
    }
  };
  for (const dir of rootDirs) walk(dir, 0);
  return ids;
}

function archiveDanglingTasks(
  tasksIndexPath: string,
  sessionDbPath: string,
  snapshotRoots: readonly string[],
): number {
  const tasksDb = openSqlite(tasksIndexPath);
  const sessionDb = openSqlite(sessionDbPath);
  if (!tasksDb) return 0;
  try {
    if (!tableExists(tasksDb, "tasks")) return 0;
    const columns = tableColumns(tasksDb, "tasks");
    if (!columns.has("task_id") || !columns.has("archived")) return 0;
    if (
      !sessionDb ||
      !tableExists(sessionDb, "session") ||
      !tableColumns(sessionDb, "session").has("id")
    ) {
      // 会话库还没迁移过来时不能误判全部任务为幽灵，等下次启动再对账。
      return 0;
    }
    const sessionColumns = tableColumns(sessionDb, "session");
    const liveSessions = new Set(
      (
        sessionDb
          .prepare(
            `SELECT id FROM session${
              sessionColumns.has("time_deleted") ? " WHERE coalesce(time_deleted,0)=0" : ""
            }`,
          )
          .all() as Array<{ id?: unknown }>
      ).map((row) => String(row.id ?? "")),
    );
    const snapshotIds = collectSnapshotTaskIds(snapshotRoots);
    const rows = tasksDb
      .prepare(
        `SELECT workspace_key, task_id FROM tasks
         WHERE archived=0 AND ${columns.has("deleted") ? "deleted=0 AND " : ""}${columns.has("cli_deleted") ? "coalesce(cli_deleted,0)=0 AND " : ""}1=1`,
      )
      .all() as Array<{ workspace_key: string; task_id: string }>;
    const dangling = rows.filter(
      (row) => !liveSessions.has(row.task_id) && !snapshotIds.has(row.task_id),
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
      tasksDb.exec("ROLLBACK");
      throw error;
    }
    return dangling.length;
  } catch (error) {
    logger.warn(undefined, "对账 tasks-index 与会话库失败（已忽略）", {
      path: tasksIndexPath,
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  } finally {
    tasksDb.close();
    sessionDb?.close();
  }
}

function rewriteLegacyDraftSettings(settingsPath: string): boolean {
  if (!existsSync(settingsPath)) return false;
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(readFileSync(settingsPath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    parsed = { ...(raw as Record<string, unknown>) };
  } catch {
    return false;
  }
  let changed = false;
  const conversationWorkspace = getConversationWorkspaceDir();
  const active = parsed.lastActiveWorkspace as
    | { kind?: unknown; workspacePath?: unknown }
    | null
    | undefined;
  if (
    active &&
    typeof active === "object" &&
    active.kind === "local" &&
    typeof active.workspacePath === "string" &&
    isLegacyDraftWorkspacePath(active.workspacePath)
  ) {
    parsed.lastActiveWorkspace = {
      kind: "local",
      workspacePath: conversationWorkspace,
      workspacePurpose: "conversation",
    };
    parsed.lastActiveTabIndex = 0;
    changed = true;
  }
  if (Array.isArray(parsed.lastWorkspaceSession)) {
    const filtered = parsed.lastWorkspaceSession.filter((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const candidate = entry as { kind?: unknown; workspacePath?: unknown };
      return !(
        candidate.kind === "local" &&
        typeof candidate.workspacePath === "string" &&
        isLegacyDraftWorkspacePath(candidate.workspacePath)
      );
    });
    if (filtered.length !== parsed.lastWorkspaceSession.length) {
      parsed.lastWorkspaceSession = filtered;
      changed = true;
    }
  }
  if (!changed) return false;
  mkdirSync(dirname(settingsPath), { recursive: true });
  const tmp = `${settingsPath}.${process.pid}.upgrade-repair.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
    renameSync(tmp, settingsPath);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  return true;
}

function copyIfExists(source: string, target: string): void {
  if (!existsSync(source)) return;
  try {
    if (statSync(source).isDirectory()) {
      cpSync(source, target, { recursive: true, force: true });
    } else {
      copyFileSync(source, target);
    }
  } catch (error) {
    logger.warn(undefined, "升级修复备份单项失败（继续）", {
      source,
      target,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function backupBeforeRepair(
  backupDir: string,
  files: { tasksIndexPath: string; settingsPath: string; sessionDbPath: string },
  dirs: readonly string[],
): void {
  mkdirSync(backupDir, { recursive: true });
  copyIfExists(files.tasksIndexPath, join(backupDir, "tasks-index.sqlite"));
  copyIfExists(files.settingsPath, join(backupDir, "setting.json"));
  const credentialsPath = join(getAppConfigDir(), "credentials.json");
  copyIfExists(credentialsPath, join(backupDir, "credentials.json"));
  // 会话库可能很大，这里不改它本身，只记录存在性，避免启动时复制数百 MB。
  if (existsSync(files.sessionDbPath) && !existsSync(join(backupDir, "session-db.present"))) {
    writeFileSync(join(backupDir, "session-db.present"), `${files.sessionDbPath}\n`, "utf8");
  }
  dirs.forEach((dir, index) => {
    if (!existsSync(dir)) return;
    copyIfExists(dir, join(backupDir, `sessions-${index}`));
  });
}

function countTasksRows(tasksIndexPath: string): number | null {
  const db = openSqlite(tasksIndexPath);
  if (!db) return null;
  try {
    if (!tableExists(db, "tasks")) return 0;
    const row = db.prepare("SELECT count(*) AS count FROM tasks").get() as { count?: unknown };
    return Number(row.count ?? 0);
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/**
 * 旧版按 Windows 用户名存数据，企业账号登录后 scope 可能变成账号 UID。
 * 仅在“当前 scope 没有任何任务数据 + 存在唯一的当前 OS 用户名旧作用域”时做保守补位；
 * 不扫描/合并其他 users scope，避免串用同机其他账号数据。
 */
function isEmptySessionDb(path: string): boolean {
  if (!existsSync(path) || statSync(path).size <= 0) return true;
  const db = openSqlite(path);
  if (!db) return false;
  try {
    if (!tableExists(db, "session")) return false;
    const row = db.prepare("SELECT count(*) AS count FROM session").get() as { count?: unknown };
    return Number(row.count ?? 0) === 0;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

function migrateLegacyUsernameScopeIfUnambiguous(
  scopeRoot: string,
  appConfigDir: string,
  backupDir: string,
): string[] {
  const scope = getZCodeDataScope();
  if (scope === "local") return [];
  const osUsername = userInfo().username || process.env.USERNAME || "";
  const legacyScope = sanitizeZCodeDataScope(osUsername);
  if (!legacyScope || legacyScope === "local" || legacyScope === scope) return [];
  const sourceRoot = join(getZCodeDataRootDir(), ZCODE_USER_SCOPED_DATA_DIR_NAME, legacyScope);
  if (!existsSync(sourceRoot)) return [];
  const targetTasksPath = join(appConfigDir, "tasks-index.sqlite");
  const targetTaskCount = existsSync(targetTasksPath) ? countTasksRows(targetTasksPath) : 0;
  if (targetTaskCount !== 0) return [];
  const targetSessionDbPath = join(scopeRoot, "cli", "db", "db.sqlite");
  const migrated: string[] = [];
  const copyOnce = (relative: string, options: { isDir?: boolean; overwrite?: boolean } = {}) => {
    const source = join(sourceRoot, ...relative.split("/"));
    const target = join(scopeRoot, ...relative.split("/"));
    if (!existsSync(source)) return;
    if (existsSync(target) && !options.overwrite) return;
    try {
      mkdirSync(dirname(target), { recursive: true });
      if (existsSync(target)) {
        try {
          mkdirSync(backupDir, { recursive: true });
          copyFileSync(target, join(backupDir, relative.replaceAll("/", "-") + ".pre-scope.bak"));
        } catch {
          /* 备份失败不阻断补位。 */
        }
      }
      if (options.isDir) cpSync(source, target, { recursive: true, force: true });
      else copyFileSync(source, target);
      migrated.push(relative);
    } catch (error) {
      logger.warn(undefined, "旧用户名作用域补位复制失败（已忽略）", {
        source,
        target,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  copyOnce("v2/tasks-index.sqlite", { overwrite: true });
  copyOnce("v2/sessions", { isDir: true });
  copyOnce("cli/db/db.sqlite", {
    overwrite: isEmptySessionDb(targetSessionDbPath),
  });
  if (migrated.length > 0) {
    logger.info(undefined, "已从旧用户名作用域补位迁移数据", {
      legacyScope,
      scope,
      migrated,
    });
  }
  return migrated;
}

function readMarker(markerPath: string): UpgradeRepairMarker | null {
  try {
    return JSON.parse(readFileSync(markerPath, "utf8")) as UpgradeRepairMarker;
  } catch {
    return null;
  }
}

/**
 * 当前 scope 的升级修复入口：首次运行（按 revision 幂等）备份并修复，之后直接跳过。
 * 任何单项失败只记日志，不阻断应用启动。
 */
export function runUpgradeRepairForCurrentScope(): UpgradeRepairReport {
  const revision = UPGRADE_REPAIR_REVISION;
  const scope = getZCodeDataScope();
  const appConfigDir = getUserScopedAppConfigDir();
  const markerPath = join(appConfigDir, "upgrade-repair.json");
  const marker = readMarker(markerPath);
  const report: UpgradeRepairReport = {
    applied: false,
    revision,
    scope,
    deletedGhostTasks: 0,
    archivedDanglingTasks: 0,
    rewroteSettings: false,
    warnings: [],
  };
  if (marker?.revision === revision) {
    return report;
  }
  report.applied = true;
  const scopeRoot = getZCodeUserScopedDataRootDir() ?? getZCodeDataRootDir();
  const tasksIndexPath = join(appConfigDir, "tasks-index.sqlite");
  const sessionDbPath = join(scopeRoot, "cli", "db", "db.sqlite");
  const settingsPath = join(getAppConfigDir(), "setting.json");
  const snapshotRoots = [
    join(scopeRoot, "v2", "sessions"),
    join(getZCodeDataRootDir(), "v2", "sessions"),
  ];
  const backupDir = join(appConfigDir, "upgrade-backups", revision);
  report.backupDir = backupDir;

  try {
    backupBeforeRepair(backupDir, { tasksIndexPath, settingsPath, sessionDbPath }, snapshotRoots);
  } catch (error) {
    report.warnings.push(
      `backup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    migrateLegacyUsernameScopeIfUnambiguous(scopeRoot, appConfigDir, backupDir);
  } catch (error) {
    report.warnings.push(
      `scope migration failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    report.deletedGhostTasks = removeGhostTaskReservations(tasksIndexPath);
    report.archivedDanglingTasks = archiveDanglingTasks(
      tasksIndexPath,
      sessionDbPath,
      snapshotRoots,
    );
  } catch (error) {
    report.warnings.push(
      `tasks repair failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    report.rewroteSettings = rewriteLegacyDraftSettings(settingsPath);
  } catch (error) {
    report.warnings.push(
      `settings repair failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    mkdirSync(appConfigDir, { recursive: true });
    const tmp = `${markerPath}.${process.pid}.tmp`;
    writeFileSync(
      tmp,
      `${JSON.stringify(
        {
          revision,
          scope,
          appliedAt: new Date().toISOString(),
          backupDir,
          deletedGhostTasks: report.deletedGhostTasks,
          archivedDanglingTasks: report.archivedDanglingTasks,
          rewroteSettings: report.rewroteSettings,
          warnings: report.warnings,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    renameSync(tmp, markerPath);
  } catch (error) {
    report.warnings.push(
      `marker write failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  logger.info(undefined, "升级修复执行完成", {
    revision,
    scope,
    backupDir,
    deletedGhostTasks: report.deletedGhostTasks,
    archivedDanglingTasks: report.archivedDanglingTasks,
    rewroteSettings: report.rewroteSettings,
    warningCount: report.warnings.length,
  });
  return report;
}

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, join } from "node:path";
import { sanitizeZCodeDataScope, ZCODE_USER_SCOPED_DATA_DIR_NAME } from "@zcode/shared";
import {
  getAppConfigDir,
  getDataBaseDir,
  getTasksIndexDatabasePath,
  getZCodeDataRootDir,
  getZCodeDataScope,
  getZCodeUserScopedDataRootDir,
  getUserScopedAppConfigDir,
} from "../paths.js";
import type { UpgradeRepairOptions } from "./contract.js";
import { openExistingSqlite, tableColumns, tableExists } from "./sqlite.js";

export interface UpgradeRepairPaths {
  baseDir: string;
  dataRoot: string;
  usersRoot: string;
  scope: string;
  isLocalScope: boolean;
  targetRoot: string;
  targetTasksIndexPath: string;
  targetSessionDbPath: string;
  targetSessionDir: string;
  settingsPath: string;
  userConfigPath: string;
  appConfigDir: string;
  markerPath: string;
  sourceMergeMarkerPath: string;
  backupDir: string;
}

export interface LegacyDataSource {
  kind: "global" | "legacy-scope";
  label: string;
  rootDir: string;
  ownedBy: "global" | "os-username" | "workspace-paths" | "workspace-overlap";
  tasksIndexPath: string;
  sessionDbPath: string;
  snapshotDir: string;
}

export interface RepairSources {
  paths: UpgradeRepairPaths;
  globalRoot: string;
  osUsername: string;
  /** 当前 scope 是操作系统用户名（1.1.1 旧 uid 口径）；切到企业 UID 时仍需允许一次旧数据合并。 */
  isOsUsernameScope: boolean;
  homeDir: string;
  legacySources: LegacyDataSource[];
  snapshotRoots: string[];
}

function normalizeComparablePath(value: string): string {
  let normalized = value.trim().replaceAll("\\", "/").replace(/\/+/g, "/");
  const isWindowsPath = /^[A-Za-z]:\//.test(normalized);
  if (isWindowsPath) {
    normalized = normalized.toLowerCase();
  } else if (process.platform === "win32") {
    normalized = normalized.toLowerCase();
  }
  return normalized.replace(/\/+$/, "");
}

function isPathInside(pathValue: string, rootValue: string): boolean {
  const normalizedPath = normalizeComparablePath(pathValue);
  const normalizedRoot = normalizeComparablePath(rootValue);
  if (!normalizedPath || !normalizedRoot) return false;
  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`);
}

function currentProfileSegment(homeDir: string): string {
  const normalized = normalizeComparablePath(homeDir);
  const match =
    normalized.match(/^[a-z]:\/users\/([^/]+)/) ?? normalized.match(/^\/(?:home|users)\/([^/]+)/);
  return match?.[1] ?? normalized.split("/").filter(Boolean).at(-1) ?? "";
}

function otherUserProfileSegment(pathValue: string, homeDir: string): string | null {
  if (isPathInside(pathValue, homeDir)) return null;
  const normalized = normalizeComparablePath(pathValue);
  const match =
    normalized.match(/^[a-z]:\/users\/([^/]+)/) ?? normalized.match(/^\/(?:home|users)\/([^/]+)/);
  if (!match) return null;
  const segment = match[1] ?? "";
  if (!segment) return null;
  if (segment === currentProfileSegment(homeDir)) {
    // 同用户名但盘符/前缀不同（比如旧系统盘迁移）不当成别的账号。
    return null;
  }
  return segment;
}

function collectWorkspacePaths(rootDir: string): string[] {
  const paths: string[] = [];
  const tasksIndexPath = join(rootDir, "v2", "tasks-index.sqlite");
  if (existsSync(tasksIndexPath)) {
    try {
      const db = openExistingSqlite(tasksIndexPath, "legacy tasks-index");
      if (db) {
        try {
          if (tableExists(db, "tasks") && tableColumns(db, "tasks").includes("workspace_path")) {
            const rows = db.prepare("SELECT DISTINCT workspace_path FROM tasks").all() as Array<{
              workspace_path?: unknown;
            }>;
            for (const row of rows) {
              if (typeof row.workspace_path === "string" && row.workspace_path.trim()) {
                paths.push(row.workspace_path);
              }
            }
          }
        } finally {
          db.close();
        }
      }
    } catch {
      /* 权属判断只做证据收集；损坏旧库留给迁移阶段报错。 */
    }
  }
  const sessionDbPath = join(rootDir, "cli", "db", "db.sqlite");
  if (existsSync(sessionDbPath)) {
    try {
      const db = openExistingSqlite(sessionDbPath, "legacy session db");
      if (db) {
        try {
          if (tableExists(db, "session") && tableColumns(db, "session").includes("directory")) {
            const rows = db.prepare("SELECT DISTINCT directory FROM session").all() as Array<{
              directory?: unknown;
            }>;
            for (const row of rows) {
              if (typeof row.directory === "string" && row.directory.trim()) {
                paths.push(row.directory);
              }
            }
          }
        } finally {
          db.close();
        }
      }
    } catch {
      /* 同上：证据读取失败不阻断其他来源识别。 */
    }
  }
  return paths;
}

function readSettingsWorkspacePaths(settingsPath: string): string[] {
  try {
    if (!existsSync(settingsPath)) return [];
    const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const record = parsed as Record<string, unknown>;
    const paths: string[] = [];
    if (Array.isArray(record.recentProjects)) {
      for (const item of record.recentProjects) {
        if (typeof item === "string" && item.trim()) paths.push(item);
      }
    }
    if (Array.isArray(record.lastWorkspaceSession)) {
      for (const item of record.lastWorkspaceSession) {
        if (item && typeof item === "object") {
          const workspacePath = (item as { workspacePath?: unknown }).workspacePath;
          if (typeof workspacePath === "string" && workspacePath.trim()) paths.push(workspacePath);
        }
      }
    }
    return paths;
  } catch {
    return [];
  }
}

function legacyScopeOwnership(
  scopeDir: string,
  scopeName: string,
  osUsername: string,
  homeDir: string,
  knownWorkspacePaths: ReadonlySet<string>,
): LegacyDataSource["ownedBy"] | null {
  const normalizedName = scopeName.toLowerCase();
  const candidates = new Set<string>();
  const sanitizedOsUsername = sanitizeZCodeDataScope(osUsername);
  if (sanitizedOsUsername && sanitizedOsUsername !== "local") {
    candidates.add(sanitizedOsUsername.toLowerCase());
  }
  const homeBaseName = basename(homeDir.trim().replace(/[\\/]+$/, ""));
  const sanitizedHomeBaseName = sanitizeZCodeDataScope(homeBaseName);
  if (sanitizedHomeBaseName && sanitizedHomeBaseName !== "local") {
    candidates.add(sanitizedHomeBaseName.toLowerCase());
  }
  if (candidates.has(normalizedName)) return "os-username";

  // 目录名无法判断（如旧版默认 user）时，只接受工作区路径全部落在当前 Windows/POSIX 用户目录下的旧作用域。
  const paths = collectWorkspacePaths(scopeDir);
  if (paths.length === 0) return null;
  let insideHome = 0;
  let foreignHome = 0;
  let overlapsKnownWorkspace = false;
  for (const workspacePath of paths) {
    if (isPathInside(workspacePath, homeDir)) insideHome += 1;
    else if (otherUserProfileSegment(workspacePath, homeDir)) foreignHome += 1;
    if (knownWorkspacePaths.has(normalizeComparablePath(workspacePath))) {
      overlapsKnownWorkspace = true;
    }
  }
  if (foreignHome > 0) return null;
  if (insideHome > 0) return "workspace-paths";
  // 项目都在其他盘符、路径不在用户目录下时，必须与当前用户设置/任务/会话里的工作区有交集才认领。
  return overlapsKnownWorkspace ? "workspace-overlap" : null;
}

function readDirectoryNames(path: string): string[] {
  try {
    if (!existsSync(path) || !statSync(path).isDirectory()) return [];
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function collectKnownWorkspacePaths(dataRoot: string, targetRoot: string): Set<string> {
  const rawPaths: string[] = [
    ...readSettingsWorkspacePaths(join(dataRoot, "v2", "setting.json")),
    ...collectWorkspacePaths(dataRoot),
  ];
  if (targetRoot !== dataRoot) rawPaths.push(...collectWorkspacePaths(targetRoot));
  return new Set(rawPaths.map(normalizeComparablePath).filter(Boolean));
}

export function resolveRepairSources(options: UpgradeRepairOptions = {}): RepairSources {
  const baseDir = getDataBaseDir();
  const dataRoot = getZCodeDataRootDir();
  const usersRoot = join(dataRoot, ZCODE_USER_SCOPED_DATA_DIR_NAME);
  const scope = getZCodeDataScope();
  const isLocalScope = scope === "local";
  const scopedRoot = getZCodeUserScopedDataRootDir();
  const targetRoot = scopedRoot ?? dataRoot;
  const appConfigDir = getUserScopedAppConfigDir();
  const homeDir = options.homeDir?.trim() || homedir();
  const osUsername =
    options.osUsername?.trim() || userInfo().username || process.env.USERNAME || basename(homeDir);

  // 固化来源合并（1.5.10）：
  // 1. 来源合并按机器只做一次（标记放在未分 scope 的 dataRoot/v2/ 下，不随登录 UID/scope 变化而重跑）；
  // 2. 只合并未分 scope 的 global 和操作系统同名 scope（users/{osUsername}，1.1.1 本机老数据），
  //    绝不合并其他企业账号 UUID scope 或按工作区重合猜出来的目录，杜绝跨账号互并与反复回灌旧数据。
  const sourceMergeMarkerPath = join(dataRoot, "v2", "upgrade-source-merge.json");
  let sourceMergeDone = false;
  try {
    sourceMergeDone = JSON.parse(readFileSync(sourceMergeMarkerPath, "utf8"))?.done === true;
  } catch {
    sourceMergeDone = false;
  }

  const legacySources: LegacyDataSource[] = [];
  if (!isLocalScope && !sourceMergeDone) {
    legacySources.push({
      kind: "global",
      label: "global",
      rootDir: dataRoot,
      ownedBy: "global",
      tasksIndexPath: join(dataRoot, "v2", "tasks-index.sqlite"),
      sessionDbPath: join(dataRoot, "cli", "db", "db.sqlite"),
      snapshotDir: join(dataRoot, "v2", "sessions"),
    });
    const knownWorkspacePaths = collectKnownWorkspacePaths(dataRoot, targetRoot);
    for (const scopeName of readDirectoryNames(usersRoot)) {
      if (scopeName === scope || scopeName === "local") continue;
      const scopeDir = join(usersRoot, scopeName);
      const ownedBy = legacyScopeOwnership(
        scopeDir,
        scopeName,
        osUsername,
        homeDir,
        knownWorkspacePaths,
      );
      if (ownedBy !== "os-username") continue;
      legacySources.push({
        kind: "legacy-scope",
        label: `users/${scopeName}`,
        rootDir: scopeDir,
        ownedBy,
        tasksIndexPath: join(scopeDir, "v2", "tasks-index.sqlite"),
        sessionDbPath: join(scopeDir, "cli", "db", "db.sqlite"),
        snapshotDir: join(scopeDir, "v2", "sessions"),
      });
    }
  }

  const snapshotRoots: string[] = [];
  const addSnapshotRoot = (dir: string) => {
    if (!snapshotRoots.includes(dir)) snapshotRoots.push(dir);
  };
  addSnapshotRoot(join(targetRoot, "v2", "sessions"));
  if (!isLocalScope && !sourceMergeDone) {
    addSnapshotRoot(join(dataRoot, "v2", "sessions"));
    for (const source of legacySources) addSnapshotRoot(source.snapshotDir);
    // 旧版 .zcode 快照与 .zcode-bak 备份只在首次来源合并时读取一次，切账号后不再跨 scope 捞快照。
    addSnapshotRoot(join(baseDir, ".zcode", "v2", "sessions"));
    addSnapshotRoot(join(baseDir, ".zcode-bak", "v2", "sessions"));
    addSnapshotRoot(join(homeDir, ".zcode", "v2", "sessions"));
    addSnapshotRoot(join(homeDir, ".zcode-bak", "v2", "sessions"));
  }

  const paths: UpgradeRepairPaths = {
    baseDir,
    dataRoot,
    usersRoot,
    scope,
    isLocalScope,
    targetRoot,
    targetTasksIndexPath: getTasksIndexDatabasePath(),
    targetSessionDbPath: join(targetRoot, "cli", "db", "db.sqlite"),
    targetSessionDir: join(targetRoot, "v2", "sessions"),
    settingsPath: join(getAppConfigDir(), "setting.json"),
    userConfigPath: join(dataRoot, "cli", "config.json"),
    appConfigDir,
    markerPath: join(appConfigDir, "upgrade-repair.json"),
    sourceMergeMarkerPath,
    backupDir: join(appConfigDir, "upgrade-backups"),
  };

  const sanitizedOsUsername = sanitizeZCodeDataScope(osUsername);
  const isOsUsernameScope = !isLocalScope && scope === sanitizedOsUsername;
  return {
    paths,
    globalRoot: dataRoot,
    osUsername,
    isOsUsernameScope,
    homeDir,
    legacySources,
    snapshotRoots,
  };
}

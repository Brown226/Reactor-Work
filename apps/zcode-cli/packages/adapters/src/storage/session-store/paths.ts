import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { maybeThrowStorageFsFault } from "../fs-fault-injection.js";
import {
  USER_DATA_DIR_NAME,
  ZCODE_LOCAL_DATA_SCOPE,
  ZCODE_USER_SCOPED_DATA_DIR_NAME,
  readZCodeDataScopeFromEnv,
} from "@zcode/shared";

/** 历史（本地态）会话库相对用户数据根的段：`./cli/db/db.sqlite`。 */
const LEGACY_SESSION_DB_SEGMENTS = ["cli", "db", "db.sqlite"] as const;

/**
 * 会话库默认路径：`{用户数据根}/users/{scope}/cli/db/db.sqlite`。
 *
 * 会话语料（消息正文）只按 workspace 分表，不认企业身份；同一台机器上换企业账号登录
 * 就等于把上一任账号的会话原样交出去。因此这里跟随 Host 注入的 `ZCODE_DATA_SCOPE`
 * 分命名空间，未注入（本地/终端手工启动 CLI）时沿用历史路径，零迁移。
 *
 * [红线] 会话库必须落在用户数据根（.reactor），硬编码 ".zcode" 会让会话写到官方版目录，
 * 运行期不报错、只表现为历史记录“丢失”。见 packages/shared/src/user-data-dir.ts。
 */
export function getDefaultSessionDbPath(): string {
  const scope = readZCodeDataScopeFromEnv(process.env);
  return join(homedir(), USER_DATA_DIR_NAME, ...scopeSegments(scope), ...LEGACY_SESSION_DB_SEGMENTS);
}

/**
 * 把「默认形态」的会话库路径改写到当前数据命名空间。
 *
 * 只改默认形态：用户显式配了 `storage.sessionDbPath` 时原样返回，配置优先级高于隔离策略
 * （那边写的是用户自己的选择，不是我们的兜底值）。默认形态的判定用段比对，不依赖字符串
 * 配置值——配置项将来换成别的字面量也不会让这里静默失效。
 */
export function applyDataScopeToDefaultSessionDbPath(dbPath: string): string {
  const scope = readZCodeDataScopeFromEnv(process.env);
  if (scope === ZCODE_LOCAL_DATA_SCOPE) {
    return dbPath;
  }
  const legacy = join(homedir(), USER_DATA_DIR_NAME, ...LEGACY_SESSION_DB_SEGMENTS);
  return dbPath === legacy
    ? join(homedir(), USER_DATA_DIR_NAME, ...scopeSegments(scope), ...LEGACY_SESSION_DB_SEGMENTS)
    : dbPath;
}

function scopeSegments(scope: string): string[] {
  return scope === ZCODE_LOCAL_DATA_SCOPE ? [] : [ZCODE_USER_SCOPED_DATA_DIR_NAME, scope];
}

/**
 * 恢复 1.5.0 时期丢失用户作用域后产生的旧数据：
 *
 * 1.5.0 把会话库误写到了历史全局路径 `~/.reactor/cli/db/db.sqlite`，而 1.1.1 的老数据在
 * `~/.reactor/users/{scope}/cli/db/db.sqlite`。恢复作用域后以 scoped 库为准；仅当 scoped
 * 库还不存在、而全局库有内容时，把全局库（含 WAL/SHM）复制一份过去兜底，避免升级后
 * 新产生的会话再次“消失”。绝不覆盖已经存在的 scoped 库，也绝不删除全局原文件。
 */
export function prepareScopedSessionDbPath(dbPath: string, homeDir: string = homedir()): void {
  const scope = readZCodeDataScopeFromEnv(process.env);
  if (scope === ZCODE_LOCAL_DATA_SCOPE) return;
  const legacy = join(homeDir, USER_DATA_DIR_NAME, ...LEGACY_SESSION_DB_SEGMENTS);
  const scoped = join(
    homeDir,
    USER_DATA_DIR_NAME,
    ...scopeSegments(scope),
    ...LEGACY_SESSION_DB_SEGMENTS,
  );
  if (dbPath !== scoped || existsSync(scoped) || !existsSync(legacy)) return;
  try {
    if (statSync(legacy).size <= 0) return;
  } catch {
    return;
  }
  mkdirSync(dirname(scoped), { recursive: true });
  const copied = copyFileIfMissing(legacy, scoped);
  if (!copied) return;
  for (const suffix of ["-wal", "-shm"] as const) {
    const sourceSidecar = `${legacy}${suffix}`;
    if (existsSync(sourceSidecar)) {
      copyFileIfMissing(sourceSidecar, `${scoped}${suffix}`);
    }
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
    // 并发启动的另一个 CLI 可能已经完成复制；目标存在即视为成功。
    if (existsSync(target)) return false;
    throw error;
  }
}

export function ensureParentDir(filePath: string): void {
  const parent = dirname(filePath);
  if (!existsSync(parent)) {
    maybeThrowStorageFsFault({ operation: "mkdir", path: parent });
    mkdirSync(parent, { recursive: true });
  }
}
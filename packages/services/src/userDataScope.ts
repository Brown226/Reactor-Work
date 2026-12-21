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
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { stringifyZCodeDataScopeMarkerFile, sanitizeZCodeDataScope } from "@zcode/shared";
import {
  getZCodeDataScopeMarkerFilePath,
  getZCodeDataRootDir,
  getZCodeUserScopedDataRootDir,
} from "./paths.js";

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
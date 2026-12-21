import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** 本地自检数据目录：<userData>/selfcheck。 */
export function resolveSelfCheckDataRoot(userDataDir: string): string {
  return join(userDataDir, "selfcheck");
}

export function resolveSelfCheckPaths(dataRoot: string) {
  return {
    dataRoot,
    runsDir: join(dataRoot, "runs"),
    indexFile: join(dataRoot, "index.jsonl"),
    templatesCacheFile: join(dataRoot, "templates-cache.json"),
    syncQueueFile: join(dataRoot, "sync-queue.jsonl"),
    runDir: (runId: string) => join(dataRoot, "runs", runId),
  };
}

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

/** 临时文件 + rename 原子写盘；Windows 上 rename 覆盖失败时回退为先删后改名。 */
export async function atomicWriteFile(target: string, content: string): Promise<void> {
  await ensureDir(dirname(target));
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, content, "utf-8");
  try {
    await rename(temp, target);
  } catch (error) {
    try {
      await unlink(target);
    } catch {
      // 目标不存在时忽略
    }
    try {
      await rename(temp, target);
    } catch (retryError) {
      try {
        await unlink(temp);
      } catch {
        // 忽略清理失败
      }
      throw retryError ?? error;
    }
  }
}

export async function readJsonIfExists<T>(file: string): Promise<T | null> {
  try {
    const raw = await readFile(file, "utf-8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
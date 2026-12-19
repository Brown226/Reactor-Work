import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, join, resolve as resolvePath } from "node:path";
import { Worker } from "node:worker_threads";
import { createInterface } from "node:readline";
import {
  type DatabaseMigrationFacts,
  zcodeStoragePreparationFrameSchema,
  type DatabaseStartupState,
} from "@zcode/shared";
import {
  createSettingService,
  prepareTasksIndexStorage,
  resolveDefaultZCodeAgentCommand,
} from "@zcode/services/storage-startup";

type Phase = NonNullable<DatabaseStartupState["databasePhase"]>;
import { workerMessageSchema } from "./contract.js";
const statusError = (
  kind: string,
  details?: {
    sqliteCode?: number;
    systemCode?: string;
    migrationId?: string;
    migration?: DatabaseMigrationFacts;
  },
  databaseId?: string,
) =>
  Object.assign(new Error(`Storage preparation failed: ${kind}`), {
    kind,
    errcode: details?.sqliteCode,
    code: details?.systemCode,
    migrationId: details?.migrationId,
    migrationUpdate:
      databaseId && details?.migration ? { databaseId, migration: details.migration } : undefined,
  });

export function prepareHostStorage(
  path: string,
  report: (phase: Phase, migration?: DatabaseMigrationFacts) => void,
  signal: AbortSignal,
): Promise<void> {
  // 路线 0 P2：tasks-index 准备实际 SQL 仅 ~15–30 ms，其余 ~250 ms 是 Worker 线程加载 1.2 MB JS bundle 的启动成本。
  // Host 进程已加载同一份 services，直接在进程内执行完全相同的 prepareTasksIndexStorage（迁移/修复逻辑零复制，
  // 仅首次建库约 90 ms 同步完成）；需要回退旧 Worker 路径时设置 ZCODE_TASKS_PREP_WORKER=1。
  if (process.env.ZCODE_TASKS_PREP_WORKER !== "1") {
    return prepareHostStorageInProcess(path, report, signal);
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./tasksStorageWorker.js", import.meta.url), {
      workerData: { path },
    });
    let done = false;
    let failure: unknown;
    let firstState = false;
    const firstStateTimer = setTimeout(() => {
      failure = statusError("startup_status_timeout");
      void worker.terminate();
    }, 30_000);
    const abort = () => {
      failure = statusError("transport_closed");
      void worker.terminate();
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.on("message", (raw: unknown) => {
      const result = workerMessageSchema.safeParse(raw);
      if (!result.success) {
        failure = statusError("transport_closed");
        void worker.terminate();
        return;
      }
      firstState = true;
      clearTimeout(firstStateTimer);
      const message = result.data;
      if (message.type === "progress") report(message.phase, message.migration);
      else if (message.type === "done") done = true;
      else failure = statusError(message.errorCode, message, "tasks-index");
    });
    worker.once("error", (error) => {
      failure = error;
    });
    worker.once("exit", (code) => {
      clearTimeout(firstStateTimer);
      signal.removeEventListener("abort", abort);
      if (done && code === 0 && !failure && firstState) resolve();
      else reject(failure ?? statusError("transport_closed"));
    });
    if (signal.aborted) abort();
  });
}

async function prepareHostStorageInProcess(
  path: string,
  report: (phase: Phase, migration?: DatabaseMigrationFacts) => void,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) throw statusError("transport_closed");
  const settings = await createSettingService().get();
  if (signal.aborted) throw statusError("transport_closed");
  await prepareTasksIndexStorage(path, report, settings);
  if (signal.aborted) throw statusError("transport_closed");
}

const STORAGE_PREP_SIDECAR = "reactor-storage-prep.exe";

function resolveStoragePrepSidecar(env: NodeJS.ProcessEnv): string | undefined {
  if (process.platform !== "win32") return undefined;
  const candidates: Array<string | undefined> = [env.ZCODE_STORAGE_PREP_SIDECAR?.trim()];
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) candidates.push(join(resourcesPath, "tools", "storage-prep", STORAGE_PREP_SIDECAR));
  // 开发树：从当前模块目录向上找 native/storage-prep/target/release。
  let directory = import.meta.dirname;
  for (let depth = 0; depth < 7; depth += 1) {
    candidates.push(join(directory, "native", "storage-prep", "target", "release", STORAGE_PREP_SIDECAR));
    directory = dirname(directory);
  }
  return candidates.find(
    (candidate): candidate is string =>
      typeof candidate === "string" && candidate.length > 0 && existsSync(candidate),
  );
}

/** 只读校验已迁移的默认会话库；任何异常或非 ready 结果都返回 fallback，由原 Worker 处理。 */
function probeStoragePrepSidecar(
  sidecar: string,
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<{ status: "ready"; path: string } | { status: "fallback" }> {
  return new Promise((resolve) => {
    let settled = false;
    let output = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: { status: "ready"; path: string } | { status: "fallback" }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(sidecar, ["--cwd", options.cwd], {
      env: options.env,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    timer = setTimeout(() => {
      child.kill();
      finish({ status: "fallback" });
    }, 5_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (output.length < 16_384) output += chunk;
    });
    child.once("error", () => finish({ status: "fallback" }));
    child.once("exit", (code) => {
      if (code !== 0) return finish({ status: "fallback" });
      try {
        const line = output.trim().split(/\r?\n/).at(-1) ?? "";
        const parsed = JSON.parse(line) as { status?: unknown; path?: unknown };
        if (parsed.status === "ready" && typeof parsed.path === "string" && parsed.path.length > 0)
          return finish({ status: "ready", path: parsed.path });
      } catch {
        /* 非法输出按回退处理 */
      }
      finish({ status: "fallback" });
    });
  });
}

/** 在 Host 所属 Worker 运行同一 CLI bundle 的存储入口；Host 退出不会留下持锁孤儿进程。 */
export async function prepareSessionStorage(options: {
  cwd: string;
  env?: Record<string, string>;
  signal: AbortSignal;
  report: (
    phase: Phase,
    details?: { databaseId: string; migration?: DatabaseMigrationFacts },
  ) => void;
  preparedPaths?: Set<string>;
  observePath: (path: string) => Promise<void>;
}): Promise<void> {
  const command = resolveDefaultZCodeAgentCommand({
    workspacePath: options.cwd,
    workspaceKey: options.cwd,
    presentationSurface: "desktop",
  });
  if (!command?.supportsStorageStartup || !command.storagePreparationEntry)
    throw statusError("unsupported_runtime");
  const entry = command.storagePreparationEntry;
  const workerEnv = { ...process.env, ...options.env, ...command.env };
  const cwd = command.cwd ?? options.cwd;

  // 路线 0 快速路径：数据库已完整迁移时由 Rust 边车只读校验，不再为打开 SQLite 启动整包 Agent Worker。
  // 缺库、待迁移、校验和不符、非 WAL、配置覆盖、超时或任何异常都回退到原 Worker。
  const sidecar =
    workerEnv.ZCODE_STORAGE_PREP_FASTPATH === "0" ? undefined : resolveStoragePrepSidecar(workerEnv);
  if (sidecar) {
    const probe = await probeStoragePrepSidecar(sidecar, { cwd, env: workerEnv });
    if (probe.status === "ready") {
      // 仅复用同一次准备中已成功关闭的真实库，不能按不同 cwd 误判为不同数据库。
      const preparedPath = await realpath(probe.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return resolvePath(probe.path);
        throw error;
      });
      const reuse = options.preparedPaths?.has(preparedPath) ?? false;
      if (!reuse) await options.observePath(probe.path);
      const databaseId = createHash("sha256").update(probe.path).digest("hex");
      options.report("checking", { databaseId });
      options.report("ready", { databaseId });
      options.preparedPaths?.add(preparedPath);
      return;
    }
  }

  await new Promise<void>((resolve, reject) => {
    const child = new Worker(entry, {
      argv: ["app-server", "--stdio", "--prepare-storage", "--cwd", cwd],
      env: workerEnv,
      stdin: true,
      stdout: true,
      stderr: true,
    });
    const input = child.stdin!;
    const lines = createInterface({ input: child.stdout });
    let settled = false;
    let prepared = false;
    let pathReceived = false;
    let preparedPath: string | undefined;
    let failure: unknown;
    const terminate = () => {
      void child.terminate();
    };
    const abort = () => {
      failure ??= statusError("transport_closed");
      terminate();
    };
    const firstStateTimer = setTimeout(() => {
      failure = statusError("startup_status_timeout");
      terminate();
    }, 30_000);
    options.signal.addEventListener("abort", abort, { once: true });
    // stdout 只有有界控制帧，stderr 排空但不把可能含本地路径的原始文本上报。
    child.stderr.resume();
    input.on("error", (error) => {
      failure ??= error;
      terminate();
    });
    lines.on("line", (line) => {
      try {
        if (line.length > 65536) throw statusError("transport_closed");
        const frame = zcodeStoragePreparationFrameSchema.parse(JSON.parse(line));
        clearTimeout(firstStateTimer);
        if (frame.method === "startup/storagePath") {
          if (pathReceived) throw statusError("transport_closed");
          pathReceived = true;
          void (async () => {
            // 仅复用同一次准备中已成功关闭的真实库，不能按不同 cwd 误判为不同数据库。
            preparedPath = await realpath(frame.params.path).catch(
              (error: NodeJS.ErrnoException) => {
                if (error.code === "ENOENT") return resolvePath(frame.params.path);
                throw error;
              },
            );
            if (settled || failure || options.signal.aborted) return;
            const reuse = options.preparedPaths?.has(preparedPath) ?? false;
            if (!reuse) await options.observePath(frame.params.path);
            if (!settled && !failure && !options.signal.aborted)
              input.write(`${JSON.stringify({ method: "startup/storagePathReady", reuse })}\n`);
          })().catch((error) => {
            failure ??= error;
            terminate();
          });
        } else if (frame.method === "startup/storagePrepared") {
          prepared = pathReceived;
          input.end();
        } else if (frame.params.phase === "failed")
          failure ??= statusError(
            frame.params.errorCode ?? "sql_failed",
            frame.params,
            frame.params.databaseId,
          );
        else
          options.report(frame.params.phase, {
            databaseId: frame.params.databaseId,
            migration: frame.params.migration,
          });
      } catch (error) {
        failure ??= error;
        terminate();
      }
    });
    child.once("error", (error) => {
      failure ??= error;
    });
    child.once("exit", (code) => {
      settled = true;
      clearTimeout(firstStateTimer);
      options.signal.removeEventListener("abort", abort);
      lines.close();
      if (code === 0 && prepared && !failure) {
        if (preparedPath) options.preparedPaths?.add(preparedPath);
        resolve();
      } else reject(failure ?? statusError("transport_closed"));
    });
    if (options.signal.aborted) abort();
  });
}

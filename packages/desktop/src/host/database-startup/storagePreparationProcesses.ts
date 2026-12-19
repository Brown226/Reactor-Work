import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, join, resolve as resolvePath } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { createInterface } from "node:readline";
import sessionMigrationsManifest from "../../../../../native/storage-prep/src/migrations_manifest.json" with { type: "json" };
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
const KERNEL_SUPERVISOR = "reactor-kernel-shadow.exe";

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
type StoragePrepProbeResult = { status: "ready"; path: string } | { status: "fallback" };

function parseStoragePrepProbeOutput(output: string): StoragePrepProbeResult {
  try {
    const line = output.trim().split(/\r?\n/).at(-1) ?? "";
    const parsed = JSON.parse(line) as { status?: unknown; path?: unknown };
    if (parsed.status === "ready" && typeof parsed.path === "string" && parsed.path.length > 0) {
      return { status: "ready", path: parsed.path };
    }
  } catch {
    /* 非法输出按回退处理 */
  }
  return { status: "fallback" };
}

function resolveKernelShadowBinary(env: NodeJS.ProcessEnv): string | undefined {
  if (process.platform !== "win32") return undefined;
  const candidates: Array<string | undefined> = [env.ZCODE_KERNEL_SHADOW_BIN?.trim()];
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) candidates.push(join(resourcesPath, "tools", "kernel-shadow", KERNEL_SUPERVISOR));
  let directory = import.meta.dirname;
  for (let depth = 0; depth < 7; depth += 1) {
    candidates.push(join(directory, "native", "kernel-shadow", "target", "release", KERNEL_SUPERVISOR));
    directory = dirname(directory);
  }
  return candidates.find(
    (candidate): candidate is string => typeof candidate === "string" && existsSync(candidate),
  );
}

/** 只读校验已迁移的默认会话库；任何异常或非 ready 结果都返回 fallback，由 Worker 处理。 */
function probeStoragePrepSidecar(
  sidecar: string,
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<StoragePrepProbeResult> {
  return new Promise((resolve) => {
    let settled = false;
    let output = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: StoragePrepProbeResult) => {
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
      finish(parseStoragePrepProbeOutput(output));
    });
  });
}

/**
 * 路线 1b 试点：由 Rust kernel-shadow 监督 storage-prep 边车（启动/超时/健康记录），
 * 仅当 ZCODE_STORAGE_PREP_SUPERVISOR=1 时启用；监督器缺失、超时、异常退出一律回退直连边车。
 */
function probeStoragePrepSupervised(
  kernel: string,
  sidecar: string,
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<StoragePrepProbeResult> {
  return new Promise((resolve) => {
    let settled = false;
    let output = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: StoragePrepProbeResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    const healthOut = options.env.ZCODE_KERNEL_SUPERVISOR_HEALTH_LOG?.trim();
    const args = [
      "supervise-storage-prep",
      "--sidecar",
      sidecar,
      "--cwd",
      options.cwd,
      "--timeout-ms",
      "5000",
    ];
    if (healthOut) args.push("--health-out", healthOut);
    const child = spawn(kernel, args, {
      env: options.env,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    timer = setTimeout(() => {
      child.kill();
      finish({ status: "fallback" });
    }, 6_500);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (output.length < 16_384) output += chunk;
    });
    child.once("error", () => finish({ status: "fallback" }));
    child.once("exit", (code) => {
      if (code !== 0) return finish({ status: "fallback" });
      finish(parseStoragePrepProbeOutput(output));
    });
  });
}

/** 在 Host 所属 Worker 运行同一 CLI bundle 的存储入口；Host 退出不会留下持锁孤儿进程。 */
type SessionPrepManifest = {
  version: number;
  defaultDbRelativePath: string;
  migrations: Array<{ id: string; previousIds?: string[]; checksum: string }>;
};

/**
 * 路线 0（W11）进程内快速校验：用 Host 已加载的 node:sqlite 直接复刻 Rust 边车/SQLite 只读检查，
 * 省掉边车子进程启动（~28 ms）；语义与 native/storage-prep/src/lib.rs 一致：
 * 任何非 ready（缺库/待迁移/校验和不符/非 WAL/配置覆盖/异常）都返回 fallback 交给原 Worker。
 */
export function probeSessionStorageInProcess(
  env: NodeJS.ProcessEnv,
): { status: "ready"; path: string } | { status: "fallback"; reason?: string } {
  try {
    const manifest = sessionMigrationsManifest as SessionPrepManifest;
    if (manifest.version !== 1) return { status: "fallback", reason: "manifest_version" };
    if (env.ZCODE_SESSION_DB_PATH?.trim() || env.ZCODE_SESSION_DB?.trim()) {
      return { status: "fallback", reason: "env_override" };
    }
    const home =
      env.USERPROFILE?.trim() ||
      env.HOME?.trim() ||
      (env.HOMEDRIVE?.trim() && env.HOMEPATH?.trim()
        ? `${env.HOMEDRIVE.trim()}${env.HOMEPATH.trim()}`
        : "");
    if (!home) return { status: "fallback", reason: "no_home" };
    const userConfig = join(home, ".reactor", "cli", "config.json");
    if (!existsSync(userConfig)) {
      const legacyConfig = join(home, ".zcode", "cli", "config.json");
      if (existsSync(legacyConfig)) {
        const parsed = JSON.parse(readFileSync(legacyConfig, "utf8")) as {
          storage?: { sessionDbPath?: unknown };
        };
        const configured = parsed?.storage?.sessionDbPath;
        if (typeof configured === "string" && configured.trim()) {
          return { status: "fallback", reason: "config_override" };
        }
      }
    } else {
      const parsed = JSON.parse(readFileSync(userConfig, "utf8")) as {
        storage?: { sessionDbPath?: unknown };
      };
      const configured = parsed?.storage?.sessionDbPath;
      if (typeof configured === "string" && configured.trim()) {
        return { status: "fallback", reason: "config_override" };
      }
    }
    const dataBaseDir = env.ZCODE_DATA_BASE_DIR?.trim() || home;
    const dbPath = join(dataBaseDir, ...manifest.defaultDbRelativePath.split("/").filter(Boolean));
    if (!existsSync(dbPath)) return { status: "fallback", reason: "db_missing" };
    if (!statSync(dbPath).isFile()) return { status: "fallback", reason: "db_not_file" };
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA busy_timeout = 2000");
      db.exec("PRAGMA query_only = ON");
      const journalRow = db.prepare("PRAGMA journal_mode").get() as
        | Record<string, unknown>
        | undefined;
      const journal = journalRow ? String(Object.values(journalRow)[0] ?? "") : "";
      if (journal.toLowerCase() !== "wal") return { status: "fallback", reason: "journal_mode" };
      const tableRow = db
        .prepare(
          "SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'schema_migration'",
        )
        .get() as Record<string, unknown> | undefined;
      const tableCount = tableRow ? Number(Object.values(tableRow)[0] ?? 0) : 0;
      if (tableCount === 0) return { status: "fallback", reason: "missing_journal" };
      const statement = db.prepare("SELECT checksum FROM schema_migration WHERE id = ?");
      for (const migration of manifest.migrations) {
        const row = statement.get(migration.id) as Record<string, unknown> | undefined;
        if (!row) return { status: "fallback", reason: `pending_migration:${migration.id}` };
        if (String(Object.values(row)[0]) !== migration.checksum) {
          return { status: "fallback", reason: `checksum_mismatch:${migration.id}` };
        }
        for (const previous of migration.previousIds ?? []) {
          const alias = statement.get(previous) as Record<string, unknown> | undefined;
          if (alias && String(Object.values(alias)[0]) !== migration.checksum) {
            return { status: "fallback", reason: `checksum_mismatch:${previous}` };
          }
        }
      }
      return { status: "ready", path: dbPath };
    } finally {
      db.close();
    }
  } catch (error) {
    return { status: "fallback", reason: error instanceof Error ? error.message : String(error) };
  }
}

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

  // 路线 0 快速路径：数据库已完整迁移时在 Host 进程内只读校验（node:sqlite），不再启动整包 Agent Worker
  // 或 Rust 边车子进程。缺库、待迁移、校验和不符、非 WAL、配置覆盖或任何异常都回退到原 Worker；
  // ZCODE_STORAGE_PREP_FASTPATH=0 保持 legacy，ZCODE_STORAGE_PREP_INPROCESS=0 回退旧 Rust 边车。
  const fastpathEnabled = workerEnv.ZCODE_STORAGE_PREP_FASTPATH !== "0";
  const probe = fastpathEnabled
    ? workerEnv.ZCODE_STORAGE_PREP_INPROCESS === "0"
      ? await (async () => {
          const sidecar = resolveStoragePrepSidecar(workerEnv);
          if (!sidecar) return { status: "fallback" } as const;
          if (workerEnv.ZCODE_STORAGE_PREP_SUPERVISOR === "1") {
            const kernel = resolveKernelShadowBinary(workerEnv);
            if (kernel) {
              const supervised = await probeStoragePrepSupervised(kernel, sidecar, {
                cwd,
                env: workerEnv,
              });
              if (supervised.status === "ready") return supervised;
            }
          }
          return probeStoragePrepSidecar(sidecar, { cwd, env: workerEnv });
        })()
      : probeSessionStorageInProcess(workerEnv)
    : ({ status: "fallback" } as const);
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

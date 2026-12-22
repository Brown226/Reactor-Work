import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { setDataBaseDir } from "../src/paths.js";
import { initializeLegacyTaskIdentity } from "../src/project-storage/legacy-tasks.js";
import { ProjectRepository } from "../src/project-storage/project-repository.js";
import { TaskIndexRepo } from "../src/session/taskIndexRepo.js";
import { createZCodeTaskServiceAdapter } from "../src/zcode-agent/zcodeTaskServiceAdapter.js";

const { DatabaseSync: Database } = createRequire(import.meta.url)(
  "node:sqlite",
) as typeof import("node:sqlite");

function createMinimalProjectDb(path: string): DatabaseSync {
  const db = new Database(path);
  db.exec(`
    CREATE TABLE hosts (host_id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'local', position INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE tasks (
      workspace_key TEXT NOT NULL, workspace_path TEXT NOT NULL, workspace_identity TEXT,
      task_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', task_status TEXT, provider TEXT,
      mode TEXT NOT NULL DEFAULT 'build', model TEXT, migration_source TEXT, forked_from_task_id TEXT,
      created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0,
      unread_at INTEGER, last_unread_at INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0, title_overridden INTEGER NOT NULL DEFAULT 0,
      meta_json TEXT NOT NULL DEFAULT '{}', searchable_text TEXT NOT NULL DEFAULT '',
      cron_automation_id TEXT, off_peak_task_id TEXT, host_id TEXT, root_path TEXT,
      project_id TEXT, execution_directories TEXT, sort_order INTEGER, cli_title TEXT,
      handoff_pending INTEGER NOT NULL DEFAULT 0, cli_title_source TEXT,
      cli_created_at INTEGER, cli_updated_at INTEGER, cli_last_outcome TEXT, cli_deleted INTEGER,
      worktree_root TEXT,
      PRIMARY KEY (workspace_key, task_id)
    );
    CREATE TABLE session_creation_commands (
      workspace_key TEXT NOT NULL, client_id TEXT NOT NULL, command_id TEXT NOT NULL,
      session_id TEXT NOT NULL, PRIMARY KEY (workspace_key, client_id, command_id)
    );
  `);
  return db;
}

test("空壳预留释放：旧初始化把 created_at=0 写成 cli_created_at=0 后，仍能释放且不误删真实会话", () => {
  const db = createMinimalProjectDb(":memory:");
  try {
    db.exec(`
      INSERT INTO hosts(host_id, kind, position) VALUES ('local', 'local', 0);
      INSERT INTO tasks(workspace_key,workspace_path,task_id,created_at,updated_at,cli_created_at)
        VALUES ('/w','/w','sess_real',100,120,100);
      INSERT INTO tasks(workspace_key,workspace_path,task_id,created_at,updated_at,host_id,cli_created_at,meta_json)
        VALUES ('/w','/w','sess_ghost',0,0,NULL,0,'{}');
      INSERT INTO session_creation_commands(workspace_key,client_id,command_id,session_id)
        VALUES ('/w','c','cmd-ghost','sess_ghost');
    `);
    initializeLegacyTaskIdentity(db, false, "local");
    const after = db
      .prepare("SELECT host_id, cli_created_at FROM tasks WHERE task_id='sess_ghost'")
      .get() as { host_id: string; cli_created_at: number | null };
    assert.equal(after.host_id, "local");
    assert.equal(after.cli_created_at, null, "created_at=0 的纯预留行不应回填 cli_created_at");

    // 模拟老版本已经把 cli_created_at 写成 0 的存量行
    db.exec("UPDATE tasks SET cli_created_at=0, cli_updated_at=0 WHERE task_id='sess_ghost'");
    const repo = new ProjectRepository(db);
    const released = repo.releaseReservedTask({
      task: { workspacePath: "/w", taskId: "sess_ghost" },
    });
    assert.equal(released, "released");
    assert.equal(db.prepare("SELECT 1 FROM tasks WHERE task_id='sess_ghost'").get(), undefined);
    assert.equal(
      db
        .prepare("SELECT 1 FROM session_creation_commands WHERE session_id='sess_ghost'")
        .get(),
      undefined,
    );

    // 有真实 CLI 事实的行不能被误删
    const kept = repo.releaseReservedTask({
      task: { workspacePath: "/w", taskId: "sess_real" },
    });
    assert.equal(kept, "kept");
    assert.ok(db.prepare("SELECT 1 FROM tasks WHERE task_id='sess_real'").get());
  } finally {
    db.close();
  }
});

function buildAdapterWithDb(dir: string, taskIndexRepo: TaskIndexRepo, syncerCalls: string[]) {
  type Options = Parameters<typeof createZCodeTaskServiceAdapter>[0];
  const disposable = () => ({ dispose() {} });
  return createZCodeTaskServiceAdapter({
    taskIndexRepo,
    zcodeAgentService: {
      async resumeSession() {
        throw new Error("Session not found: requested session is missing in CLI db");
      },
      disposeAll() {},
    } as unknown as Options["zcodeAgentService"],
    taskIndexSyncer: {
      onSessionTerminalEvent: disposable,
      onSessionReadyEvent: disposable,
      emitWorkspaceTaskListChanged: (_target: unknown, _meta: unknown, reason: string) => {
        syncerCalls.push(reason);
      },
      disposeAll() {},
    } as unknown as Options["taskIndexSyncer"],
  });
}

test("打开任务报 Session not found：纯预留行删除、有内容任务自动归档，并广播列表变更", async () => {
  const dir = await mkdtemp(join(tmpdir(), "missing-session-cleanup-"));
  setDataBaseDir(dir);
  const taskIndexRepo = new TaskIndexRepo(join(dir, "tasks.sqlite"));
  const syncerCalls: string[] = [];
  const service = buildAdapterWithDb(dir, taskIndexRepo, syncerCalls);
  try {
    const workspace = join(dir, "proj");
    // 纯预留行：空 meta、无标题、无 CLI 时间
    const db = await taskIndexRepo.getOrganizationDatabase();
    const meta = {
      taskId: "sess_missing_titled",
      traceId: "zcode-sess_missing_titled",
      title: "Old title",
      workspacePath: workspace,
      createdAt: 10,
      updatedAt: 20,
      mode: "build",
      provider: "glm",
    };
    db.exec(`
      INSERT INTO tasks(workspace_key,workspace_path,task_id,title,created_at,updated_at,cli_title,cli_created_at,provider,meta_json,host_id)
        VALUES ('${workspace}','${workspace}','sess_missing_titled','Old title',10,20,'Old title',10,'glm','${JSON.stringify(meta).replaceAll("'", "''")}','local');
      INSERT INTO tasks(workspace_key,workspace_path,task_id,created_at,updated_at,meta_json,host_id)
        VALUES ('${workspace}','${workspace}','sess_missing_ghost',0,0,'{}',NULL);
    `);
    // 走真实的启动初始化：旧的 initializeLegacyTaskIdentity 会把 created_at=0 写成 cli_created_at=0，
    // 导致后续 releaseReservedTask 误判为已有 CLI 事实。修复后这里必须保持 NULL。
    await taskIndexRepo.ensureReady();
    const initializedGhost = db
      .prepare("SELECT cli_created_at FROM tasks WHERE task_id='sess_missing_ghost'")
      .get() as { cli_created_at: number | null };
    assert.equal(initializedGhost.cli_created_at, null);

    await assert.rejects(
      service.resumeTask({ workspacePath: workspace, taskId: "sess_missing_ghost" } as never),
      /Session not found/,
    );
    const afterGhost = db
      .prepare("SELECT 1 AS present FROM tasks WHERE task_id='sess_missing_ghost'")
      .get();
    assert.equal(afterGhost, undefined, "纯预留行应从任务索引删除");
    assert.ok(syncerCalls.includes("task_deleted"));

    await assert.rejects(
      service.resumeTask({ workspacePath: workspace, taskId: "sess_missing_titled" } as never),
      /Session not found/,
    );
    const archivedRow = db
      .prepare("SELECT archived FROM tasks WHERE task_id='sess_missing_titled'")
      .get() as { archived: number };
    assert.equal(archivedRow.archived, 1, "有标题/内容的任务只归档，不物理删除");
    assert.ok(syncerCalls.includes("task_archived"));
  } finally {
    service.disposeAll();
    taskIndexRepo.close();
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  }
});

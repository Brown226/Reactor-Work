import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { ProjectRepository } from "../src/project-storage/project-repository.js";

const { DatabaseSync: Database } = createRequire(import.meta.url)(
  "node:sqlite",
) as typeof import("node:sqlite");

function createDb(): DatabaseSync {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE hosts (host_id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'local', position INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE projects (
      project_id TEXT PRIMARY KEY, host_id TEXT NOT NULL DEFAULT 'local', name TEXT NOT NULL DEFAULT '',
      name_overridden INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE project_roots (
      project_id TEXT NOT NULL, root_path TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
      is_primary INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (project_id, root_path)
    );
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

test("草稿残留不存在 projectId 时 reserveCreatedTask 降级 project_id=NULL 不抛 project.not-found", () => {
  const db = createDb();
  try {
    const repo = new ProjectRepository(db);
    const result = repo.reserveCreatedTask({
      task: { taskId: "sess_draft_orphan", workspacePath: "F:\\工作\\Reactor Work更新" },
      projectId: "f2b2dd86-missing-project",
      creationCommand: { clientId: "c1", commandId: "cmd-1" },
    });
    assert.equal(result.projectId, null);
    const row = db
      .prepare("SELECT project_id, root_path FROM tasks WHERE task_id = ?")
      .get("sess_draft_orphan") as { project_id: string | null; root_path: string };
    assert.equal(row.project_id, null);
    assert.equal(row.root_path, "F:\\工作\\Reactor Work更新");
    // 同一创建命令幂等重放也不抛错。
    const replay = repo.reserveCreatedTask({
      task: { workspacePath: "F:\\工作\\Reactor Work更新" },
      projectId: "f2b2dd86-missing-project",
      creationCommand: { clientId: "c1", commandId: "cmd-1" },
    });
    assert.equal(replay.taskId, "sess_draft_orphan");
  } finally {
    db.close();
  }
});

test("软删 projectId 降级为 NULL，存在且归属正常的 projectId 保持项目语义", () => {
  const db = createDb();
  try {
    db.prepare(
      "INSERT INTO projects(project_id,host_id,name,deleted) VALUES ('p-del','local','old',1)",
    ).run();
    db.prepare(
      "INSERT INTO projects(project_id,host_id,name,deleted) VALUES ('p-ok','local','ok',0)",
    ).run();
    db.prepare(
      "INSERT INTO project_roots(project_id,root_path,position,is_primary) VALUES ('p-ok','F:\\proj',0,1)",
    ).run();
    const repo = new ProjectRepository(db);
    const softDeleted = repo.reserveCreatedTask({
      task: { taskId: "sess_soft_del", workspacePath: "F:\\proj" },
      projectId: "p-del",
    });
    assert.equal(softDeleted.projectId, null);

    const normal = repo.reserveCreatedTask({
      task: { taskId: "sess_normal_proj", workspacePath: "F:\\proj" },
      projectId: "p-ok",
    });
    assert.equal(normal.projectId, "p-ok");
  } finally {
    db.close();
  }
});

test("跨 scope 合并进来的孤儿 project_id 在 resolveSessionDirectories 中不抛错", () => {
  const db = createDb();
  try {
    db.prepare(
      `INSERT INTO tasks(workspace_key,workspace_path,task_id,host_id,root_path,project_id,handoff_pending)
       VALUES ('D:/old','D:/old','sess_merged_old','local','D:/old','uuid-from-other-scope',0)`,
    ).run();
    const repo = new ProjectRepository(db);
    const dirs = repo.resolveSessionDirectories({
      taskId: "sess_merged_old",
      workspacePath: "D:/old",
    });
    assert.equal(dirs.projectId, null);
    assert.equal(dirs.workspacePath, "D:/old");
  } finally {
    db.close();
  }
});

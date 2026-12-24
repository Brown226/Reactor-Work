import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { DatabaseSync } from "node:sqlite";
import { zcodeTaskMetaSchema, ZCODE_DATA_SCOPE_ENV_KEY } from "@zcode/shared";
import {
  getConversationWorkspaceDir,
  resetZCodeDataScopeCache,
  setDataBaseDir,
} from "../src/paths.js";
import {
  runUpgradeRepairForCurrentScope,
  UPGRADE_REPAIR_REVISION,
  UpgradeRepairError,
} from "../src/userDataScope.js";

const { DatabaseSync: Database } = createRequire(import.meta.url)(
  "node:sqlite",
) as typeof import("node:sqlite");
const previousScopeEnv = process.env[ZCODE_DATA_SCOPE_ENV_KEY];

const TASKS_SCHEMA = `
  CREATE TABLE tasks (
    workspace_key TEXT NOT NULL,
    workspace_path TEXT NOT NULL,
    workspace_identity TEXT,
    task_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    task_status TEXT,
    provider TEXT,
    mode TEXT NOT NULL DEFAULT 'build',
    model TEXT,
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0,
    title_overridden INTEGER NOT NULL DEFAULT 0,
    meta_json TEXT NOT NULL DEFAULT '{}',
    searchable_text TEXT NOT NULL DEFAULT '',
    cli_title TEXT,
    cli_created_at INTEGER,
    cli_updated_at INTEGER,
    cli_deleted INTEGER,
    PRIMARY KEY (workspace_key, task_id)
  )
`;
const LEGACY_TASKS_SCHEMA = `
  CREATE TABLE tasks (
    workspace_key TEXT NOT NULL,
    workspace_path TEXT NOT NULL,
    task_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    provider TEXT,
    mode TEXT NOT NULL DEFAULT 'build',
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0,
    meta_json TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (workspace_key, task_id)
  )
`;
const SESSION_SCHEMA_OLD = `
  CREATE TABLE session (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, workspace_id TEXT, parent_id TEXT,
    slug TEXT NOT NULL, directory TEXT NOT NULL, title TEXT NOT NULL, version TEXT NOT NULL,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER,
    task_type TEXT NOT NULL DEFAULT 'interactive', title_source TEXT NOT NULL DEFAULT 'first_input',
    trace_id TEXT
  );
  CREATE TABLE message (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL, data TEXT NOT NULL
  );
  CREATE TABLE part (
    id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
  );
  CREATE TABLE session_entry (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL
  );
  CREATE TABLE session_input (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL, delivery TEXT NOT NULL,
    payload TEXT NOT NULL, status TEXT NOT NULL, time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL
  );
`;
const SESSION_SCHEMA_NEW = `${SESSION_SCHEMA_OLD.replace(
  "trace_id TEXT\n  );",
  "trace_id TEXT, time_deleted INTEGER\n  );",
)}`;

function openDb(path: string): DatabaseSync {
  return new Database(path);
}

function run(db: DatabaseSync, sql: string, ...params: Array<string | number | null>): void {
  db.prepare(sql).run(...params);
}

function createTasksDb(
  path: string,
  schema: string,
  rows: Array<{
    workspaceKey?: string;
    taskId: string;
    title?: string;
    provider?: string | null;
    archived?: number;
    pinned?: number;
    created?: number;
    updated?: number;
    meta?: string;
    legacy?: boolean;
  }>,
): void {
  const db = openDb(path);
  try {
    db.exec(schema);
    for (const row of rows) {
      const workspaceKey = row.workspaceKey ?? join(path, "..");
      if (schema === LEGACY_TASKS_SCHEMA) {
        run(
          db,
          `INSERT INTO tasks(workspace_key,workspace_path,task_id,title,provider,mode,created_at,updated_at,archived,deleted,meta_json)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
          workspaceKey,
          workspaceKey,
          row.taskId,
          row.title ?? "",
          row.provider === undefined ? "glm" : row.provider,
          "build",
          row.created ?? 0,
          row.updated ?? 0,
          row.archived ?? 0,
          0,
          row.meta ?? "{}",
        );
      } else {
        const hasLegacyColumns = (row.meta ?? "{}") !== "{}";
        run(
          db,
          `INSERT INTO tasks(workspace_key,workspace_path,task_id,title,provider,mode,created_at,updated_at,archived,deleted,meta_json,cli_title,cli_created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          workspaceKey,
          workspaceKey,
          row.taskId,
          row.title ?? "",
          row.provider === undefined ? "glm" : row.provider,
          "build",
          row.created ?? 0,
          row.updated ?? 0,
          row.archived ?? 0,
          0,
          row.meta ?? "{}",
          hasLegacyColumns ? (row.title ?? null) : null,
          hasLegacyColumns ? (row.created ?? null) : null,
        );
      }
    }
    if (schema === TASKS_SCHEMA) {
      db.exec(
        "CREATE TABLE session_creation_commands (workspace_key TEXT, client_id TEXT, command_id TEXT, session_id TEXT)",
      );
    }
  } finally {
    db.close();
  }
}

function createSessionDb(
  path: string,
  schema: string,
  sessions: Array<{
    id: string;
    directory: string;
    title: string;
    created: number;
    updated: number;
    parentId?: string | null;
    taskType?: string;
    timeDeleted?: number | null;
    archived?: number | null;
    messageCount?: number;
    entryCount?: number;
  }>,
): void {
  const db = openDb(path);
  try {
    db.exec(schema);
    for (const session of sessions) {
      const columns = [
        "id",
        "project_id",
        "workspace_id",
        "parent_id",
        "slug",
        "directory",
        "title",
        "version",
        "time_created",
        "time_updated",
        "time_archived",
        "task_type",
        "title_source",
        "trace_id",
      ];
      const values: Array<string | number | null> = [
        session.id,
        `proj_${session.id}`,
        "hash",
        session.parentId ?? null,
        session.id,
        session.directory,
        session.title,
        "0.14.5",
        session.created,
        session.updated,
        session.archived ?? null,
        session.taskType ?? "interactive",
        "first_input",
        `trace_${session.id}`,
      ];
      if (schema === SESSION_SCHEMA_NEW) {
        columns.push("time_deleted");
        values.push(session.timeDeleted ?? null);
      }
      run(
        db,
        `INSERT INTO session(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`,
        ...values,
      );
      for (let i = 0; i < (session.messageCount ?? 0); i += 1) {
        const messageId = `msg_${session.id}_${i}`;
        run(
          db,
          "INSERT INTO message(id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?)",
          messageId,
          session.id,
          session.created + i,
          session.created + i,
          JSON.stringify({
            role: i % 2 === 0 ? "user" : "assistant",
            content: `${session.id}-message-${i}`,
          }),
        );
        run(
          db,
          "INSERT INTO part(id,message_id,session_id,time_created,time_updated,data) VALUES(?,?,?,?,?,?)",
          `part_${messageId}`,
          messageId,
          session.id,
          session.created + i,
          session.created + i,
          JSON.stringify({ type: "text", text: `${session.id}-part-${i}` }),
        );
      }
      for (let i = 0; i < (session.entryCount ?? 0); i += 1) {
        run(
          db,
          "INSERT INTO session_entry(id,session_id,type,time_created,time_updated,data) VALUES(?,?,?,?,?,?)",
          `entry_${session.id}_${i}`,
          session.id,
          "runtime/model_selection",
          session.created + i,
          session.created + i,
          "{}",
        );
      }
    }
  } finally {
    db.close();
  }
}

async function seedUpgradeFixture(baseDir: string): Promise<{
  homeDir: string;
  scopeRoot: string;
}> {
  const homeDir = join(baseDir, "home", "tiankd");
  const dataRoot = join(baseDir, ".reactor");
  const scopeRoot = join(dataRoot, "users", "uid-current");
  const globalRoot = dataRoot;
  const legacyUserRoot = join(dataRoot, "users", "tiankd");
  const foreignRoot = join(dataRoot, "users", "other");
  for (const dir of [
    join(scopeRoot, "v2"),
    join(scopeRoot, "cli", "db"),
    join(globalRoot, "v2"),
    join(globalRoot, "cli", "db"),
    join(legacyUserRoot, "v2"),
    join(legacyUserRoot, "cli", "db"),
    join(foreignRoot, "v2"),
    join(foreignRoot, "cli", "db"),
    join(dataRoot, "cli"),
    join(dataRoot, "v2"),
    join(homeDir, "projA"),
    join(homeDir, "projB"),
  ]) {
    await mkdir(dir, { recursive: true });
  }
  await writeFile(
    join(dataRoot, "data-scope.json"),
    JSON.stringify({ scope: "uid-current", uid: "uid-current" }),
    "utf8",
  );

  const scopeTasks = join(scopeRoot, "v2", "tasks-index.sqlite");
  createTasksDb(scopeTasks, TASKS_SCHEMA, [
    {
      workspaceKey: join(homeDir, "projA"),
      taskId: "sess_existing",
      title: "Existing task",
      created: 1,
      updated: 2,
      meta: JSON.stringify({ taskId: "sess_existing", title: "Existing task" }),
    },
    { workspaceKey: join(homeDir, "projA"), taskId: "sess_ghost_new", meta: "{}" },
    {
      workspaceKey: join(homeDir, "projA"),
      taskId: "sess_snapshot",
      title: "From snapshot",
      created: 10,
      updated: 11,
      meta: JSON.stringify({ taskId: "sess_snapshot", title: "From snapshot" }),
    },
    {
      workspaceKey: join(homeDir, "projA"),
      taskId: "sess_unrecoverable",
      title: "Unrecoverable old task",
      created: 10,
      updated: 11,
      meta: JSON.stringify({ taskId: "sess_unrecoverable" }),
    },
    {
      workspaceKey: join(homeDir, "projA"),
      taskId: "sess_legacy_id",
      title: "Legacy id task",
      created: 5,
      updated: 6,
      meta: JSON.stringify({ taskId: "sess_real_target" }),
    },
  ]);
  const scopeTasksDb = openDb(scopeTasks);
  try {
    run(
      scopeTasksDb,
      "INSERT INTO session_creation_commands VALUES(?,?,?,?)",
      join(homeDir, "projA"),
      "c",
      "cmd-ghost",
      "sess_ghost_new",
    );
    // 真机启动准备会把空壳行的 cli_created_at/cli_title 规范化成 0/''，迁移仍必须识别并清理。
    run(
      scopeTasksDb,
      "UPDATE tasks SET cli_title = '', cli_created_at = 0, cli_updated_at = 0 WHERE task_id = ?",
      "sess_ghost_new",
    );
  } finally {
    scopeTasksDb.close();
  }

  createSessionDb(join(scopeRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
    {
      id: "sess_existing",
      directory: join(homeDir, "projA"),
      title: "Existing task",
      created: 1,
      updated: 2,
      messageCount: 2,
      entryCount: 1,
    },
  ]);

  createTasksDb(join(globalRoot, "v2", "tasks-index.sqlite"), TASKS_SCHEMA, [
    { workspaceKey: join(homeDir, "projA"), taskId: "sess_global_ghost", meta: "{}" },
    {
      workspaceKey: join(homeDir, "projA"),
      taskId: "sess_global_real",
      title: "Global real task",
      created: 20,
      updated: 21,
      // 旧作用域合并进来的真实行只有部分 meta（缺 traceId），迁移后必须通过 schema 校验。
      meta: JSON.stringify({ taskId: "sess_global_real", title: "Global real task" }),
    },
  ]);
  createSessionDb(join(globalRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_NEW, [
    {
      id: "sess_global_real",
      directory: join(homeDir, "projA"),
      title: "Global real task",
      created: 20,
      updated: 21,
      messageCount: 2,
      entryCount: 1,
    },
    {
      id: "sess_real_target",
      directory: join(homeDir, "projA"),
      title: "Recovered acp target",
      created: 5,
      updated: 6,
      messageCount: 1,
    },
    {
      id: "sess_global_deleted",
      directory: join(homeDir, "projA"),
      title: "Deleted session",
      created: 22,
      updated: 23,
      timeDeleted: 99,
      messageCount: 1,
    },
  ]);

  createTasksDb(join(legacyUserRoot, "v2", "tasks-index.sqlite"), LEGACY_TASKS_SCHEMA, [
    {
      workspaceKey: join(homeDir, "projB"),
      taskId: "sess_legacy_owned",
      title: "Owned legacy task",
      created: 30,
      updated: 31,
      meta: JSON.stringify({ taskId: "sess_legacy_owned", title: "Owned legacy task" }),
    },
    {
      workspaceKey: join(homeDir, "projB"),
      taskId: "sess_legacy_archived",
      title: "Legacy archived",
      archived: 1,
      created: 40,
      updated: 41,
      meta: JSON.stringify({ taskId: "sess_legacy_archived" }),
    },
  ]);
  createSessionDb(join(legacyUserRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
    {
      id: "sess_legacy_owned",
      directory: join(homeDir, "projB"),
      title: "Owned legacy task",
      created: 30,
      updated: 31,
      messageCount: 2,
      entryCount: 1,
    },
    {
      id: "sess_legacy_archived",
      directory: join(homeDir, "projB"),
      title: "Legacy archived",
      created: 40,
      updated: 41,
      archived: 1,
    },
  ]);

  const foreignHome = join(baseDir, "home", "other-user");
  createTasksDb(join(foreignRoot, "v2", "tasks-index.sqlite"), TASKS_SCHEMA, [
    {
      workspaceKey: join(foreignHome, "proj"),
      taskId: "sess_foreign",
      title: "Foreign task",
      created: 1,
      updated: 2,
      meta: JSON.stringify({ taskId: "sess_foreign" }),
    },
  ]);
  createSessionDb(join(foreignRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
    {
      id: "sess_foreign",
      directory: join(foreignHome, "proj"),
      title: "Foreign task",
      created: 1,
      updated: 2,
      messageCount: 1,
    },
  ]);

  await mkdir(join(baseDir, ".zcode", "v2", "sessions", "hash"), { recursive: true });
  await writeFile(
    join(baseDir, ".zcode", "v2", "sessions", "hash", "sess_snapshot.json"),
    JSON.stringify({
      meta: {
        taskId: "sess_snapshot",
        title: "Snapshot restored",
        workspacePath: join(homeDir, "projA"),
        createdAt: 10,
        updatedAt: 11,
      },
      messages: [
        { role: "user", content: "snapshot hello", timestamp: 10 },
        { role: "assistant", content: "snapshot reply", timestamp: 11 },
      ],
    }),
    "utf8",
  );
  await writeFile(
    join(dataRoot, "v2", "setting.json"),
    JSON.stringify({
      locale: "zh-CN",
      desktopControlEngine: "deskdive",
      lastActiveWorkspace: {
        kind: "local",
        workspacePath: join(dataRoot, "workspace", "draft-old"),
        workspacePurpose: "conversation",
      },
      lastWorkspaceSession: [
        {
          kind: "local",
          workspacePath: join(dataRoot, "workspace", "draft-old"),
          workspacePurpose: "conversation",
        },
        { kind: "local", workspacePath: join(homeDir, "projA"), workspacePurpose: "project" },
      ],
      lastActiveTabIndex: 1,
    }),
    "utf8",
  );
  await writeFile(
    join(dataRoot, "cli", "config.json"),
    JSON.stringify({
      plugins: {
        enabledPlugins: { "computer-use@zcode-plugins-official": true, "keep@marketplace": true },
        suppressedBuiltins: ["computer-use", "other-builtin"],
      },
      ui: { locale: "zh-CN" },
    }),
    "utf8",
  );
  await mkdir(join(dataRoot, "marketplaces", "zcode-plugins-official", "computer-use"), {
    recursive: true,
  });
  await writeFile(
    join(dataRoot, "marketplaces", "zcode-plugins-official", "computer-use", "marker.txt"),
    "old",
    "utf8",
  );
  return { homeDir, scopeRoot };
}

test("升级迁移：合并旧作用域和全局会话/任务、恢复快照、归档损坏任务、清理 draft/插件状态且幂等", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "upgrade-repair-full-"));
  try {
    setDataBaseDir(baseDir);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "uid-current";
    resetZCodeDataScopeCache();
    const { homeDir, scopeRoot } = await seedUpgradeFixture(baseDir);
    const options = {
      osUsername: "tiankd",
      homeDir,
      computerControlIncluded: false,
      throwOnError: true,
    };

    const report = runUpgradeRepairForCurrentScope(options);
    assert.equal(report.applied, true);
    assert.equal(report.revision, UPGRADE_REPAIR_REVISION);
    assert.deepEqual(report.mergedLegacyScopes.sort(), ["global", "users/tiankd"]);
    assert.equal(report.restoredSnapshotTasks, 1);
    assert.ok(report.deletedGhostTasks >= 2);
    assert.equal(report.archivedDanglingTasks, 1);
    assert.equal(report.rewroteSettings, true);
    assert.equal(report.cleanedPluginState, true);
    assert.ok(report.backupDir && existsSync(join(report.backupDir, "tasks-index.sqlite")));
    assert.ok(existsSync(join(report.backupDir, "setting.json")));
    assert.ok(existsSync(join(report.backupDir, "session-db", "db.sqlite")));
    assert.ok(existsSync(join(scopeRoot, "v2", "upgrade-repair.json")));

    const sessionDb = openDb(join(scopeRoot, "cli", "db", "db.sqlite"));
    try {
      const ids = new Set(
        (sessionDb.prepare("SELECT id FROM session").all() as Array<{ id: string }>).map(
          (row) => row.id,
        ),
      );
      for (const expected of [
        "sess_existing",
        "sess_global_real",
        "sess_real_target",
        "sess_legacy_owned",
        "sess_legacy_archived",
        "sess_snapshot",
      ]) {
        assert.ok(ids.has(expected), `缺少迁移后的会话 ${expected}`);
      }
      assert.equal(ids.has("sess_foreign"), false, "不能合并其他用户作用域的数据");
      assert.equal(ids.has("sess_global_deleted"), false, "不能复活源库中已逻辑删除的会话");
      const snapshotMessage = sessionDb
        .prepare("SELECT data FROM message WHERE session_id = ? ORDER BY time_created LIMIT 1")
        .get("sess_snapshot") as { data?: string } | undefined;
      assert.match(snapshotMessage?.data ?? "", /snapshot hello/);
      assert.ok(
        sessionDb.prepare("SELECT 1 FROM part WHERE session_id = ? LIMIT 1").get("sess_snapshot"),
      );
      const legacyMessages = sessionDb
        .prepare("SELECT count(*) AS count FROM message WHERE session_id = ?")
        .get("sess_legacy_owned") as { count: number };
      assert.equal(Number(legacyMessages.count), 2);
      assert.ok(
        sessionDb
          .prepare("SELECT 1 FROM session_entry WHERE session_id = ? LIMIT 1")
          .get("sess_legacy_owned"),
      );
    } finally {
      sessionDb.close();
    }

    const tasksDb = openDb(join(scopeRoot, "v2", "tasks-index.sqlite"));
    try {
      const rows = tasksDb.prepare("SELECT * FROM tasks").all() as Array<Record<string, unknown>>;
      const byId = new Map(rows.map((row) => [String(row.task_id), row]));
      assert.equal(byId.has("sess_ghost_new"), false);
      assert.equal(byId.has("sess_global_ghost"), false);
      assert.equal(byId.has("sess_foreign"), false);
      assert.equal(byId.has("sess_legacy_id"), false, "legacy task id 应改指向真实 acp session");
      assert.equal(Number(byId.get("sess_unrecoverable")?.archived), 1);
      assert.equal(Number(byId.get("sess_legacy_archived")?.archived), 1);
      for (const expected of [
        "sess_existing",
        "sess_global_real",
        "sess_real_target",
        "sess_legacy_owned",
        "sess_snapshot",
      ]) {
        const row = byId.get(expected);
        assert.ok(row, `缺少任务 ${expected}`);
        assert.equal(Number(row.archived), 0, `${expected} 应保持可见`);
        assert.equal(row.provider, "glm");
        const meta = JSON.parse(String(row.meta_json ?? "{}")) as { taskId?: string };
        assert.equal(meta.taskId, expected);
        if (expected !== "sess_existing") {
          assert.ok(String(row.cli_title ?? "").trim().length > 0);
          assert.ok(Number(row.cli_created_at) > 0);
        }
      }
      for (const row of rows) {
        const parsed = zcodeTaskMetaSchema.safeParse(JSON.parse(String(row.meta_json ?? "{}")));
        assert.equal(parsed.success, true, `meta_json 不合法: ${String(row.task_id)}`);
        if (parsed.success) {
          assert.equal(parsed.data.taskId, row.task_id);
          assert.equal(parsed.data.provider, "glm");
        }
      }
      const receipts = tasksDb
        .prepare("SELECT session_id FROM session_creation_commands")
        .all() as Array<{ session_id: string }>;
      assert.deepEqual(
        receipts.map((row) => row.session_id),
        [],
      );
    } finally {
      tasksDb.close();
    }

    const settings = JSON.parse(
      await readFile(join(baseDir, ".reactor", "v2", "setting.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(
      (settings.lastActiveWorkspace as { workspacePath?: string }).workspacePath,
      getConversationWorkspaceDir(),
    );
    assert.deepEqual(
      (settings.lastWorkspaceSession as Array<{ workspacePath: string }>).map(
        (entry) => entry.workspacePath,
      ),
      [join(homeDir, "projA")],
    );
    assert.equal(settings.desktopControlEngine, undefined);
    assert.equal(settings.locale, "zh-CN");

    const config = JSON.parse(
      await readFile(join(baseDir, ".reactor", "cli", "config.json"), "utf8"),
    ) as {
      plugins: { enabledPlugins: Record<string, boolean>; suppressedBuiltins: string[] };
      ui: { locale: string };
    };
    assert.deepEqual(config.plugins.enabledPlugins, { "keep@marketplace": true });
    assert.deepEqual(config.plugins.suppressedBuiltins, ["other-builtin"]);
    assert.equal(config.ui.locale, "zh-CN");
    assert.equal(
      existsSync(
        join(baseDir, ".reactor", "marketplaces", "zcode-plugins-official", "computer-use"),
      ),
      false,
    );

    const second = runUpgradeRepairForCurrentScope(options);
    assert.equal(second.applied, false);
    assert.equal(second.mergedSessions, 0);
    assert.equal(second.restoredSnapshotTasks, 0);
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("升级迁移：全新安装无旧数据时不备份、不建库，只写完成标记", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "upgrade-repair-fresh-"));
  try {
    setDataBaseDir(baseDir);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "uid-fresh";
    resetZCodeDataScopeCache();
    const report = runUpgradeRepairForCurrentScope({
      osUsername: "tiankd",
      homeDir: join(baseDir, "home", "tiankd"),
      throwOnError: true,
    });
    assert.equal(report.applied, true);
    assert.equal(report.backupDir, undefined);
    assert.equal(report.mergedSessions, 0);
    assert.equal(report.warnings.length, 0);
    assert.equal(
      existsSync(join(baseDir, ".reactor", "users", "uid-fresh", "v2", "upgrade-backups")),
      false,
    );
    assert.ok(
      existsSync(join(baseDir, ".reactor", "users", "uid-fresh", "v2", "upgrade-repair.json")),
    );
    assert.equal(
      existsSync(join(baseDir, ".reactor", "users", "uid-fresh", "cli", "db", "db.sqlite")),
      false,
    );
    assert.equal(runUpgradeRepairForCurrentScope().applied, false);
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("升级迁移固化：来源合并按机器只做一次，切 scope 不重并、不合并工作区猜测的 users/user", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "upgrade-repair-freeze-"));
  try {
    setDataBaseDir(baseDir);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "uid-a";
    resetZCodeDataScopeCache();
    const homeDir = join(baseDir, "home", "tiankd");
    const dataRoot = join(baseDir, ".reactor");
    const guessRoot = join(dataRoot, "users", "user");
    await mkdir(join(dataRoot, "v2"), { recursive: true });
    await mkdir(join(dataRoot, "cli", "db"), { recursive: true });
    await mkdir(join(guessRoot, "v2"), { recursive: true });
    await mkdir(join(guessRoot, "cli", "db"), { recursive: true });
    await mkdir(join(homeDir, "proj"), { recursive: true });
    createSessionDb(join(dataRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
      {
        id: "sess_global_once",
        directory: join(homeDir, "proj"),
        title: "Global once",
        created: 10,
        updated: 11,
        messageCount: 1,
      },
    ]);
    createSessionDb(join(guessRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
      {
        id: "sess_user_guess",
        directory: join(homeDir, "proj"),
        title: "Guess scope",
        created: 12,
        updated: 13,
        messageCount: 1,
      },
    ]);

    const reportA = runUpgradeRepairForCurrentScope({
      osUsername: "tiankd",
      homeDir,
      throwOnError: true,
    });
    assert.equal(reportA.applied, true);
    assert.ok(reportA.mergedLegacyScopes.includes("global"));
    assert.ok(!reportA.mergedLegacyScopes.includes("users/user"), "不合并工作区猜测的 users/user");
    const markerPath = join(dataRoot, "v2", "upgrade-source-merge.json");
    assert.equal(JSON.parse(await readFile(markerPath, "utf8")).done, true);

    // 切到另一个登录 UID：不再合并 global，也不把其他目录并进新 scope。
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "uid-b";
    resetZCodeDataScopeCache();
    const reportB = runUpgradeRepairForCurrentScope({
      osUsername: "tiankd",
      homeDir,
      throwOnError: true,
    });
    assert.deepEqual(reportB.mergedLegacyScopes, []);
    assert.equal(reportB.mergedSessions, 0);

    // 已完成当前 revision 的 scope 秒退并补写机器级来源合并标记（机器标记被删时也不触发重并）。
    await rm(markerPath, { force: true });
    const scopeBMarker = join(dataRoot, "users", "uid-b", "v2", "upgrade-repair.json");
    assert.equal(existsSync(scopeBMarker), true);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "uid-b";
    resetZCodeDataScopeCache();
    const reportBAgain = runUpgradeRepairForCurrentScope({
      osUsername: "tiankd",
      homeDir,
      throwOnError: true,
    });
    assert.equal(reportBAgain.applied, false);
    assert.equal(JSON.parse(await readFile(markerPath, "utf8")).done, true);
  } finally {
    setDataBaseDir(null);
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("升级迁移固化：local / 系统用户名旧 scope 不提前冻结，切到企业 UID 仍能一次性找回旧对话", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "upgrade-repair-legacy-scope-"));
  try {
    setDataBaseDir(baseDir);
    const homeDir = join(baseDir, "home", "tiankd");
    const dataRoot = join(baseDir, ".reactor");
    const legacyUserRoot = join(dataRoot, "users", "tiankd");
    for (const dir of [
      join(dataRoot, "v2"),
      join(dataRoot, "cli", "db"),
      join(legacyUserRoot, "v2"),
      join(legacyUserRoot, "cli", "db"),
      join(homeDir, "proj"),
    ]) {
      await mkdir(dir, { recursive: true });
    }
    createSessionDb(join(dataRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
      {
        id: "sess_local_old",
        directory: join(homeDir, "proj"),
        title: "Local old",
        created: 10,
        updated: 11,
        messageCount: 1,
      },
    ]);
    createSessionDb(join(legacyUserRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
      {
        id: "sess_username_old",
        directory: join(homeDir, "proj"),
        title: "Username old",
        created: 12,
        updated: 13,
        messageCount: 1,
      },
    ]);
    const markerPath = join(dataRoot, "v2", "upgrade-source-merge.json");

    // 第一次启动仍在 local scope：完成本地修复，但绝不写机器级来源合并标记。
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "local";
    resetZCodeDataScopeCache();
    const localReport = runUpgradeRepairForCurrentScope({
      osUsername: "tiankd",
      homeDir,
      throwOnError: true,
    });
    assert.equal(localReport.applied, true);
    assert.equal(existsSync(markerPath), false, "local scope 不应冻结机器级来源合并");

    // 登录企业账号切到新 UID scope：一次性合并 global 与 users/tiankd，旧对话找回。
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "uid-enterprise";
    resetZCodeDataScopeCache();
    const enterpriseReport = runUpgradeRepairForCurrentScope({
      osUsername: "tiankd",
      homeDir,
      throwOnError: true,
    });
    assert.equal(enterpriseReport.applied, true);
    assert.deepEqual(enterpriseReport.mergedLegacyScopes.sort(), ["global", "users/tiankd"]);
    assert.equal(JSON.parse(await readFile(markerPath, "utf8")).done, true);
    const enterpriseDb = openDb(
      join(dataRoot, "users", "uid-enterprise", "cli", "db", "db.sqlite"),
    );
    try {
      assert.ok(enterpriseDb.prepare("SELECT 1 FROM session WHERE id = ?").get("sess_local_old"));
      assert.ok(
        enterpriseDb.prepare("SELECT 1 FROM session WHERE id = ?").get("sess_username_old"),
      );
    } finally {
      enterpriseDb.close();
    }

    // 再切第二个企业 UID：机器级标记生效，不再跨账号回灌旧数据。
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "uid-second";
    resetZCodeDataScopeCache();
    const secondReport = runUpgradeRepairForCurrentScope({
      osUsername: "tiankd",
      homeDir,
      throwOnError: true,
    });
    assert.deepEqual(secondReport.mergedLegacyScopes, []);
    assert.equal(secondReport.mergedSessions, 0);
    assert.equal(
      existsSync(join(dataRoot, "users", "uid-second", "cli", "db", "db.sqlite")),
      false,
    );
  } finally {
    setDataBaseDir(null);
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("升级迁移：旧用户名作用域在新 UID 作用域无数据时整套迁入，原文件保留", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "upgrade-repair-username-"));
  try {
    setDataBaseDir(baseDir);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "uid-new";
    resetZCodeDataScopeCache();
    const homeDir = join(baseDir, "home", "tiankd");
    const legacyRoot = join(baseDir, ".reactor", "users", "tiankd");
    await mkdir(join(legacyRoot, "v2"), { recursive: true });
    await mkdir(join(legacyRoot, "cli", "db"), { recursive: true });
    await mkdir(join(homeDir, "proj"), { recursive: true });
    createTasksDb(join(legacyRoot, "v2", "tasks-index.sqlite"), LEGACY_TASKS_SCHEMA, [
      {
        workspaceKey: join(homeDir, "proj"),
        taskId: "sess_old_user",
        title: "Old username task",
        created: 50,
        updated: 51,
        meta: JSON.stringify({ taskId: "sess_old_user", title: "Old username task" }),
      },
    ]);
    createSessionDb(join(legacyRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
      {
        id: "sess_old_user",
        directory: join(homeDir, "proj"),
        title: "Old username task",
        created: 50,
        updated: 51,
        messageCount: 2,
      },
    ]);
    const report = runUpgradeRepairForCurrentScope({
      osUsername: "tiankd",
      homeDir,
      throwOnError: true,
    });
    assert.equal(report.applied, true);
    assert.deepEqual(report.mergedLegacyScopes, ["users/tiankd"]);
    const targetSessionDb = join(baseDir, ".reactor", "users", "uid-new", "cli", "db", "db.sqlite");
    const targetTasksDb = join(baseDir, ".reactor", "users", "uid-new", "v2", "tasks-index.sqlite");
    const sdb = openDb(targetSessionDb);
    try {
      assert.ok(sdb.prepare("SELECT 1 FROM session WHERE id = ?").get("sess_old_user"));
      const messageCount = sdb
        .prepare("SELECT count(*) AS count FROM message WHERE session_id = ?")
        .get("sess_old_user") as { count: number };
      assert.equal(Number(messageCount.count), 2);
    } finally {
      sdb.close();
    }
    const tdb = openDb(targetTasksDb);
    try {
      const row = tdb.prepare("SELECT * FROM tasks WHERE task_id = ?").get("sess_old_user") as
        | Record<string, unknown>
        | undefined;
      assert.ok(row);
      assert.equal(Number(row.archived), 0);
      assert.equal(row.provider, "glm");
      assert.equal(JSON.parse(String(row.meta_json)).taskId, "sess_old_user");
    } finally {
      tdb.close();
    }
    // 原作用域数据只读保留，便于回退和人工核对。
    assert.ok(existsSync(join(legacyRoot, "v2", "tasks-index.sqlite")));
    assert.ok(existsSync(join(legacyRoot, "cli", "db", "db.sqlite")));
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("升级迁移：接续 repair-1 只恢复当时被误归档且现在已有真实会话的任务", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "upgrade-repair-previous-"));
  try {
    setDataBaseDir(baseDir);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "uid-prev";
    resetZCodeDataScopeCache();
    const homeDir = join(baseDir, "home", "tiankd");
    const dataRoot = join(baseDir, ".reactor");
    const scopeRoot = join(dataRoot, "users", "uid-prev");
    const appConfigDir = join(scopeRoot, "v2");
    const backupDir = join(appConfigDir, "upgrade-backups", "1.5.6-repair-1");
    for (const dir of [
      appConfigDir,
      join(scopeRoot, "cli", "db"),
      join(dataRoot, "v2"),
      join(dataRoot, "cli", "db"),
      join(backupDir),
      join(homeDir, "proj"),
    ]) {
      await mkdir(dir, { recursive: true });
    }
    const scopeTasksPath = join(appConfigDir, "tasks-index.sqlite");
    const tasks = [
      {
        workspaceKey: join(homeDir, "proj"),
        taskId: "sess_repair1_archived",
        title: "Repair1 archived",
        created: 1,
        updated: 2,
        meta: JSON.stringify({ taskId: "sess_repair1_archived" }),
      },
      {
        workspaceKey: join(homeDir, "proj"),
        taskId: "sess_user_archived",
        title: "User archived",
        created: 3,
        updated: 4,
        archived: 1,
        meta: JSON.stringify({ taskId: "sess_user_archived" }),
      },
    ];
    createTasksDb(scopeTasksPath, TASKS_SCHEMA, [{ ...tasks[0], archived: 1 }, tasks[1]]);
    createTasksDb(join(backupDir, "tasks-index.sqlite"), TASKS_SCHEMA, tasks);
    createSessionDb(join(scopeRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
      {
        id: "sess_existing",
        directory: join(homeDir, "proj"),
        title: "Existing",
        created: 1,
        updated: 2,
      },
    ]);
    createSessionDb(join(dataRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
      {
        id: "sess_repair1_archived",
        directory: join(homeDir, "proj"),
        title: "Repair1 archived",
        created: 1,
        updated: 2,
        messageCount: 1,
      },
      {
        id: "sess_user_archived",
        directory: join(homeDir, "proj"),
        title: "User archived",
        created: 3,
        updated: 4,
      },
    ]);
    await writeFile(
      join(appConfigDir, "upgrade-repair.json"),
      JSON.stringify({ revision: "1.5.6-repair-1", scope: "uid-prev" }),
      "utf8",
    );

    const report = runUpgradeRepairForCurrentScope({
      osUsername: "tiankd",
      homeDir,
      throwOnError: true,
    });
    assert.equal(report.unarchivedRecoveredTasks, 1);
    const db = openDb(scopeTasksPath);
    try {
      const repair1Row = db
        .prepare("SELECT archived FROM tasks WHERE task_id = ?")
        .get("sess_repair1_archived") as { archived: number };
      const userRow = db
        .prepare("SELECT archived FROM tasks WHERE task_id = ?")
        .get("sess_user_archived") as { archived: number };
      assert.equal(Number(repair1Row.archived), 0);
      assert.equal(Number(userRow.archived), 1, "用户原本归档的任务保持归档");
    } finally {
      db.close();
    }
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("升级迁移：旧库损坏时严格失败且不写完成标记，修复后可重试成功", async () => {
  const baseDir = await mkdtemp(join(tmpdir(), "upgrade-repair-retry-"));
  try {
    setDataBaseDir(baseDir);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "uid-retry";
    resetZCodeDataScopeCache();
    const homeDir = join(baseDir, "home", "tiankd");
    const scopeRoot = join(baseDir, ".reactor", "users", "uid-retry");
    const globalRoot = join(baseDir, ".reactor");
    await mkdir(join(scopeRoot, "v2"), { recursive: true });
    await mkdir(join(scopeRoot, "cli", "db"), { recursive: true });
    await mkdir(join(globalRoot, "v2"), { recursive: true });
    await mkdir(join(globalRoot, "cli", "db"), { recursive: true });
    await mkdir(join(homeDir, "proj"), { recursive: true });
    createTasksDb(join(scopeRoot, "v2", "tasks-index.sqlite"), TASKS_SCHEMA, [
      {
        workspaceKey: join(homeDir, "proj"),
        taskId: "sess_target",
        title: "Target task",
        created: 1,
        updated: 2,
        meta: JSON.stringify({ taskId: "sess_target" }),
      },
    ]);
    createSessionDb(join(scopeRoot, "cli", "db", "db.sqlite"), SESSION_SCHEMA_OLD, [
      {
        id: "sess_target",
        directory: join(homeDir, "proj"),
        title: "Target task",
        created: 1,
        updated: 2,
        messageCount: 1,
      },
    ]);
    createTasksDb(join(globalRoot, "v2", "tasks-index.sqlite"), LEGACY_TASKS_SCHEMA, [
      {
        workspaceKey: join(homeDir, "proj"),
        taskId: "sess_recoverable",
        title: "Recoverable",
        created: 10,
        updated: 11,
        meta: JSON.stringify({ taskId: "sess_recoverable" }),
      },
    ]);
    const globalSessionDb = join(globalRoot, "cli", "db", "db.sqlite");
    // 模拟旧库损坏：先放非 SQLite 内容，迁移必须在写完成标记前失败。
    await writeFile(globalSessionDb, "not a sqlite database", "utf8");
    const options = {
      osUsername: "tiankd",
      homeDir,
      throwOnError: true,
    };
    assert.throws(
      () => runUpgradeRepairForCurrentScope(options),
      (error: unknown) => error instanceof UpgradeRepairError,
    );
    assert.equal(existsSync(join(scopeRoot, "v2", "upgrade-repair.json")), false);
    const backupDir = join(scopeRoot, "v2", "upgrade-backups", UPGRADE_REPAIR_REVISION);
    assert.ok(existsSync(join(backupDir, "tasks-index.sqlite")));
    assert.ok(existsSync(join(backupDir, "session-db", "db.sqlite")));
    const originalBackupTasks = openDb(join(backupDir, "tasks-index.sqlite"));
    try {
      const count = originalBackupTasks.prepare("SELECT count(*) AS count FROM tasks").get() as {
        count: number;
      };
      assert.equal(Number(count.count), 1, "失败前备份必须保留原始目标库");
    } finally {
      originalBackupTasks.close();
    }

    // 修复旧库后重试，迁移成功并写完成标记；原备份不被覆盖。
    await rm(globalSessionDb, { force: true });
    createSessionDb(globalSessionDb, SESSION_SCHEMA_OLD, [
      {
        id: "sess_recoverable",
        directory: join(homeDir, "proj"),
        title: "Recoverable",
        created: 10,
        updated: 11,
        messageCount: 2,
      },
    ]);
    const report = runUpgradeRepairForCurrentScope(options);
    assert.equal(report.applied, true);
    assert.equal(report.warnings.length, 0);
    assert.ok(existsSync(join(scopeRoot, "v2", "upgrade-repair.json")));
    const backupAfter = openDb(join(backupDir, "tasks-index.sqlite"));
    try {
      const count = backupAfter.prepare("SELECT count(*) AS count FROM tasks").get() as {
        count: number;
      };
      assert.equal(Number(count.count), 1, "重试不能覆盖首次失败前备份");
    } finally {
      backupAfter.close();
    }
    const targetSessionDb = openDb(join(scopeRoot, "cli", "db", "db.sqlite"));
    try {
      assert.ok(
        targetSessionDb.prepare("SELECT 1 FROM session WHERE id = ?").get("sess_recoverable"),
      );
    } finally {
      targetSessionDb.close();
    }
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(baseDir, { recursive: true, force: true });
  }
});

test("孤儿 project_id 修复：优先映射到同根目录现存项目，无对应项目置 NULL 不抛 project.not-found", async () => {
  const { repairOrphanTaskProjects } = await import("../src/upgrade-repair/index.js");
  const dir = await mkdtemp(join(tmpdir(), "reactor-orphan-project-repair-"));
  const dbPath = join(dir, "tasks-index.sqlite");
  const db = new Database(dbPath);
  try {
    db.exec(`
      CREATE TABLE projects (project_id TEXT PRIMARY KEY, host_id TEXT NOT NULL, deleted INTEGER DEFAULT 0);
      CREATE TABLE project_roots (project_id TEXT NOT NULL, root_path TEXT NOT NULL);
      CREATE TABLE tasks (workspace_key TEXT NOT NULL, task_id TEXT NOT NULL, project_id TEXT, host_id TEXT, workspace_path TEXT NOT NULL, root_path TEXT, PRIMARY KEY(workspace_key, task_id));
    `);
    db.prepare("INSERT INTO projects (project_id, host_id, deleted) VALUES (?, ?, ?)").run(
      "p-new-2027",
      "local",
      0,
    );
    db.prepare("INSERT INTO projects (project_id, host_id, deleted) VALUES (?, ?, ?)").run(
      "p-keep",
      "local",
      0,
    );
    db.prepare("INSERT INTO project_roots (project_id, root_path) VALUES (?, ?)").run(
      "p-new-2027",
      "C:/Users/tiankd/Desktop/2027科研立项",
    );
    const insertTask = db.prepare(
      "INSERT INTO tasks (workspace_key, task_id, project_id, host_id, workspace_path, root_path) VALUES (?, ?, ?, ?, ?, ?)",
    );
    insertTask.run(
      "C:/ws1",
      "t-orphan-map",
      "p-old-orphan",
      "local",
      "C:/Users/tiankd/Desktop/2027科研立项",
      "C:/Users/tiankd/Desktop/2027科研立项",
    );
    insertTask.run("C:/ws2", "t-orphan-null", "p-missing-2", "local", "C:/ws2", "C:/ws2");
    insertTask.run("C:/ws3", "t-valid", "p-keep", "local", "C:/ws3", "C:/ws3");
  } finally {
    db.close();
  }

  assert.equal(repairOrphanTaskProjects(dbPath), 2);
  const check = openDb(dbPath);
  try {
    const mapped = check
      .prepare("SELECT project_id, host_id FROM tasks WHERE task_id='t-orphan-map'")
      .get() as { project_id: string; host_id: string };
    assert.equal(mapped.project_id, "p-new-2027");
    assert.equal(mapped.host_id, "local");
    const nulled = check
      .prepare("SELECT project_id FROM tasks WHERE task_id='t-orphan-null'")
      .get() as { project_id: string | null };
    assert.equal(nulled.project_id, null);
    const kept = check.prepare("SELECT project_id FROM tasks WHERE task_id='t-valid'").get() as {
      project_id: string;
    };
    assert.equal(kept.project_id, "p-keep");
  } finally {
    check.close();
  }
  assert.equal(repairOrphanTaskProjects(dbPath), 0);
  await rm(dir, { recursive: true, force: true });
});

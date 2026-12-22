import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ZCODE_DATA_SCOPE_ENV_KEY,
  ZCODE_DATA_SCOPE_MARKER_FILE_NAME,
  ZCODE_LOCAL_DATA_SCOPE,
  ZCODE_USER_SCOPED_DATA_DIR_NAME,
  parseZCodeDataScopeMarkerFile,
  readZCodeDataScopeFromEnv,
  sanitizeZCodeDataScope,
  stringifyZCodeDataScopeMarkerFile,
} from "@zcode/shared";
import {
  getConversationWorkspaceDir,
  getTasksIndexDatabasePath,
  resetZCodeDataScopeCache,
  setDataBaseDir,
} from "../src/paths.js";
import {
  rescueUnscopedDataForCurrentScope,
  runUpgradeRepairForCurrentScope,
  UPGRADE_REPAIR_REVISION,
} from "../src/userDataScope.js";

/**
 * 用户数据隔离的纯契约（docs/已完成/已完成-用户数据隔离-命名空间与切换.md）。
 *
 * 判据只有一条：不同 scope 必须解析到不同数据根，而 local 必须等于历史路径本身
 * （零迁移，已完成-data-directory-contract.md §5）。
 */

const previousScopeEnv = process.env[ZCODE_DATA_SCOPE_ENV_KEY];

test("sanitizeZCodeDataScope：空值回落本地态，非法字符折叠而不合并用户", () => {
  assert.equal(sanitizeZCodeDataScope(undefined), ZCODE_LOCAL_DATA_SCOPE);
  assert.equal(sanitizeZCodeDataScope("   "), ZCODE_LOCAL_DATA_SCOPE);
  assert.equal(sanitizeZCodeDataScope("tiankd"), "tiankd");
  assert.equal(sanitizeZCodeDataScope("u_12345.d"), "u_12345.d");
  // 折叠成 `_` 而不是回落 local：两个不同 uid 不能因为字符不同就共享同一份数据。
  const foldedA = sanitizeZCodeDataScope("田科/达");
  const foldedB = sanitizeZCodeDataScope("王五");
  assert.match(foldedA, /^[A-Za-z0-9._-]{1,64}$/);
  assert.notEqual(foldedA, foldedB, "折叠后还必须互不相同，否则中文 uid 会被折进同一目录");
  assert.match(sanitizeZCodeDataScope("a".repeat(200)), /^a{55}-[0-9a-f]{8}$/);
});

test("readZCodeDataScopeFromEnv：未注入 = 本地态", () => {
  assert.equal(readZCodeDataScopeFromEnv({}), ZCODE_LOCAL_DATA_SCOPE);
  assert.equal(
    readZCodeDataScopeFromEnv({ [ZCODE_DATA_SCOPE_ENV_KEY]: "" }),
    ZCODE_LOCAL_DATA_SCOPE,
  );
  assert.equal(readZCodeDataScopeFromEnv({ [ZCODE_DATA_SCOPE_ENV_KEY]: " tiankd " }), "tiankd");
});

test("marker 往返：scope 与 uid 保留，损坏内容回落本地态", async () => {
  const dir = await mkdtemp(join(tmpdir(), "data-scope-marker-"));
  try {
    const filePath = join(dir, ZCODE_DATA_SCOPE_MARKER_FILE_NAME);
    await writeFile(
      filePath,
      stringifyZCodeDataScopeMarkerFile({ scope: "tiankd", uid: "tiankd" }),
      "utf8",
    );
    const marker = parseZCodeDataScopeMarkerFile(await readFile(filePath, "utf8"));
    assert.equal(marker.scope, "tiankd");
    assert.equal(marker.uid, "tiankd");

    await writeFile(filePath, "{ 这不是 JSON", "utf8");
    assert.equal(parseZCodeDataScopeMarkerFile("{ 这不是 JSON").scope, ZCODE_LOCAL_DATA_SCOPE);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tasks-index 路径：local = 历史路径；uid scope = users/{uid} 前缀", async () => {
  const dir = await mkdtemp(join(tmpdir(), "data-scope-paths-"));
  try {
    setDataBaseDir(dir);

    delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    resetZCodeDataScopeCache();
    assert.equal(
      getTasksIndexDatabasePath(),
      join(dir, ".reactor", "v2", "tasks-index.sqlite"),
      "无 scope 时必须是历史路径，否则老用户升级后历史任务全部消失",
    );

    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "tiankd";
    resetZCodeDataScopeCache();
    assert.equal(
      getTasksIndexDatabasePath(),
      join(dir, ".reactor", ZCODE_USER_SCOPED_DATA_DIR_NAME, "tiankd", "v2", "tasks-index.sqlite"),
    );

    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "admin";
    resetZCodeDataScopeCache();
    assert.equal(
      getTasksIndexDatabasePath(),
      join(dir, ".reactor", ZCODE_USER_SCOPED_DATA_DIR_NAME, "admin", "v2", "tasks-index.sqlite"),
    );
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  }
});

test("注入的 local 优先于 marker：Host 不得回头读 marker 与 agent 分家", async () => {
  const dir = await mkdtemp(join(tmpdir(), "data-scope-injected-local-"));
  try {
    setDataBaseDir(dir);
    await mkdir(join(dir, ".reactor"), { recursive: true });
    // marker 写着 tiankd（登录时由 Host 自己写入），而 Main 这次注入的是 local。
    await writeFile(
      join(dir, ".reactor", ZCODE_DATA_SCOPE_MARKER_FILE_NAME),
      stringifyZCodeDataScopeMarkerFile({ scope: "tiankd", uid: "tiankd" }),
      "utf8",
    );

    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = ZCODE_LOCAL_DATA_SCOPE;
    resetZCodeDataScopeCache();
    assert.equal(
      getTasksIndexDatabasePath(),
      join(dir, ".reactor", "v2", "tasks-index.sqlite"),
      "注入 local 必须原样信任：回头读 marker 会让 Host 用 tiankd、agent 用 local，两侧分家",
    );

    // 变量真的不存在（手工启动 Host、没有 Main）才允许回落 marker。
    delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    resetZCodeDataScopeCache();
    assert.equal(
      getTasksIndexDatabasePath(),
      join(dir, ".reactor", ZCODE_USER_SCOPED_DATA_DIR_NAME, "tiankd", "v2", "tasks-index.sqlite"),
    );
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  }
});

test("升级兜底：scoped 数据缺失时复制全局任务库/会话库，已有 scoped 数据不覆盖", async () => {
  const dir = await mkdtemp(join(tmpdir(), "data-scope-rescue-"));
  try {
    setDataBaseDir(dir);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "tiankd";
    resetZCodeDataScopeCache();

    const globalTaskPath = join(dir, ".reactor", "v2", "tasks-index.sqlite");
    const globalDbPath = join(dir, ".reactor", "cli", "db", "db.sqlite");
    await mkdir(join(dir, ".reactor", "v2"), { recursive: true });
    await mkdir(join(dir, ".reactor", "cli", "db"), { recursive: true });
    await writeFile(globalTaskPath, "legacy-tasks", "utf8");
    await writeFile(globalDbPath, "legacy-messages", "utf8");

    rescueUnscopedDataForCurrentScope();

    const scopedTaskPath = join(
      dir,
      ".reactor",
      ZCODE_USER_SCOPED_DATA_DIR_NAME,
      "tiankd",
      "v2",
      "tasks-index.sqlite",
    );
    const scopedDbPath = join(
      dir,
      ".reactor",
      ZCODE_USER_SCOPED_DATA_DIR_NAME,
      "tiankd",
      "cli",
      "db",
      "db.sqlite",
    );
    assert.equal(await readFile(scopedTaskPath, "utf8"), "legacy-tasks");
    assert.equal(await readFile(scopedDbPath, "utf8"), "legacy-messages");

    // 已有 scoped 数据优先，绝不能被全局路径反过来覆盖。
    await writeFile(scopedTaskPath, "scoped-tasks", "utf8");
    await writeFile(globalTaskPath, "changed-global-tasks", "utf8");
    rescueUnscopedDataForCurrentScope();
    assert.equal(await readFile(scopedTaskPath, "utf8"), "scoped-tasks");
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  }
});

test("升级合并：两边都有 tasks-index 时先备份 scoped 再合并全局任务行", async () => {
  const dir = await mkdtemp(join(tmpdir(), "data-scope-merge-"));
  try {
    setDataBaseDir(dir);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "tiankd";
    resetZCodeDataScopeCache();
    const globalTaskPath = join(dir, ".reactor", "v2", "tasks-index.sqlite");
    const scopedTaskPath = join(
      dir,
      ".reactor",
      ZCODE_USER_SCOPED_DATA_DIR_NAME,
      "tiankd",
      "v2",
      "tasks-index.sqlite",
    );
    await mkdir(join(dir, ".reactor", "v2"), { recursive: true });
    await mkdir(join(dir, ".reactor", ZCODE_USER_SCOPED_DATA_DIR_NAME, "tiankd", "v2"), {
      recursive: true,
    });
    const { DatabaseSync } = createRequire(import.meta.url)(
      "node:sqlite",
    ) as typeof import("node:sqlite");
    const seed = (path: string, rows: Array<[string, string, string]>) => {
      const db = new DatabaseSync(path);
      try {
        db.exec(
          "CREATE TABLE tasks (workspace_key TEXT NOT NULL, task_id TEXT NOT NULL, title TEXT, PRIMARY KEY (workspace_key, task_id))",
        );
        const insert = db.prepare("INSERT INTO tasks VALUES (?, ?, ?)");
        for (const row of rows) insert.run(...row);
      } finally {
        db.close();
      }
    };
    seed(globalTaskPath, [
      ["w", "global-only", "来自全局"],
      ["w", "shared", "全局版本"],
    ]);
    seed(scopedTaskPath, [
      ["w", "scoped-only", "来自 scoped"],
      ["w", "shared", "scoped 版本"],
    ]);

    rescueUnscopedDataForCurrentScope();

    const db = new DatabaseSync(scopedTaskPath);
    try {
      const rows = db.prepare("SELECT task_id, title FROM tasks ORDER BY task_id").all();
      assert.deepEqual(
        rows.map((row) => [row.task_id, row.title]),
        [
          ["global-only", "来自全局"],
          ["scoped-only", "来自 scoped"],
          ["shared", "scoped 版本"],
        ],
      );
    } finally {
      db.close();
    }
    assert.ok(existsSync(`${scopedTaskPath}.pre-legacy-merge.bak`), "合并前必须备份 scoped 库");
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  }
});

test("升级修复：清空壳预留行、归档无会话幽灵任务、复位旧 draft，按 scope 幂等并保留备份", async () => {
  const dir = await mkdtemp(join(tmpdir(), "upgrade-repair-"));
  try {
    setDataBaseDir(dir);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = "tiankd";
    resetZCodeDataScopeCache();
    const scopeRoot = join(dir, ".reactor", ZCODE_USER_SCOPED_DATA_DIR_NAME, "tiankd");
    const appConfigDir = join(scopeRoot, "v2");
    await mkdir(appConfigDir, { recursive: true });
    await mkdir(join(scopeRoot, "cli", "db"), { recursive: true });
    await mkdir(join(appConfigDir, "sessions", "hash"), { recursive: true });
    await writeFile(
      join(appConfigDir, "sessions", "hash", "sess_snapshot.json"),
      JSON.stringify({
        meta: {
          taskId: "sess_snapshot",
          title: "Restored snapshot",
          workspacePath: join(dir, "project-a"),
          createdAt: 1,
          updatedAt: 2,
        },
        messages: [{ role: "user", content: "hello", timestamp: 1 }],
      }),
      "utf8",
    );
    const settingsPath = join(dir, ".reactor", "v2", "setting.json");
    await mkdir(join(dir, ".reactor", "v2"), { recursive: true });
    await writeFile(
      settingsPath,
      JSON.stringify({
        lastActiveWorkspace: {
          kind: "local",
          workspacePath: join(dir, ".reactor", "workspace", "draft-old"),
          workspacePurpose: "conversation",
        },
        lastWorkspaceSession: [
          {
            kind: "local",
            workspacePath: join(dir, ".reactor", "workspace", "draft-old"),
            workspacePurpose: "conversation",
          },
          {
            kind: "local",
            workspacePath: join(dir, "project-a"),
            workspacePurpose: "project",
          },
        ],
        lastActiveTabIndex: 1,
        desktopControlEngine: "deskdive",
      }),
      "utf8",
    );

    const { DatabaseSync } = createRequire(import.meta.url)(
      "node:sqlite",
    ) as typeof import("node:sqlite");
    const tasksPath = join(appConfigDir, "tasks-index.sqlite");
    const tasksDb = new DatabaseSync(tasksPath);
    try {
      tasksDb.exec(`CREATE TABLE tasks (
        workspace_key TEXT NOT NULL, workspace_path TEXT NOT NULL, task_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT 'build', provider TEXT,
        created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
        meta_json TEXT NOT NULL DEFAULT '{}', cli_title TEXT, cli_created_at INTEGER,
        cli_deleted INTEGER
      )`);
      tasksDb.exec(`CREATE TABLE session_creation_commands (
        workspace_key TEXT NOT NULL, client_id TEXT NOT NULL, command_id TEXT NOT NULL,
        session_id TEXT NOT NULL, PRIMARY KEY(workspace_key, client_id, command_id)
      )`);
      const insertTask = tasksDb.prepare(
        "INSERT INTO tasks(workspace_key,workspace_path,task_id,title,created_at,updated_at,meta_json,cli_title,cli_created_at) VALUES(?,?,?,?,?,?,?,?,?)",
      );
      insertTask.run("w", "w", "sess_ghost", "", 0, 0, "{}", "", null);
      insertTask.run("w", "w", "sess_live", "live", 1, 1, '{"taskId":"sess_live"}', "live", 1);
      insertTask.run(
        "w",
        "w",
        "sess_dangling",
        "dangling",
        1,
        1,
        '{"taskId":"sess_dangling"}',
        "dangling",
        1,
      );
      insertTask.run(
        "w",
        "w",
        "sess_snapshot",
        "snapshot",
        1,
        1,
        '{"taskId":"sess_snapshot"}',
        "snapshot",
        1,
      );
      tasksDb
        .prepare("INSERT INTO session_creation_commands VALUES(?,?,?,?)")
        .run("w", "c", "cmd-ghost", "sess_ghost");
      tasksDb
        .prepare("INSERT INTO session_creation_commands VALUES(?,?,?,?)")
        .run("w", "c", "cmd-live", "sess_live");
    } finally {
      tasksDb.close();
    }
    const sessionDb = new DatabaseSync(join(scopeRoot, "cli", "db", "db.sqlite"));
    try {
      sessionDb.exec("CREATE TABLE session (id TEXT PRIMARY KEY, time_deleted INTEGER)");
      sessionDb.prepare("INSERT INTO session(id,time_deleted) VALUES(?,NULL)").run("sess_live");
    } finally {
      sessionDb.close();
    }

    const first = runUpgradeRepairForCurrentScope();
    assert.equal(first.applied, true);
    assert.equal(first.revision, UPGRADE_REPAIR_REVISION);
    assert.equal(first.deletedGhostTasks, 1);
    assert.equal(first.archivedDanglingTasks, 1);
    assert.equal(first.rewroteSettings, true);
    assert.ok(existsSync(join(first.backupDir ?? "", "tasks-index.sqlite")));
    assert.ok(existsSync(join(first.backupDir ?? "", "setting.json")));
    assert.ok(existsSync(join(appConfigDir, "upgrade-repair.json")));

    const checkDb = new DatabaseSync(tasksPath);
    try {
      const rows = checkDb
        .prepare("SELECT task_id, archived FROM tasks ORDER BY task_id")
        .all() as Array<{ task_id: string; archived: number }>;
      assert.deepEqual(
        rows.map((row) => [row.task_id, row.archived]),
        [
          ["sess_dangling", 1],
          ["sess_live", 0],
          ["sess_snapshot", 0],
        ],
      );
      const receipts = checkDb
        .prepare("SELECT session_id FROM session_creation_commands ORDER BY session_id")
        .all() as Array<{ session_id: string }>;
      assert.deepEqual(
        receipts.map((row) => row.session_id),
        ["sess_live"],
      );
    } finally {
      checkDb.close();
    }
    const settings = JSON.parse(await readFile(settingsPath, "utf8")) as {
      lastActiveWorkspace: { workspacePath: string };
      lastWorkspaceSession: Array<{ workspacePath: string }>;
      desktopControlEngine: string;
    };
    assert.equal(settings.lastActiveWorkspace.workspacePath, getConversationWorkspaceDir());
    assert.deepEqual(
      settings.lastWorkspaceSession.map((entry) => entry.workspacePath),
      [join(dir, "project-a")],
    );
    assert.equal(settings.desktopControlEngine, "deskdive", "有效设置不能当作废弃项清理");

    // 第二次启动幂等跳过；之后新产生的空壳行由每次启动的兜底清理负责。
    const second = runUpgradeRepairForCurrentScope();
    assert.equal(second.applied, false);
    assert.equal(second.deletedGhostTasks, 0);
    const recheck = new DatabaseSync(tasksPath);
    try {
      recheck
        .prepare(
          "INSERT INTO tasks(workspace_key,workspace_path,task_id,title,created_at,updated_at,meta_json,cli_title,cli_created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        )
        .run("w", "w", "sess_late_ghost", "", 0, 0, "{}", "", null);
    } finally {
      recheck.close();
    }
    const { cleanupOrphanTaskReservations } = await import("../src/userDataScope.js");
    assert.equal(cleanupOrphanTaskReservations(), 1);
    assert.equal(getTasksIndexDatabasePath(), tasksPath);
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  }
});

test("升级修复：当前 scope 无任务时，唯一旧用户名作用域数据补位到新 UID scope", async () => {
  const dir = await mkdtemp(join(tmpdir(), "upgrade-repair-scope-"));
  try {
    const legacyScope = sanitizeZCodeDataScope(userInfo().username || process.env.USERNAME || "");
    const newScope = "uid-new-scope";
    if (!legacyScope || legacyScope === "local" || legacyScope === newScope) return;
    setDataBaseDir(dir);
    process.env[ZCODE_DATA_SCOPE_ENV_KEY] = newScope;
    resetZCodeDataScopeCache();
    const legacyRoot = join(dir, ".reactor", ZCODE_USER_SCOPED_DATA_DIR_NAME, legacyScope);
    await mkdir(join(legacyRoot, "v2"), { recursive: true });
    await mkdir(join(legacyRoot, "cli", "db"), { recursive: true });
    await writeFile(join(legacyRoot, "v2", "tasks-index.sqlite"), "legacy-task-index", "utf8");
    await writeFile(join(legacyRoot, "cli", "db", "db.sqlite"), "legacy-session-db", "utf8");
    const result = runUpgradeRepairForCurrentScope();
    assert.equal(result.applied, true);
    const newRoot = join(dir, ".reactor", ZCODE_USER_SCOPED_DATA_DIR_NAME, newScope);
    assert.equal(
      await readFile(join(newRoot, "v2", "tasks-index.sqlite"), "utf8"),
      "legacy-task-index",
    );
    assert.equal(
      await readFile(join(newRoot, "cli", "db", "db.sqlite"), "utf8"),
      "legacy-session-db",
    );
  } finally {
    if (previousScopeEnv === undefined) delete process.env[ZCODE_DATA_SCOPE_ENV_KEY];
    else process.env[ZCODE_DATA_SCOPE_ENV_KEY] = previousScopeEnv;
    resetZCodeDataScopeCache();
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  }
});

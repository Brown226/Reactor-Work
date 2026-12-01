import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createProjectId, createSessionId } from "@zcode/contracts";
import { createSqliteSessionStore } from "../src/storage/session-store/sqlite-session-store.js";

const sessionId = createSessionId("knowledge-scope");
const projectId = createProjectId("knowledge-scope");

function createInput(knowledgeKbIds?: readonly string[]) {
  return {
    id: sessionId,
    projectID: projectId,
    directory: "/workspace",
    slug: "knowledge-scope",
    title: "Knowledge scope",
    version: "test",
    ...(knowledgeKbIds !== undefined ? { knowledgeKbIds } : {}),
  };
}

async function withStore(
  run: (store: Awaited<ReturnType<typeof createSqliteSessionStore>>, dbPath: string) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "zcode-session-knowledge-scope-"));
  const dbPath = join(root, "sessions.sqlite");
  const store = await createSqliteSessionStore({ dbPath });
  try {
    await run(store, dbPath);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
}

function readRawScope(dbPath: string): string | null {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db
      .prepare("select knowledge_kb_ids_json from session where id = ?")
      .get(sessionId) as { knowledge_kb_ids_json: string | null };
    return row.knowledge_kb_ids_json;
  } finally {
    db.close();
  }
}

describe("session knowledge scope persistence", () => {
  it.each([
    { name: "inherit", ids: undefined, raw: null },
    { name: "disabled", ids: [], raw: "[]" },
    { name: "selected", ids: ["kb-a", "kb-b"], raw: '["kb-a","kb-b"]' },
  ])("round-trips $name through a cold read", async ({ ids, raw }) => {
    const root = await mkdtemp(join(tmpdir(), "zcode-session-knowledge-scope-"));
    const dbPath = join(root, "sessions.sqlite");
    const store = await createSqliteSessionStore({ dbPath });
    try {
      const created = await store.createSession(createInput(ids));
      expect(created.knowledgeKbIds).toEqual(ids);
      expect(readRawScope(dbPath)).toBe(raw);
    } finally {
      store.close();
    }
    try {
      const reopened = await createSqliteSessionStore({ dbPath });
      try {
        expect((await reopened.getSession(sessionId))?.knowledgeKbIds).toEqual(ids);
      } finally {
        reopened.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("clears an override with null and leaves it unchanged when the field is omitted", async () => {
    await withStore(async (store, dbPath) => {
      await store.createSession(createInput(["kb-a"]));
      const renamed = await store.updateSession({ id: sessionId, title: "Renamed" });
      expect(renamed.knowledgeKbIds).toEqual(["kb-a"]);

      const disabled = await store.updateSession({ id: sessionId, knowledgeKbIds: [] });
      expect(disabled.knowledgeKbIds).toEqual([]);
      expect(readRawScope(dbPath)).toBe("[]");

      const cleared = await store.updateSession({ id: sessionId, knowledgeKbIds: null });
      expect(cleared.knowledgeKbIds).toBeUndefined();
      expect(readRawScope(dbPath)).toBeNull();
    });
  });

  it("does not overwrite concurrent session columns when updating only the scope", async () => {
    await withStore(async (store) => {
      await store.createSession(createInput());
      await Promise.all([
        store.updateSession({ id: sessionId, title: "Concurrent title" }),
        store.updateSession({ id: sessionId, knowledgeKbIds: ["kb-b"] }),
      ]);
      const session = await store.getSession(sessionId);
      expect(session?.title).toBe("Concurrent title");
      expect(session?.knowledgeKbIds).toEqual(["kb-b"]);
    });
  });
});

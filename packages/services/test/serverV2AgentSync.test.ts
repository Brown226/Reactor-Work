import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ServerV2Client } from "../src/reactor-server/serverV2Client.js";
import { ServerV2ApiError } from "../src/reactor-server/serverV2Client.js";
import type { ServerV2ResourceSession } from "../src/reactor-server/serverV2Contract.js";
import { createStableNumericIds } from "../src/reactor-server/stableNumericIds.js";
import {
  createServerV2AgentSyncService,
  mapServerV2ExpertItem,
} from "../src/server-agents/serverV2AgentSyncService.js";
import { resolveServerAgentsRoot } from "../src/subagents/subagentStorage.js";

const ALPHA_UUID = "11111111-1111-4111-8111-111111111111";
const BETA_UUID = "22222222-2222-4222-8222-222222222222";

function fakeReactorServer(client: ServerV2Client, loggedIn = true) {
  return {
    withSession: async <T>(
      operation: (session: ServerV2ResourceSession) => Promise<T>,
    ): Promise<T> => {
      if (!loggedIn) throw new Error("尚未登录企业服务端");
      return operation({
        serverUrl: "http://server-v2.test:8800",
        accessToken: "token",
        client,
      });
    },
  };
}

interface FakeExpertState {
  installed: boolean;
  enabled: boolean;
  favorited: boolean;
}

function expertItem(
  options: {
    id?: string;
    name?: string;
    installed?: boolean;
    enabled?: boolean;
  } = {},
): Record<string, unknown> {
  const id = options.id ?? ALPHA_UUID;
  return {
    id,
    name: options.name ?? "alpha",
    description: "Alpha expert",
    tags: ["office"],
    enabled: true,
    state: {
      installed: options.installed ?? true,
      enabled: options.enabled ?? true,
      favorited: false,
      usedAt: null,
    },
    preset: {
      model_id: "model-1",
      session_type: "work",
      policy_mode: "balanced",
      thinking_level: "high",
      starters: ["写周报"],
      official: true,
      author: "Platform",
      category: "office",
      published_at: "2026-10-01T00:00:00.000Z",
      published: true,
    },
  };
}

function expertManifest(id: string, name = "alpha"): Record<string, unknown> {
  return {
    expert_id: id,
    name,
    description: "Alpha expert",
    prompt: "You are alpha.",
    preset: {
      model_id: "model-1",
      session_type: "work",
      policy_mode: "balanced",
      thinking_level: "high",
      starters: ["写周报"],
      official: true,
      author: "Platform",
      category: "office",
      published_at: "2026-10-01T00:00:00.000Z",
      published: true,
    },
    skills: [{ id: "33333333-3333-4333-8333-333333333333", name: "alpha-skill" }],
    available: true,
  };
}

function createFakeAgentClient(initial: {
  catalog: Record<string, unknown>[];
  states?: Record<string, FakeExpertState>;
}) {
  const calls: string[] = [];
  const catalog = [...initial.catalog];
  const states = new Map<string, FakeExpertState>(
    Object.entries(initial.states ?? {}).map(([id, state]) => [id, { ...state }]),
  );
  const manifests = new Map<string, Record<string, unknown>>();
  const failedManifests = new Map<string, number>();
  let failMode: "auth" | "offline" | null = null;

  function stateFor(item: Record<string, unknown>): FakeExpertState {
    const id = String(item.id);
    const existing = states.get(id);
    if (existing) return existing;
    const rawState = item.state as Partial<FakeExpertState> | undefined;
    return {
      installed: rawState?.installed === true,
      enabled: rawState?.enabled !== false,
      favorited: rawState?.favorited === true,
    };
  }

  function withState(item: Record<string, unknown>): Record<string, unknown> {
    return { ...item, state: { ...stateFor(item), usedAt: null } };
  }

  const client = {
    expertCatalog: async () => {
      if (failMode === "auth") throw new ServerV2ApiError(401, "expired", "unauthorized");
      if (failMode === "offline") throw new Error("connect ECONNREFUSED");
      return { items: catalog.map(withState), total: catalog.length };
    },
    installedExperts: async () => {
      if (failMode === "auth") throw new ServerV2ApiError(401, "expired", "unauthorized");
      if (failMode === "offline") throw new Error("connect ECONNREFUSED");
      const items = catalog.map(withState).filter((item) => stateFor(item).installed);
      return { items, total: items.length };
    },
    expertManifest: async (_token: string, id: string) => {
      calls.push(`manifest:${id}`);
      const failureStatus = failedManifests.get(id);
      if (failureStatus) throw new ServerV2ApiError(failureStatus, "manifest unavailable", "error");
      const item = catalog.find((entry) => entry.id === id);
      return manifests.get(id) ?? expertManifest(id, String(item?.name ?? "alpha"));
    },
    installExpert: async (_token: string, id: string) => {
      calls.push(`install:${id}`);
      states.set(id, { installed: true, enabled: true, favorited: false });
      return { ok: true };
    },
    uninstallExpert: async (_token: string, id: string) => {
      calls.push(`uninstall:${id}`);
      const state = states.get(id) ?? { installed: true, enabled: true, favorited: false };
      states.set(id, { ...state, installed: false });
      return { ok: true };
    },
    enableExpert: async (_token: string, id: string) => {
      calls.push(`enable:${id}`);
      const state = states.get(id) ?? { installed: true, enabled: true, favorited: false };
      states.set(id, { ...state, enabled: true });
      return { ok: true };
    },
    disableExpert: async (_token: string, id: string) => {
      calls.push(`disable:${id}`);
      const state = states.get(id) ?? { installed: true, enabled: true, favorited: false };
      states.set(id, { ...state, enabled: false });
      return { ok: true };
    },
  };

  return {
    client: client as unknown as ServerV2Client,
    calls,
    failManifest(id: string, status = 404) {
      failedManifests.set(id, status);
    },
    setFailMode(mode: "auth" | "offline" | null) {
      failMode = mode;
    },
  };
}

async function withTempStorage(run: (homeDir: string) => Promise<void>): Promise<void> {
  const homeDir = await mkdtemp(join(tmpdir(), "server-v2-agent-"));
  try {
    await run(homeDir);
  } finally {
    await rm(homeDir, { recursive: true, force: true });
  }
}

function fakeCredentials(providerId: string | null) {
  return {
    load: async (key: string) => (key === "reactor:providerId" ? providerId : null),
  };
}

test("sync 仅物化 installed && enabled，并用 manifest 生成 markdown", async () => {
  await withTempStorage(async (homeDir) => {
    const alpha = expertItem();
    const disabled = expertItem({ id: BETA_UUID, name: "beta", enabled: false });
    const fake = createFakeAgentClient({
      catalog: [alpha, disabled],
      states: {
        [ALPHA_UUID]: { installed: true, enabled: true, favorited: false },
        [BETA_UUID]: { installed: true, enabled: false, favorited: false },
      },
    });
    const service = createServerV2AgentSyncService({
      reactorServer: fakeReactorServer(fake.client),
      credentials: fakeCredentials("enterprise"),
      storageOptions: { homeDir },
    });

    const first = await service.sync();
    assert.deepEqual(first.changed, ["alpha"]);
    assert.deepEqual(first.names, ["alpha"]);
    assert.deepEqual(first.errors, []);
    const catalogAlpha = first.catalog.find((entry) => entry.name === "alpha");
    assert.ok(catalogAlpha);
    assert.equal(catalogAlpha.persona, "You are alpha.");
    assert.equal(catalogAlpha.modelId, "model-1");
    assert.deepEqual(catalogAlpha.skills, ["alpha-skill"]);
    assert.equal(catalogAlpha.policyMode, "balanced");
    assert.equal(catalogAlpha.sessionType, "work");
    assert.equal(first.catalog.find((entry) => entry.name === "beta")?.installEnabled, false);

    const root = await resolveServerAgentsRoot({ homeDir });
    const content = await readFile(join(root, "alpha.md"), "utf8");
    assert.match(content, /name: "alpha"/);
    assert.match(content, /enterprise\/model-1/);
    assert.match(content, /permissionMode: auto/);
    assert.match(content, /alpha-skill/);
    assert.match(content, /You are alpha\./);
    await assert.rejects(readFile(join(root, "beta.md"), "utf8"));

    const second = await service.sync();
    assert.deepEqual(second.changed, []);
  });
});

test("setInstallEnabled 按 name 解析 UUID，停用删文件、启用写回", async () => {
  await withTempStorage(async (homeDir) => {
    const fake = createFakeAgentClient({
      catalog: [expertItem()],
      states: { [ALPHA_UUID]: { installed: true, enabled: true, favorited: false } },
    });
    const service = createServerV2AgentSyncService({
      reactorServer: fakeReactorServer(fake.client),
      credentials: fakeCredentials("enterprise"),
      storageOptions: { homeDir },
    });
    assert.deepEqual((await service.sync()).changed, ["alpha"]);

    const disabled = await service.setInstallEnabled("alpha", false);
    assert.deepEqual(disabled.removed, ["alpha"]);
    assert.deepEqual(disabled.names, []);
    assert.deepEqual(
      fake.calls.filter((call) => call.startsWith("disable:")),
      [`disable:${ALPHA_UUID}`],
    );
    const root = await resolveServerAgentsRoot({ homeDir });
    await assert.rejects(readFile(join(root, "alpha.md"), "utf8"));

    const enabled = await service.setInstallEnabled("alpha", true);
    assert.deepEqual(enabled.changed, ["alpha"]);
    assert.deepEqual(
      fake.calls.filter((call) => call.startsWith("enable:")),
      [`enable:${ALPHA_UUID}`],
    );
    assert.equal((await readFile(join(root, "alpha.md"), "utf8")).includes("You are alpha."), true);
  });
});

test("install/uninstall 按 name 解析 UUID 并同步落盘", async () => {
  await withTempStorage(async (homeDir) => {
    const fake = createFakeAgentClient({
      catalog: [expertItem({ installed: false })],
      states: { [ALPHA_UUID]: { installed: false, enabled: true, favorited: false } },
    });
    const service = createServerV2AgentSyncService({
      reactorServer: fakeReactorServer(fake.client),
      credentials: fakeCredentials("enterprise"),
      storageOptions: { homeDir },
    });
    const installed = await service.install("alpha");
    assert.deepEqual(installed.changed, ["alpha"]);
    assert.deepEqual(
      fake.calls.filter((call) => call.startsWith("install:")),
      [`install:${ALPHA_UUID}`],
    );
    const root = await resolveServerAgentsRoot({ homeDir });
    assert.match(await readFile(join(root, "alpha.md"), "utf8"), /You are alpha\./);

    const removed = await service.uninstall("alpha");
    assert.deepEqual(removed.removed, ["alpha"]);
    assert.deepEqual(
      fake.calls.filter((call) => call.startsWith("uninstall:")),
      [`uninstall:${ALPHA_UUID}`],
    );
    await assert.rejects(readFile(join(root, "alpha.md"), "utf8"));
  });
});

test("目录失败保留上次 catalog，401/离线/未登录分类正确", async () => {
  await withTempStorage(async (homeDir) => {
    const fake = createFakeAgentClient({
      catalog: [expertItem()],
      states: { [ALPHA_UUID]: { installed: true, enabled: true, favorited: false } },
    });
    const service = createServerV2AgentSyncService({
      reactorServer: fakeReactorServer(fake.client),
      credentials: fakeCredentials("enterprise"),
      storageOptions: { homeDir },
    });
    const first = await service.sync();
    assert.equal(first.catalog[0]?.persona, "You are alpha.");

    fake.setFailMode("auth");
    const auth = await service.sync();
    assert.equal(auth.authExpired, true);
    assert.equal(auth.offline, false);
    assert.equal(auth.catalog[0]?.persona, "You are alpha.");

    fake.setFailMode("offline");
    const offline = await service.sync();
    assert.equal(offline.offline, true);
    assert.equal(offline.authExpired, false);
    assert.equal(offline.catalog[0]?.persona, "You are alpha.");

    const skippedService = createServerV2AgentSyncService({
      reactorServer: fakeReactorServer(fake.client, false),
      credentials: fakeCredentials("enterprise"),
      storageOptions: { homeDir },
    });
    const skipped = await skippedService.sync();
    assert.equal(skipped.skippedNotLoggedIn, true);
    assert.deepEqual(skipped.catalog, []);
  });
});

test("manifest 失败不删除上次文件，catalog 保留上次成功投影", async () => {
  await withTempStorage(async (homeDir) => {
    const fake = createFakeAgentClient({
      catalog: [expertItem()],
      states: { [ALPHA_UUID]: { installed: true, enabled: true, favorited: false } },
    });
    const service = createServerV2AgentSyncService({
      reactorServer: fakeReactorServer(fake.client),
      credentials: fakeCredentials("enterprise"),
      storageOptions: { homeDir },
    });
    await service.sync();
    const root = await resolveServerAgentsRoot({ homeDir });

    fake.failManifest(ALPHA_UUID);
    const result = await service.sync();
    assert.equal(result.errors.length, 1);
    assert.deepEqual(result.removed, []);
    assert.equal(result.catalog[0]?.persona, "You are alpha.");
    assert.match(await readFile(join(root, "alpha.md"), "utf8"), /You are alpha\./);

    fake.failManifest(ALPHA_UUID, 401);
    const authManifest = await service.sync();
    assert.equal(authManifest.authExpired, true);
    assert.match(await readFile(join(root, "alpha.md"), "utf8"), /You are alpha\./);
  });
});

test("manifest 字段映射：prompt/preset/model_id/skills[].name 与稳定数字 id", () => {
  const ids = createStableNumericIds();
  const definition = mapServerV2ExpertItem(expertItem(), expertManifest(ALPHA_UUID), ids);
  assert.ok(definition);
  assert.equal(definition.id, ids.get(ALPHA_UUID));
  assert.equal(definition.persona, "You are alpha.");
  assert.equal(definition.modelId, "model-1");
  assert.deepEqual(definition.skills, ["alpha-skill"]);
  assert.equal(definition.title, "alpha");
  assert.equal(definition.hot, 0);
  assert.equal(definition.uses, 0);
});

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import * as yazl from "yazl";
import type { ServerV2Client } from "../src/reactor-server/serverV2Client.js";
import { ServerV2ApiError } from "../src/reactor-server/serverV2Client.js";
import type { ServerV2ResourceSession } from "../src/reactor-server/serverV2Contract.js";
import { createStableNumericIds } from "../src/reactor-server/stableNumericIds.js";
import {
  createServerV2SkillSyncService,
  mapServerV2SkillItem,
  parseSkillPackageZip,
} from "../src/server-skills/serverV2SkillSyncService.js";
import { resolveServerSkillRoot } from "../src/server-skills/serverSkillsRoot.js";

const ALPHA_UUID = "11111111-1111-4111-8111-111111111111";
const BETA_UUID = "22222222-2222-4222-8222-222222222222";
const SKILL_MD =
  "---\nname: alpha\ndescription: Alpha skill\nallowed-tools: [Read, Grep]\n---\n\nAlpha body\n";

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

function skillItem(
  options: {
    id?: string;
    name?: string;
    installed?: boolean;
    enabled?: boolean;
    favorited?: boolean;
    dismissed?: boolean;
    featured?: boolean;
    autoInstall?: boolean;
  } = {},
): Record<string, unknown> {
  const id = options.id ?? ALPHA_UUID;
  const state = {
    installed: options.installed ?? true,
    enabled: options.enabled ?? true,
    favorited: options.favorited ?? false,
    dismissed: options.dismissed ?? false,
    usedAt: null,
  };
  return {
    id,
    name: options.name ?? "alpha",
    description: "Alpha skill",
    tags: ["excel"],
    enabled: true,
    state,
    curation: {
      skillId: id,
      featured: options.featured ?? true,
      weight: 5,
      autoInstall: options.autoInstall ?? true,
      category: "data",
      author: "Platform",
      version: "1.2.3",
      icon: "📊",
      updatedAt: "2026-11-01T00:00:00.000Z",
    },
  };
}

function createFakeSkillClient(initial: {
  installed?: Record<string, unknown>[];
  catalog?: Record<string, unknown>[];
  featured?: Record<string, unknown>[];
  packages?: Record<string, Buffer>;
}) {
  const calls: string[] = [];
  let installed = [...(initial.installed ?? [])];
  const catalog = [...(initial.catalog ?? [])];
  const featured = [...(initial.featured ?? [])];
  const packages = new Map(Object.entries(initial.packages ?? {}));
  let failMode: "auth" | "offline" | "catalog" | null = null;

  const client = {
    installedSkills: async () => {
      if (failMode === "auth") throw new ServerV2ApiError(401, "expired", "unauthorized");
      if (failMode === "offline") throw new Error("connect ECONNREFUSED");
      return { items: installed, total: installed.length };
    },
    skillCatalog: async (_token: string, query: { page?: number } = {}) => {
      if (failMode === "catalog") throw new Error("catalog down");
      return query.page && query.page > 1
        ? { items: [], total: catalog.length }
        : { items: catalog, total: catalog.length };
    },
    featuredSkills: async () => ({
      items: featured.map((item) => {
        const updated = installed.find((entry) => entry.id === item.id);
        return updated ?? item;
      }),
      total: featured.length,
    }),
    skillPackage: async (_token: string, id: string) => {
      calls.push(`package:${id}`);
      const bytes = packages.get(id);
      if (!bytes) throw new ServerV2ApiError(404, "package missing", "not_found");
      return new Response(new Uint8Array(bytes));
    },
    installSkill: async (_token: string, id: string) => {
      calls.push(`install:${id}`);
      const item = catalog.find((entry) => entry.id === id);
      if (item) {
        installed = [
          ...installed.filter((entry) => entry.id !== id),
          { ...item, state: { ...(item.state as object), installed: true, enabled: true } },
        ];
      }
      return { ok: true };
    },
    uninstallSkill: async (_token: string, id: string) => {
      calls.push(`uninstall:${id}`);
      installed = installed.filter((entry) => entry.id !== id);
      return { ok: true };
    },
    favoriteSkill: async (_token: string, id: string) => {
      calls.push(`favorite:${id}`);
      for (const item of catalog) {
        if (item.id === id) {
          item.state = { ...(item.state as object), favorited: true };
        }
      }
      return { ok: true };
    },
    unfavoriteSkill: async (_token: string, id: string) => {
      calls.push(`unfavorite:${id}`);
      return { ok: true };
    },
  };
  return {
    client: client as unknown as ServerV2Client,
    calls,
    setFailMode(mode: "auth" | "offline" | "catalog" | null) {
      failMode = mode;
    },
  };
}

function zipBuffer(entries: Record<string, string | Buffer>): Promise<Buffer> {
  return new Promise((resolveZip, rejectZip) => {
    const zip = new yazl.ZipFile();
    for (const [path, value] of Object.entries(entries)) {
      zip.addBuffer(Buffer.from(value), path, {
        compress: true,
        mtime: new Date("2026-01-01T00:00:00.000Z"),
      });
    }
    const chunks: Buffer[] = [];
    zip.outputStream.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    zip.outputStream.on("end", () => resolveZip(Buffer.concat(chunks)));
    zip.outputStream.on("error", rejectZip);
    zip.end();
  });
}

function renameZipEntry(buffer: Buffer, from: string, to: string): Buffer {
  assert.equal(Buffer.byteLength(from), Buffer.byteLength(to));
  const needle = Buffer.from(from);
  let offset = 0;
  while (true) {
    const found = buffer.indexOf(needle, offset);
    if (found < 0) break;
    buffer.write(to, found);
    offset = found + needle.length;
  }
  return buffer;
}

async function withTempHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "server-v2-skill-"));
  const previousHome = process.env.HOME;
  const previousProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    await run(home);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousProfile;
    await rm(home, { recursive: true, force: true });
  }
}

test("sync 下载 ZIP 写 SKILL.md/附件，第二次同步保持幂等并清理旧附件", async () => {
  await withTempHome(async () => {
    const firstPackage = await zipBuffer({
      "SKILL.md": SKILL_MD,
      "assets/data.bin": Buffer.from([1, 2, 3]),
      "docs/old.txt": "old",
    });
    const secondPackage = await zipBuffer({
      "SKILL.md": SKILL_MD,
      "assets/data.bin": Buffer.from([1, 2, 3]),
    });
    const item = skillItem();
    const fake = createFakeSkillClient({
      installed: [item],
      catalog: [item],
      featured: [item],
      packages: { [ALPHA_UUID]: firstPackage },
    });
    const service = createServerV2SkillSyncService({
      reactorServer: fakeReactorServer(fake.client),
    });

    const first = await service.sync();
    assert.deepEqual(first.changed, ["alpha"]);
    assert.deepEqual(first.names, ["alpha"]);
    assert.deepEqual(first.errors, []);
    assert.equal(
      await readFile(join(resolveServerSkillRoot(), "alpha", "SKILL.md"), "utf8"),
      SKILL_MD,
    );
    assert.equal(
      await readFile(join(resolveServerSkillRoot(), "alpha", "docs", "old.txt"), "utf8"),
      "old",
    );

    const second = await service.sync();
    assert.deepEqual(second.changed, []);

    const updated = createFakeSkillClient({
      installed: [item],
      catalog: [item],
      featured: [item],
      packages: { [ALPHA_UUID]: secondPackage },
    });
    const updatedService = createServerV2SkillSyncService({
      reactorServer: fakeReactorServer(updated.client),
    });
    assert.deepEqual((await updatedService.sync()).changed, []);
    await assert.rejects(
      readFile(join(resolveServerSkillRoot(), "alpha", "docs", "old.txt"), "utf8"),
    );
  });
});

test("autoInstall：未安装且未 dismiss 的技能自动安装，dismiss 后不再装回", async () => {
  await withTempHome(async () => {
    const archive = await zipBuffer({ "SKILL.md": SKILL_MD });
    const auto = skillItem({ installed: false, autoInstall: true });
    const first = createFakeSkillClient({
      installed: [],
      catalog: [auto],
      featured: [auto],
      packages: { [ALPHA_UUID]: archive },
    });
    const firstService = createServerV2SkillSyncService({
      reactorServer: fakeReactorServer(first.client),
    });
    const firstResult = await firstService.sync();
    assert.ok(first.calls.includes(`install:${ALPHA_UUID}`));
    assert.deepEqual(firstResult.names, ["alpha"]);
    assert.deepEqual(firstResult.errors, []);

    const dismissed = skillItem({ installed: false, autoInstall: true, dismissed: true });
    const second = createFakeSkillClient({
      installed: [],
      catalog: [dismissed],
      featured: [dismissed],
      packages: { [ALPHA_UUID]: archive },
    });
    const secondService = createServerV2SkillSyncService({
      reactorServer: fakeReactorServer(second.client),
    });
    const secondResult = await secondService.sync();
    assert.equal(second.calls.includes(`install:${ALPHA_UUID}`), false);
    assert.deepEqual(secondResult.names, []);
  });
});

test("ZIP 安全：拒绝 ../ 路径且不在 server-skills 落盘", async () => {
  await withTempHome(async () => {
    const malicious = renameZipEntry(
      await zipBuffer({ "SKILL.md": SKILL_MD, evilfile: "escape" }),
      "evilfile",
      "../evil1",
    );
    const item = skillItem();
    const fake = createFakeSkillClient({
      installed: [item],
      catalog: [item],
      featured: [item],
      packages: { [ALPHA_UUID]: malicious },
    });
    const service = createServerV2SkillSyncService({
      reactorServer: fakeReactorServer(fake.client),
    });
    const result = await service.sync();
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0] ?? "", /路径|ZIP|relative|非法/);
    assert.deepEqual(await readdir(resolveServerSkillRoot()).catch(() => []), []);
    await assert.rejects(readFile(join(resolveServerSkillRoot(), "evil1"), "utf8"));
  });
});

test("ZIP 安全：缺少 SKILL.md、非 UTF-8、附件超限均拒绝", async () => {
  const missing = await zipBuffer({ "README.md": "no manifest" });
  await assert.rejects(parseSkillPackageZip(missing), /SKILL\.md/);

  const invalidUtf8 = await zipBuffer({ "SKILL.md": Buffer.from([0xff, 0xfe]) });
  await assert.rejects(parseSkillPackageZip(invalidUtf8), /UTF-8/);

  const oversized = await zipBuffer({
    "SKILL.md": SKILL_MD,
    "assets/large.bin": Buffer.alloc(512 * 1024 + 1),
  });
  await assert.rejects(parseSkillPackageZip(oversized), /大小上限/);
});

test("目录映射与 UUID 稳定数字 id：技能与套件", () => {
  const ids = createStableNumericIds();
  const alpha = mapServerV2SkillItem(skillItem(), ids);
  const alphaAgain = mapServerV2SkillItem(skillItem(), ids);
  const beta = mapServerV2SkillItem(skillItem({ id: BETA_UUID, name: "beta" }), ids);
  assert.ok(alpha && alphaAgain && beta);
  assert.equal(alpha.id, alphaAgain.id);
  assert.notEqual(alpha.id, beta.id);
  assert.equal(alpha.title, "alpha");
  assert.equal(alpha.icon, "📊");
  assert.equal(alpha.category, "data");
  assert.equal(alpha.autoInstall, true);
  assert.equal(alpha.featured, true);
  assert.equal(alpha.hot, 0);
  assert.equal(alpha.uses, 0);

});

test("install/uninstall/favorite 先按 name 解析 catalog UUID", async () => {
  await withTempHome(async () => {
    const item = skillItem({ installed: false, favorited: false, autoInstall: false });
    const pkg = await zipBuffer({ "SKILL.md": SKILL_MD });
    const fake = createFakeSkillClient({
      installed: [],
      catalog: [item],
      featured: [item],
      packages: { [ALPHA_UUID]: pkg },
    });
    const service = createServerV2SkillSyncService({
      reactorServer: fakeReactorServer(fake.client),
    });

    const installed = await service.install("alpha");
    assert.deepEqual(installed.changed, ["alpha"]);
    assert.deepEqual(
      fake.calls.filter((call) => call.startsWith("install:")),
      [`install:${ALPHA_UUID}`],
    );

    const favorited = await service.setFavorite("alpha", true);
    assert.equal(favorited.catalog[0]?.favorited, true);
    assert.deepEqual(
      fake.calls.filter((call) => call.startsWith("favorite:")),
      [`favorite:${ALPHA_UUID}`],
    );

    await service.uninstall("alpha");
    assert.deepEqual(
      fake.calls.filter((call) => call.startsWith("uninstall:")),
      [`uninstall:${ALPHA_UUID}`],
    );
    await assert.rejects(readFile(join(resolveServerSkillRoot(), "alpha", "SKILL.md"), "utf8"));
  });
});

test("错误分类：401 authExpired、网络 offline、未登录 skipped，目录失败保留上次", async () => {
  const item = skillItem();
  const fake = createFakeSkillClient({
    installed: [item],
    catalog: [item],
    featured: [item],
    packages: {},
  });
  const service = createServerV2SkillSyncService({
    reactorServer: fakeReactorServer(fake.client),
  });
  const first = await service.syncCatalog();
  assert.equal(first.catalog.length, 1);

  fake.setFailMode("catalog");
  const failed = await service.syncCatalog();
  assert.equal(failed.offline, true);
  assert.equal(failed.authExpired, false);
  assert.equal(failed.catalog.length, 1);

  fake.setFailMode("auth");
  const auth = await service.sync();
  assert.equal(auth.authExpired, true);
  assert.equal(auth.offline, false);

  fake.setFailMode("offline");
  const offline = await service.sync();
  assert.equal(offline.offline, true);
  assert.equal(offline.authExpired, false);

  const skipped = createServerV2SkillSyncService({
    reactorServer: fakeReactorServer(fake.client, false),
  });
  const result = await skipped.sync();
  assert.equal(result.skippedNotLoggedIn, true);
});

test("getDetail 从同一个 ZIP 还原正文、allowed-tools 与附件清单", async () => {
  await withTempHome(async () => {
    const item = skillItem();
    const pkg = await zipBuffer({
      "SKILL.md": SKILL_MD,
      "assets/data.bin": "abc",
    });
    const fake = createFakeSkillClient({
      installed: [item],
      catalog: [item],
      featured: [item],
      packages: { [ALPHA_UUID]: pkg },
    });
    const service = createServerV2SkillSyncService({
      reactorServer: fakeReactorServer(fake.client),
    });
    const detail = await service.getDetail("alpha");
    assert.equal(detail.content, SKILL_MD);
    assert.deepEqual(detail.allowedTools, ["Read", "Grep"]);
    assert.equal(detail.files.length, 1);
    assert.equal(detail.files[0]?.path, "assets/data.bin");
    assert.equal(detail.files[0]?.size, 3);
    assert.equal(detail.filesTotalBytes, 3);
  });
});

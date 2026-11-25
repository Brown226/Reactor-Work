// docs/specs/workspace-plugin-dir-trust.md：项目候选分离、用户域信任写入与撤销。
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConfig } from "@zcode/adapters/config";
import { inspectWorkspacePluginRoot } from "@zcode/adapters/plugins";
import {
  resolveWorkspacePluginDiscovery,
  setWorkspacePluginTrust,
} from "../src/workspace-plugin-trust/index.js";

let root: string;
let workspace: string;
let plugin: string;
let userConfigPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zcode-workspace-plugin-trust-"));
  workspace = join(root, "workspace");
  plugin = join(workspace, "plugins", "demo");
  await mkdir(join(plugin, ".zcode-plugin"), { recursive: true });
  await writeFile(
    join(plugin, ".zcode-plugin", "plugin.json"),
    JSON.stringify({ name: "demo", version: "1.0.0" }),
  );
  await mkdir(join(workspace, ".zcode"), { recursive: true });
  await writeFile(
    join(workspace, ".zcode", "config.json"),
    JSON.stringify({ plugins: { dirs: ["./plugins/demo"] } }),
  );
  userConfigPath = join(root, "user", "config.json");
  await mkdir(join(root, "user"), { recursive: true });
  // 把用户存储根固定到临时目录，避免测试写真实 home。
  await writeFile(
    userConfigPath,
    JSON.stringify({ storage: { dir: join(root, "storage") } }),
  );
});

afterEach(() => rm(root, { recursive: true, force: true }));

function config() {
  return createConfig({ workingDirectory: workspace, userConfigPath });
}

describe("workspace plugin trust store", () => {
  it("keeps project dirs out of the executable config but exposes them as candidates", () => {
    const configResult = config();
    expect(configResult.sources.plugins.dirs.workspace.length).toBe(1);
    expect(configResult.config.plugins.dirs.map((item) => resolve(item))).not.toContain(
      resolve(plugin),
    );
  });

  it("starts with no trusted records", async () => {
    const discovery = await resolveWorkspacePluginDiscovery({
      workingDirectory: workspace,
      configResult: config(),
      env: {},
    });
    expect(discovery?.roots).toHaveLength(1);
    expect(discovery?.trusted).toEqual([]);
  });

  it("writes, matches and revokes a trust record", async () => {
    const inspected = await inspectWorkspacePluginRoot({ workspaceRoot: workspace, rootPath: plugin });
    expect(inspected).toBeDefined();
    const target = {
      workingDirectory: workspace,
      userConfigPath,
      env: {},
      pluginRoot: inspected!.pluginRoot,
      declarationDigest: inspected!.declarationDigest,
    };

    expect((await setWorkspacePluginTrust({ ...target, trusted: true })).accepted).toBe(true);
    const trusted = await resolveWorkspacePluginDiscovery({
      workingDirectory: workspace,
      configResult: config(),
      env: {},
    });
    expect(trusted?.trusted).toEqual([
      { pluginRoot: inspected!.pluginRoot, declarationDigest: inspected!.declarationDigest },
    ]);

    // 声明在审核后变化：旧摘要必须被拒，不能「批准 A、执行 B」。
    await mkdir(join(plugin, "hooks"), { recursive: true });
    await writeFile(join(plugin, "hooks", "hooks.json"), JSON.stringify({ hooks: {} }));
    expect(await setWorkspacePluginTrust({ ...target, trusted: true })).toEqual({
      accepted: false,
      reasonCode: "workspace_plugin_declaration_changed",
    });

    expect((await setWorkspacePluginTrust({ ...target, trusted: false })).accepted).toBe(true);
    const revoked = await resolveWorkspacePluginDiscovery({
      workingDirectory: workspace,
      configResult: config(),
      env: {},
    });
    expect(revoked?.trusted).toEqual([]);
  });

  it("stores records under the private security directory", async () => {
    const inspected = await inspectWorkspacePluginRoot({ workspaceRoot: workspace, rootPath: plugin });
    await setWorkspacePluginTrust({
      workingDirectory: workspace,
      userConfigPath,
      env: {},
      pluginRoot: inspected!.pluginRoot,
      declarationDigest: inspected!.declarationDigest,
      trusted: true,
    });
    const file = join(root, "storage", "security", "workspace-plugin-trust-v1.json");
    const parsed = JSON.parse(await readFile(file, "utf8")) as { schemaVersion: number };
    expect(parsed.schemaVersion).toBe(1);
  });
});

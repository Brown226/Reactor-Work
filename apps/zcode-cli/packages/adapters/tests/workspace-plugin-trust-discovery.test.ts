// docs/specs/workspace-plugin-dir-trust.md：项目目录插件在发现阶段按信任记录准入。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverNodePlugins } from "../src/plugins/index.js";
import { inspectWorkspacePluginRoot } from "../src/plugins/workspace-plugin-declaration/index.js";

let root: string;
let workspace: string;
let plugin: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zcode-workspace-plugin-trust-"));
  workspace = join(root, "workspace");
  plugin = join(workspace, "plugins", "demo");
  await mkdir(join(plugin, ".zcode-plugin"), { recursive: true });
  await mkdir(join(plugin, "skills", "demo"), { recursive: true });
  await writeFile(
    join(plugin, ".zcode-plugin", "plugin.json"),
    JSON.stringify({ name: "demo", version: "1.0.0" }),
  );
  await writeFile(join(plugin, "skills", "demo", "SKILL.md"), "# demo");
});

afterEach(() => rm(root, { recursive: true, force: true }));

const BASE_CONFIG = {
  dirs: [],
  enabled: true,
  enabledPlugins: {},
  extraKnownMarketplaces: {},
  options: {},
  suppressedBuiltins: [],
};

async function discover(trusted: Array<{ pluginRoot: string; declarationDigest: string }>) {
  return discoverNodePlugins({
    config: BASE_CONFIG,
    storageRoot: join(root, "storage"),
    workingDirectory: workspace,
    workspacePlugins: { workspaceRoot: workspace, roots: [plugin], trusted },
    officialPluginsEnabledByDefault: new Set<string>(),
  });
}

describe("workspace plugin trust admission", () => {
  it("keeps an untrusted project plugin disabled and resolves no components", async () => {
    const outcome = await discover([]);
    const found = outcome.plugins.find((item) => item.name === "demo");
    expect(found).toBeDefined();
    expect(found?.enabled).toBe(false);
    expect(found?.workspaceTrust?.state).toBe("pending");
    expect(outcome.skillRoots).toHaveLength(0);
    expect(outcome.commandRoots).toHaveLength(0);
    expect(Object.keys(outcome.mcpServers)).toHaveLength(0);
    expect(outcome.hooks).toEqual({});
  });

  it("enables the plugin when the trusted digest matches", async () => {
    const inspected = await inspectWorkspacePluginRoot({ workspaceRoot: workspace, rootPath: plugin });
    expect(inspected).toBeDefined();
    const outcome = await discover([
      { pluginRoot: inspected!.pluginRoot, declarationDigest: inspected!.declarationDigest },
    ]);
    const found = outcome.plugins.find((item) => item.name === "demo");
    expect(found?.enabled).toBe(true);
    expect(found?.workspaceTrust?.state).toBe("trusted");
    expect(outcome.skillRoots.length).toBeGreaterThan(0);
  });

  it("falls back to pending when the declaration changes", async () => {
    const inspected = await inspectWorkspacePluginRoot({ workspaceRoot: workspace, rootPath: plugin });
    // 技能正文不参与摘要：信任保持。
    await writeFile(join(plugin, "skills", "demo", "SKILL.md"), "# changed");
    const stillTrusted = await discover([
      { pluginRoot: inspected!.pluginRoot, declarationDigest: inspected!.declarationDigest },
    ]);
    expect(stillTrusted.plugins.find((item) => item.name === "demo")?.enabled).toBe(true);

    // Hook 声明变化必须让旧摘要失效。
    const hooksDir = join(plugin, "hooks");
    await mkdir(hooksDir, { recursive: true });
    await writeFile(join(hooksDir, "hooks.json"), JSON.stringify({ hooks: {} }));
    const changed = await discover([
      { pluginRoot: inspected!.pluginRoot, declarationDigest: inspected!.declarationDigest },
    ]);
    const found = changed.plugins.find((item) => item.name === "demo");
    expect(found?.enabled).toBe(false);
    expect(found?.workspaceTrust?.state).toBe("pending");
  });
});

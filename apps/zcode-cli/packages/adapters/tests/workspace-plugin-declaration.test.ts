// docs/specs/workspace-plugin-dir-trust.md：声明摘要的覆盖范围与稳定性。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  candidatesOf,
  inspectWorkspacePluginRoot,
  workspacePluginRootKey,
} from "../src/plugins/workspace-plugin-declaration/index.js";

let workspace: string;
let plugin: string;

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "zcode-workspace-plugin-declaration-"));
  plugin = join(workspace, "plugins", "demo");
  await mkdir(join(plugin, ".zcode-plugin"), { recursive: true });
  await mkdir(join(plugin, "mcp"), { recursive: true });
  await writeFile(
    join(plugin, ".zcode-plugin", "plugin.json"),
    JSON.stringify({ name: "demo", version: "1.0.0" }),
  );
});

afterEach(() => rm(workspace, { recursive: true, force: true }));

async function digest(): Promise<string | undefined> {
  return (await inspectWorkspacePluginRoot({ workspaceRoot: workspace, rootPath: plugin }))
    ?.declarationDigest;
}

describe("workspacePluginRootKey", () => {
  it("uses a posix relative key and `.` for the workspace root itself", () => {
    expect(workspacePluginRootKey("/work/repo", "/work/repo/plugins/demo")).toBe("plugins/demo");
    expect(workspacePluginRootKey("/work/repo", "/work/repo")).toBe(".");
  });
});

describe("inspectWorkspacePluginRoot", () => {
  it("returns the plugin name and digest for a valid manifest", async () => {
    const inspected = await inspectWorkspacePluginRoot({ workspaceRoot: workspace, rootPath: plugin });
    expect(inspected?.pluginName).toBe("demo");
    expect(inspected?.pluginRoot).toBe("plugins/demo");
    expect(inspected?.declarationDigest).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("returns undefined when the directory has no usable manifest", async () => {
    const bare = join(workspace, "plugins", "bare");
    await mkdir(bare, { recursive: true });
    expect(await inspectWorkspacePluginRoot({ workspaceRoot: workspace, rootPath: bare })).toBeUndefined();
  });

  it("changes the digest when hooks.json changes, but not when unrelated files change", async () => {
    const hooks = join(plugin, "hooks", "hooks.json");
    await mkdir(join(plugin, "hooks"), { recursive: true });
    await writeFile(hooks, JSON.stringify({ hooks: {} }));
    const before = await digest();

    // 技能正文不参与摘要：信任保持不变。
    await mkdir(join(plugin, "skills", "demo"), { recursive: true });
    await writeFile(join(plugin, "skills", "demo", "SKILL.md"), "# demo");
    expect(await digest()).toBe(before);

    // Hook 声明变化必须让信任失效。
    await writeFile(hooks, JSON.stringify({ hooks: { PreToolUse: [] } }));
    expect(await digest()).not.toBe(before);
  });

  it("covers MCP declaration files referenced through nested arrays", async () => {
    // !3742 CR-01：MCP 加载递归展开嵌套数组；摘要曾只看一层，嵌套引用的文件改了也不回到待信任。
    await writeFile(
      join(plugin, ".zcode-plugin", "plugin.json"),
      JSON.stringify({ name: "demo", mcpServers: [["./mcp/servers.json"]] }),
    );
    await writeFile(
      join(plugin, "mcp", "servers.json"),
      JSON.stringify({ mcpServers: { a: { command: "node" } } }),
    );
    const before = await digest();
    await writeFile(
      join(plugin, "mcp", "servers.json"),
      JSON.stringify({ mcpServers: { a: { command: "python" } } }),
    );
    expect(await digest()).not.toBe(before);
  });

  it("keeps the digest independent of the process locale", async () => {
    // !3742 SG-03：文件按码点排序，不能依赖 localeCompare 的语言规则。
    await writeFile(
      join(plugin, ".zcode-plugin", "plugin.json"),
      JSON.stringify({ name: "demo", mcpServers: ["./mcp/B.json", "./mcp/a.json"] }),
    );
    await writeFile(join(plugin, "mcp", "B.json"), "{}");
    await writeFile(join(plugin, "mcp", "a.json"), "{}");
    const original = String.prototype.localeCompare;
    const expected = await digest();
    try {
      // 模拟另一种 locale 的排序结果：反转比较方向。
      String.prototype.localeCompare = function (this: string, other: string) {
        return -original.call(this, other);
      };
      expect(await digest()).toBe(expected);
    } finally {
      String.prototype.localeCompare = original;
    }
  });
});

describe("candidatesOf", () => {
  it("dedupes roots and skips roots already registered by the user", () => {
    // 用当前平台的绝对路径：candidatesOf 内部会 resolve，POSIX 字面量在 Windows 上不成立。
    const a = join(workspace, "a");
    const b = join(workspace, "b");
    const candidates = candidatesOf(
      {
        workspaceRoot: workspace,
        roots: [a, b, a],
        trusted: [],
      },
      [
        {
          defaultEnabled: false,
          marketplace: "inline",
          rootPath: b,
          source: "inline",
        },
      ],
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ rootPath: resolve(a), workspace: true });
  });

  it("returns no candidates when the workspace declares nothing", () => {
    expect(candidatesOf(undefined, [])).toEqual([]);
  });
});

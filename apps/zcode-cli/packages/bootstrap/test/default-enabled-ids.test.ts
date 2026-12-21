/**
 * Settings 默认启用集合与 official-plugin-definitions 的 defaultEnabled 机械对照。
 * 两处漂移会导致「设置里默认开的」和「seed 时默认开的」不一致（见
 * packages/shared/src/plugin-marketplaces.ts 与 official-plugin-definitions.ts 注释）。
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS as SHARED_IDS } from "@zcode/shared";
import { DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS as BOOTSTRAP_IDS } from "../src/app/official-plugin-definitions.js";

test("defaultEnabled：bootstrap 与 shared 默认启用集合一致", () => {
  const fromBootstrap = [...BOOTSTRAP_IDS].sort();
  const fromShared = [...SHARED_IDS].sort();
  assert.deepEqual(
    fromBootstrap,
    fromShared,
    `默认启用集合漂移。\n仅 bootstrap: ${fromBootstrap.filter((id) => !SHARED_IDS.has(id)).join(", ") || "(无)"}\n仅 shared: ${fromShared.filter((id) => !BOOTSTRAP_IDS.has(id)).join(", ") || "(无)"}`,
  );
});

test("defaultEnabled：综合审查技能已下线", () => {
  const id = "review-skills@zcode-plugins-official";
  assert.ok(!BOOTSTRAP_IDS.has(id), `bootstrap 仍默认启用 ${id}`);
  assert.ok(!SHARED_IDS.has(id), `shared 仍默认启用 ${id}`);
});

test("defaultEnabled：文件审查与识图工具恢复内置默认启用", () => {
  for (const name of ["file-tools", "ocr-tools", "dwg-tools"]) {
    const id = `${name}@zcode-plugins-official`;
    assert.ok(BOOTSTRAP_IDS.has(id), `bootstrap 未默认启用 ${id}`);
    assert.ok(SHARED_IDS.has(id), `shared 未默认启用 ${id}`);
  }
});

test("defaultEnabled：移出的插件不再默认启用", () => {
  // 2026-12-09 起这 6 个从内置移出，改由企业服务端市场按需安装。
  // 若它们又出现在默认启用集合里，说明内置清单被回滚了。
  for (const name of [
    "obsidian",
    "accounting-and-reporting",
    "research",
    "analytics",
    "visualize",
    "zcode-mcp-app-dev",
  ]) {
    const id = `${name}@zcode-plugins-official`;
    assert.ok(!BOOTSTRAP_IDS.has(id), `bootstrap 仍默认启用 ${id}`);
    assert.ok(!SHARED_IDS.has(id), `shared 仍默认启用 ${id}`);
  }
});

test("defaultEnabled：默认启用的官方插件 MCP 只用本地内置入口，不依赖 online 拉包或远端 URL", () => {
  const packagesRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  for (const id of BOOTSTRAP_IDS) {
    if (!id.endsWith("@zcode-plugins-official")) continue;
    const name = id.split("@")[0]!;
    const manifestPath = join(packagesRoot, `${name}-plugin`, ".zcode-plugin", "plugin.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      mcpServers?: Record<string, { type?: string; command?: string; args?: string[]; url?: string }>;
    };
    for (const [serverName, server] of Object.entries(manifest.mcpServers ?? {})) {
      assert.ok(
        server.type === undefined || server.type === "stdio",
        `默认插件 ${id} 的 MCP ${serverName} 不是本地 stdio：${server.type}`,
      );
      assert.equal(server.url, undefined, `默认插件 ${id} 的 MCP ${serverName} 不应配置远端 URL`);
      const command = (server.command ?? "").toLowerCase();
      assert.ok(
        !/^(npx|npm|pnpm|yarn|uvx|pip|pip3)(\.cmd|\.exe)?$/.test(command),
        `默认插件 ${id} 的 MCP ${serverName} 不应通过包管理器在线拉取：${command}`,
      );
      const argsText = (server.args ?? []).join(" ");
      assert.ok(
        !/https?:\/\//i.test(argsText),
        `默认插件 ${id} 的 MCP ${serverName} 参数不应包含远端地址：${argsText}`,
      );
    }
  }
});

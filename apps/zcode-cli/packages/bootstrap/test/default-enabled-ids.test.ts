/**
 * Settings 默认启用集合与 official-plugin-definitions 的 defaultEnabled 机械对照。
 * 两处漂移会导致「设置里默认开的」和「seed 时默认开的」不一致（见
 * packages/shared/src/plugin-marketplaces.ts 与 official-plugin-definitions.ts 注释）。
 */
import assert from "node:assert/strict";
import test from "node:test";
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

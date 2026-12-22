/**
 * 桌面端（Windows x64）交付打包。
 *
 * 只支持 win x64——这是当前唯一受支持的桌面平台（macOS/Linux 不再出包）。
 *
 * 流程（顺序固定，每一步都是上一步的前提）：
 *   1. prepare:agent-bundle（core + CLI bundle + 官方插件 + koffi/sharp/npm 运行时）
 *   2. 构建桌面产物（build:no-runtime-assets）
 *   3. 打包（bundle win x64 --skip-prepare --skip-build）
 *   4. 拷贝 exe/blockmap/latest.yml 到交付目录并更新 MANIFEST
 *
 * 为什么第 1 步必须是整包重建：`bundled-agents/<平台>/glm` 是 gitignored 的构建产物，
 * `dev:desktop` 会清空它并只 stage node-repl-host。只拷 zcode.cjs 会留下缺 CUA 插件与
 * koffi 的半成品，直到 electron-builder 的 afterPack 断言才失败（白等十几分钟）。
 * prepare:agent-bundle 内部按序重建 core/CLI，本脚本不再单独重建。
 */
import { copyFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { deliveryPaths, nodeMemoryEnv, paths, providerEnv } from "../lib/context.mjs";
import { run } from "../lib/exec.mjs";
import { updateManifest } from "../lib/manifest.mjs";

/**
 * 重建 CLI bundle（Web 镜像共用同一份产物）。
 *
 * 桌面目标不再单独调用——`prepare:agent-bundle` 内部已按序重建 core 与 CLI。
 */
export function buildCliBundle() {
  console.log("\n== 重建 CLI bundle（core → CLI） ==");
  run("pnpm", ["--dir", paths.corePackage, "build"], {
    label: "构建 @zcode/core（tsc）",
    env: providerEnv(),
  });
  run("pnpm", ["--dir", paths.cliPackage, "run", "build", "--", "--desktop-agent"], {
    label: "构建 CLI bundle（--desktop-agent）",
    env: providerEnv(),
  });
  if (!existsSync(paths.cliBundle)) throw new Error(`CLI bundle 缺失：${paths.cliBundle}`);
}

/**
 * 重建桌面内置 agent 目录（core → CLI → 官方插件 → koffi/sharp/npm 运行时）。
 *
 * 用整包重建替代「只重建 core + CLI 再拷 zcode.cjs」：后者依赖工作区里已有的
 * `bundled-agents/<平台>/glm` 残留产物，干净机器或跑过 dev:desktop 的机器上会缺 CUA 插件。
 */
export function stageDesktopAgentBundle() {
  console.log("\n== 1/4 重建桌面内置 agent 目录 ==");
  run("pnpm", ["--filter", "@zcode/desktop", "run", "prepare:agent-bundle"], {
    label: "prepare:agent-bundle",
    env: providerEnv(),
  });
}

/** 构建桌面产物（main/host/preload + renderer）。 */
export function buildDesktopArtifacts() {
  console.log("\n== 2/4 构建桌面产物 ==");
  run("pnpm", ["--filter", "@zcode/desktop", "run", "build:no-runtime-assets"], {
    label: "build:no-runtime-assets",
    env: providerEnv(nodeMemoryEnv()),
  });
}

/**
 * 打包 Windows x64 安装包。
 *
 * `--skip-prepare` 跳过运行时资产准备（会为 4 个平台构建 mock-cdn 组件，
 * 对 Windows 包无用且极慢）；`--skip-build` 跳过重复 build（上面已单独构建）。
 */
export function bundleDesktop() {
  console.log("\n== 3/4 打包 Windows x64 ==");
  run("node", ["scripts/bundle.mjs", "win", "x64", "--skip-prepare", "--skip-build"], {
    cwd: paths.desktopPackage,
    label: "bundle win x64",
    env: providerEnv(),
  });
}

/** 把安装包拷进交付目录并更新清单。 */
export async function publishDesktop({ version, deliveryRoot }) {
  console.log("\n== 4/4 交付 ==");
  const targetDir = deliveryPaths.desktop(deliveryRoot);
  await mkdir(targetDir, { recursive: true });
  const artifacts = [
    `Reactor-${version}-win-x64.exe`,
    `Reactor-${version}-win-x64.exe.blockmap`,
    "latest.yml",
  ];
  const published = [];
  for (const name of artifacts) {
    const source = join(paths.desktopPackage, "dist", name);
    if (!existsSync(source)) throw new Error(`打包产物缺失：${source}`);
    const target = join(targetDir, name);
    await copyFile(source, target);
    published.push(target);
    console.log(`  已交付 ${target}`);
  }
  const total = await updateManifest(deliveryRoot, published);
  console.log(`  MANIFEST 共 ${total} 项`);
  return published;
}

/** 桌面端完整打包。 */
export async function packageDesktop(options) {
  const { version, deliveryRoot } = options;
  process.env.REACTOR_RELEASE_STAGE =
    process.env.REACTOR_RELEASE_STAGE?.trim() || version.split(".").slice(0, 2).join(".");
  stageDesktopAgentBundle();
  if (!options.skipBuild) {
    buildDesktopArtifacts();
    bundleDesktop();
  }
  return publishDesktop({ version, deliveryRoot });
}

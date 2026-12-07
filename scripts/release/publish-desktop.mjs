#!/usr/bin/env node
/**
 * 把已构建的桌面安装包发布到交付目录。
 *
 * 用法：node scripts/release/publish-desktop.mjs
 *
 * 从 packages/desktop/dist 复制 exe / blockmap / latest.yml 到
 * `<交付根>/V<版本>/desktop/`，并更新该版本目录的 MANIFEST.sha256。
 * 交付根默认 `E:\工作\Reactor-版本更新`，可用 REACTOR_DELIVERY_ROOT 覆盖。
 */
import { copyFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { updateManifest } from "./lib/manifest.mjs";

const repoRoot = resolve(import.meta.dirname, "..", "..");
const version = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version;
const deliveryRoot = process.env.REACTOR_DELIVERY_ROOT?.trim() || "E:\\工作\\Reactor-版本更新";
const distDir = join(repoRoot, "packages", "desktop", "dist");
const versionDir = join(deliveryRoot, `V${version}`);
const desktopDir = join(versionDir, "desktop");

const artifacts = [
  `Reactor-${version}-win-x64.exe`,
  `Reactor-${version}-win-x64.exe.blockmap`,
  "latest.yml",
].map((name) => join(distDir, name));

for (const artifact of artifacts) {
  if (!existsSync(artifact)) throw new Error(`打包产物缺失：${artifact}`);
}

await mkdir(desktopDir, { recursive: true });
const published = [];
for (const artifact of artifacts) {
  const target = join(desktopDir, artifact.split(/[\\/]/).pop());
  await copyFile(artifact, target);
  published.push(target);
  console.log(`[publish] ${target}`);
}
const total = await updateManifest(versionDir, published);
console.log(`[publish] MANIFEST 共 ${total} 项 → ${versionDir}`);

#!/usr/bin/env node
/**
 * 重建交付目录的 MANIFEST.sha256（递归全量）。
 *
 * 用法：node scripts/release/update-manifest.mjs <交付版本目录>
 *
 * 与 publish-desktop.mjs 的增量更新互补：人工补文件（README、更新说明、资源包）
 * 之后用它刷新整份清单。路径按 UTF-8 原样写入，避免中文文件名变成 `?`。
 */
import { readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { manifestPath, updateManifest } from "./lib/manifest.mjs";

const root = process.argv[2] ? resolve(process.argv[2]) : "";
if (!root) {
  console.error("用法：node scripts/release/update-manifest.mjs <交付版本目录>");
  process.exit(1);
}

function collect(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "MANIFEST.sha256") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collect(path));
    else files.push(path);
  }
  return files;
}

const files = collect(root);
// 全量重建：先删旧清单，避免已删除/改名的文件残留。
rmSync(manifestPath(root), { force: true });
const total = await updateManifest(root, files);
console.log(`[manifest] ${total} 项 → ${join(root, "MANIFEST.sha256")}`);

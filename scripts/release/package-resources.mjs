#!/usr/bin/env node
/**
 * 独立资源包（Resource Pack）打包。
 *
 * 把体积大、跨版本基本不变的资产从主安装包剥离，打成
 * `Reactor-Resources-<appVersion>.zip`：
 *   bundled-preinstalled-tools / office-engines / wordcraft /
 *   file-tools / dwg-tools / knowledge-engines / engineering
 *
 * 运行时定位见 packages/shared/src/node/externalResources.ts
 * （默认 %LOCALAPPDATA%\Reactor\resources\current）。
 *
 * 用法：
 *   node scripts/release/package-resources.mjs [--out <dir>] [--platform win32-x64]
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

/** 找到 electron-builder 缓存里的 7za（Windows 打包机必有）；否则退回 PATH。 */
function resolveSevenZip() {
  const explicit = process.env.REACTOR_7ZA_PATH?.trim();
  if (explicit && existsSync(explicit)) return explicit;
  const cacheRoot = join(process.env.LOCALAPPDATA ?? "", "electron-builder", "Cache");
  if (existsSync(cacheRoot)) {
    for (const entry of readdirSync(cacheRoot)) {
      if (!entry.toLowerCase().startsWith("7zip")) continue;
      const binRoot = join(cacheRoot, entry);
      for (const inner of readdirSync(binRoot)) {
        const candidate = join(binRoot, inner, "bin", "7za.exe");
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return "7za";
}

const repoRoot = resolve(import.meta.dirname, "..", "..");
const args = process.argv.slice(2);
const readArg = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const platformKey =
  readArg("--platform") ??
  `${process.platform === "win32" ? "win32" : process.platform}-${process.arch}`;
const appVersion = JSON.parse(
  await import("node:fs").then((fs) => fs.readFileSync(join(repoRoot, "package.json"), "utf8")),
).version;
const outDir = resolve(
  readArg("--out") ??
    join(
      process.env.REACTOR_DELIVERY_ROOT?.trim() || "E:\\工作\\Reactor-版本更新",
      `V${appVersion}`,
      "resources",
    ),
);
const toolsRoot = join(repoRoot, "packages", "desktop", "bundled-tools", platformKey);
const engineeringRoot = join(
  repoRoot,
  "packages",
  "desktop",
  "bundled-agents",
  platformKey,
  "glm",
  "packages",
  "engineering",
);

/** 资源包内容：目录名 → 源目录。 */
const entries = [
  ["bundled-preinstalled-tools", join(toolsRoot, "bundled-preinstalled-tools")],
  ["office-engines", join(toolsRoot, "office-engines")],
  ["wordcraft", join(toolsRoot, "wordcraft")],
  ["file-tools", join(toolsRoot, "file-tools")],
  ["dwg-tools", join(toolsRoot, "dwg-tools")],
  ["knowledge-engines", join(toolsRoot, "knowledge-engines")],
  ["engineering", engineeringRoot],
];

const missing = entries.filter(([, source]) => !existsSync(source));
if (missing.some(([name]) => name !== "engineering")) {
  // engineering 属于 2.0，尚未构建时允许缺省；其余缺一不可，避免产出残缺资源包。
  throw new Error(`资源目录缺失：${missing.map(([name]) => name).join(", ")}`);
}

const stagingRoot = join(repoRoot, ".tmp-resource-pack", "Reactor-Resources");
rmSync(stagingRoot, { recursive: true, force: true });
mkdirSync(stagingRoot, { recursive: true });

const items = [];
for (const [name, source] of entries) {
  if (!existsSync(source)) continue;
  const target = join(stagingRoot, name);
  mkdirSync(target, { recursive: true });
  cpSync(source, target, { recursive: true });
  const fileCount = countFiles(target);
  items.push({ name, fileCount });
  console.log(`[resources] ${name} (${fileCount} files)`);
}

writeFileSync(
  join(stagingRoot, "manifest.json"),
  `${JSON.stringify({ appVersion, platform: platformKey, builtAt: new Date().toISOString(), items }, null, 2)}\n`,
  "utf8",
);

mkdirSync(outDir, { recursive: true });
const zipPath = join(outDir, `Reactor-Resources-${appVersion}.zip`);
rmSync(zipPath, { force: true });
// GNU tar 不能创建 zip，且会把盘符当远程主机；统一用 7za。
const sevenZip = resolveSevenZip();
const packed = spawnSync(sevenZip, ["a", "-tzip", "-mx=5", zipPath, "."], {
  cwd: stagingRoot,
  stdio: "inherit",
});
if (packed.status !== 0) throw new Error(`资源包压缩失败：7za exit ${packed.status}`);

const sizeMb = (statSync(zipPath).size / 1024 / 1024).toFixed(1);
console.log(`[resources] 完成 ${zipPath} (${sizeMb} MB)`);

// 现场安装脚本（无需 Node/管理员）：与 zip 放在一起分发。
const installerDir = join(repoRoot, "scripts", "release", "resource-installer");
for (const name of ["install-resources.ps1", "install-resources.cmd"]) {
  cpSync(join(installerDir, name), join(outDir, name));
  console.log(`[resources] 附带 ${name}`);
}

function countFiles(root) {
  let total = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    total += entry.isDirectory() ? countFiles(path) : 1;
  }
  return total;
}

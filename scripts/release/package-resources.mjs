#!/usr/bin/env node
/**
 * 独立资源包（Resource Pack）打包。
 *
 * 只装**体积上不可能随安装包一起发**的那一坨：LibreOffice / Pandoc / Poppler / QPDF
 * （约 602MB）。其余资产（office-engines / knowledge-engines / file-tools / dwg-tools /
 * wordcraft / Python 归档）默认由安装包内置——内网要求「装完即用」，拆包只会让能力倒退。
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

/**
 * 资源包内容：目录名 → 源目录（+ 可选的逐文件过滤）。
 *
 * 只剩 office 四件套的归档：Python 与其余组件都已随安装包内置。
 */
const entries = [
  {
    name: "bundled-preinstalled-tools",
    source: join(toolsRoot, "bundled-preinstalled-tools"),
    // Python 归档随安装包内置（工程技能与知识库的硬依赖），资源包不带它。
    include: (fileName) => !/^python-.*\.tar\.gz$/.test(fileName),
  },
];

const missing = entries.filter(({ source }) => !existsSync(source));
if (missing.length > 0) {
  // 缺一不可：产出残缺资源包比打包失败更难排查。
  throw new Error(`资源目录缺失：${missing.map(({ name }) => name).join(", ")}`);
}

const stagingRoot = join(repoRoot, ".tmp-resource-pack", "Reactor-Resources");
rmSync(stagingRoot, { recursive: true, force: true });
mkdirSync(stagingRoot, { recursive: true });

const items = [];
for (const entry of entries) {
  const target = join(stagingRoot, entry.name);
  mkdirSync(target, { recursive: true });
  cpSync(entry.source, target, {
    recursive: true,
    ...(entry.include
      ? {
          filter: (source) => {
            const fileName = source.split(/[\\/]/).pop() ?? "";
            if (!fileName || !/\.[a-z0-9]+$/i.test(fileName)) return true; // 目录或未知后缀：保留
            return entry.include(fileName);
          },
        }
      : {}),
  });
  const fileCount = countFiles(target);
  items.push({ name: entry.name, fileCount });
  console.log(`[resources] ${entry.name} (${fileCount} files)`);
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

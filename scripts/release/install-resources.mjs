#!/usr/bin/env node
/**
 * 安装/升级独立资源包。
 *
 * 用法：node scripts/release/install-resources.mjs <Reactor-Resources-*.zip>
 *
 * 解压到 %LOCALAPPDATA%\Reactor\resources\current（macOS/Linux 对应用户目录），
 * 校验 manifest.json 后原子替换旧目录；尺寸与打包脚本对应。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const zipPath = process.argv[2] ? resolve(process.argv[2]) : "";
if (!zipPath || !existsSync(zipPath)) {
  console.error("用法：node scripts/release/install-resources.mjs <Reactor-Resources-*.zip>");
  process.exit(1);
}

function resolveTargetRoot() {
  const explicit = process.env.REACTOR_RESOURCES_ROOT?.trim();
  if (explicit) return explicit;
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA?.trim();
    if (!base) throw new Error("缺少 LOCALAPPDATA，无法确定资源包安装位置");
    return join(base, "Reactor", "resources", "current");
  }
  if (process.platform === "darwin") {
    return join(
      process.env.HOME ?? "",
      "Library",
      "Application Support",
      "Reactor",
      "resources",
      "current",
    );
  }
  const dataHome =
    process.env.XDG_DATA_HOME?.trim() || join(process.env.HOME ?? "", ".local", "share");
  return join(dataHome, "Reactor", "resources", "current");
}

/** 与 package-resources.mjs 相同：Windows 用 7za，Unix 用 unzip。 */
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

const targetRoot = resolveTargetRoot();
const staging = `${targetRoot}.installing`;
rmSync(staging, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });

const extracted =
  process.platform === "win32"
    ? spawnSync(resolveSevenZip(), ["x", zipPath, `-o${staging}`, "-y"], { stdio: "inherit" })
    : spawnSync("unzip", ["-o", zipPath, "-d", staging], { stdio: "inherit" });
if (extracted.status !== 0) throw new Error(`解压失败：exit ${extracted.status}`);

const manifestPath = join(staging, "manifest.json");
if (!existsSync(manifestPath)) throw new Error("资源包缺少 manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
console.log(`[resources] 安装 ${manifest.appVersion}（${manifest.platform}）`);

rmSync(targetRoot, { recursive: true, force: true });
mkdirSync(dirname(targetRoot), { recursive: true });
renameSync(staging, targetRoot);
console.log(`[resources] 完成 → ${targetRoot}`);

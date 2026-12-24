#!/usr/bin/env node
/**
 * 把「安装包服务器地址注入工具」打成一个离线可迁移的单文件 exe。
 *
 * 包内自带：Node 运行时 + 可视化界面 + 后处理脚本 + NSIS 编译器（makensis）+ 壳图标，
 * 目标机器（离线内网）不需要装 Node、不需要 electron-builder 缓存、不需要联网，双击即用。
 *
 * 运行方式：双击后自解压到 %LOCALAPPDATA%\ReactorInstallerPatcher（首次十几秒，同版本后续秒开），
 * 弹出一个 console 窗口跑本地界面服务并自动打开浏览器；页面点「退出工具」或关掉 console 窗口后退出。
 *
 * 用法：
 *   node scripts/build-installer-patcher-bundle.mjs
 *   node scripts/build-installer-patcher-bundle.mjs --out <输出.exe> --node <node.exe> --keep-staging
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const DEFAULT_OUT = join(REPO_ROOT, "packages", "desktop", "dist", "Reactor-安装包地址注入工具.exe");
const ICON_PATH = join(REPO_ROOT, "packages", "desktop", "build", "icon_installer.ico");
const TOOL_FILES = [
  "patch-installer-server-url.mjs",
  "patch-installer-server-url-ui.mjs",
  "patch-installer-server-url-ui.html",
];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--keep-staging") {
      args.keepStaging = true;
      continue;
    }
    if (token === "--help" || token === "-h") {
      args.help = true;
      continue;
    }
    if (!token.startsWith("--")) throw new Error(`无法识别的参数: ${token}`);
    const key = token.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    const value = argv[i + 1];
    if (value == null || value.startsWith("--")) throw new Error(`参数 ${token} 缺少取值`);
    args[key] = value;
    i += 1;
  }
  return args;
}

function nsisEscape(value) {
  return String(value).replace(/\$/g, "$$$$").replace(/"/g, '$\\"');
}

/** 递归找 makensis.exe（和 patch-installer-server-url.mjs 里的逻辑一致）。 */
function findFileUnder(rootDir, fileName, depth = 0) {
  if (depth > 4 || !existsSync(rootDir)) return undefined;
  let entries;
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === fileName) return join(rootDir, entry.name);
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const hit = findFileUnder(join(rootDir, entry.name), fileName, depth + 1);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** 找到一套可用的 NSIS（目录里要有 makensis.exe 以及 Stubs/Include 等）。 */
function resolveNsisRoot() {
  const candidates = [];
  const pathHit = spawnSync("where.exe", ["makensis.exe"], { encoding: "utf8", windowsHide: true });
  if (pathHit.status === 0) {
    const first = pathHit.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (first) candidates.push(first);
  }
  const cacheRoots = [
    process.env.ELECTRON_BUILDER_CACHE,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "electron-builder", "Cache") : undefined,
    join(process.env.HOME || process.env.USERPROFILE || "", ".cache", "electron-builder"),
  ].filter(Boolean);
  for (const root of cacheRoots) {
    const hit = findFileUnder(root, "makensis.exe");
    if (hit) candidates.push(hit);
  }
  for (const makensis of candidates) {
    const dir = dirname(makensis);
    const root = basename(dir).toLowerCase() === "bin" ? dirname(dir) : dir;
    if (existsSync(join(root, "Stubs")) && existsSync(join(root, "Include"))) return root;
  }
  throw new Error("找不到可用的 NSIS（makensis.exe 及 Stubs/Include）：先跑过一次 electron-builder 打包，或用 ELECTRON_BUILDER_CACHE 指定");
}

/** 找一份可打包走的 node.exe：--node → %LOCALAPPDATA%\\Programs\\node-v*（取最新）→ 当前进程的 node。 */
function resolveNodeExe(explicitPath) {
  const candidates = [];
  if (explicitPath) candidates.push(resolve(explicitPath));
  const programsDir = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs") : undefined;
  if (programsDir && existsSync(programsDir)) {
    const nodeDirs = readdirSync(programsDir)
      .filter((name) => /^node-v\d/i.test(name))
      .sort()
      .reverse();
    for (const dir of nodeDirs) candidates.push(join(programsDir, dir, "node.exe"));
  }
  if (process.versions.node) candidates.push(process.execPath);
  for (const candidate of candidates) {
    if (!candidate || !existsSync(candidate)) continue;
    const check = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
    if (check.status === 0) return candidate;
  }
  throw new Error("找不到可用的 node.exe");
}

function buildBundleNsi({ outFile, stagingDir, iconFile, buildId }) {
  // 解压到 %LOCALAPPDATA%\ReactorInstallerPatcher（每用户目录，不需要管理员权限）：
  // 第一次解压需要十几秒（LZMA 解 94MB），之后只要版本没变就直接秒开。
  const installDir = "$LOCALAPPDATA\\ReactorInstallerPatcher";
  const lines = [
    "\uFEFFUnicode true",
    `Name "${nsisEscape("Reactor 安装包地址注入工具")}"`,
    `Caption "${nsisEscape("Reactor 安装包地址注入工具")}"`,
    `OutFile "${nsisEscape(outFile)}"`,
    `Icon "${nsisEscape(iconFile)}"`,
    "RequestExecutionLevel user",
    "SetCompressor /SOLID lzma",
    "ShowInstDetails nevershow",
    "AutoCloseWindow true",
    "Page instfiles",
    "",
    'Section "Run"',
    `  SetOutPath "${installDir}\\app"`,
    `  IfFileExists "${installDir}\\bundle.version" 0 do_extract`,
    `    FileOpen $0 "${installDir}\\bundle.version" r`,
    "    FileRead $0 $1",
    "    FileClose $0",
    `    StrCmp $1 "${buildId}" launch do_extract`,
    "do_extract:",
    "  SetOverwrite on",
    `  File /r "${nsisEscape(join(stagingDir, "*.*"))}"`,
    `  FileOpen $0 "${installDir}\\bundle.version" w`,
    `  FileWrite $0 "${buildId}"`,
    "  FileClose $0",
    "launch:",
    "  HideWindow",
    `  ExecWait '"${installDir}\\app\\node.exe" "${installDir}\\app\\scripts\\patch-installer-server-url-ui.mjs"' $0`,
    "SectionEnd",
    "",
  ];
  return lines.join("\r\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("用法: node scripts/build-installer-patcher-bundle.mjs [--out <输出.exe>] [--node <node.exe>] [--keep-staging]");
    return;
  }
  const outFile = resolve(args.out ?? DEFAULT_OUT);
  mkdirSync(dirname(outFile), { recursive: true });

  const nodeExe = resolveNodeExe(args.node);
  const nsisRoot = resolveNsisRoot();
  const makensis = existsSync(join(nsisRoot, "Bin", "makensis.exe"))
    ? join(nsisRoot, "Bin", "makensis.exe")
    : join(nsisRoot, "makensis.exe");
  if (!existsSync(ICON_PATH)) throw new Error(`缺少图标文件: ${ICON_PATH}`);

  const stagingDir = mkdtempSync(join(tmpdir(), "reactor-patcher-bundle-"));
  mkdirSync(join(stagingDir, "scripts"), { recursive: true });
  for (const file of TOOL_FILES) {
    const src = join(SCRIPT_DIR, file);
    if (!existsSync(src)) throw new Error(`缺少工具文件: ${src}`);
    cpSync(src, join(stagingDir, "scripts", file));
  }
  cpSync(nodeExe, join(stagingDir, "node.exe"));
  // NSIS 只要 Windows 部分（去掉 linux/mac 子目录，省 1.5MB）
  cpSync(nsisRoot, join(stagingDir, "nsis"), {
    recursive: true,
    filter: (source) => !/[\\/](linux|mac|\.DS_Store)$/i.test(source),
  });
  mkdirSync(join(stagingDir, "packages", "desktop", "build"), { recursive: true });
  cpSync(ICON_PATH, join(stagingDir, "packages", "desktop", "build", "icon_installer.ico"));

  const nsiPath = join(tmpdir(), `reactor-patcher-bundle-${process.pid}.nsi`);
  const buildId = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  writeFileSync(nsiPath, buildBundleNsi({ outFile, stagingDir, iconFile: ICON_PATH, buildId }), "utf8");

  console.log(`[1/2] 已准备打包目录: ${stagingDir}`);
  console.log(`      node: ${nodeExe}`);
  console.log(`      nsis: ${nsisRoot}`);
  console.log(`[2/2] 正在压缩编译单文件 exe（LZMA，可能需要半分钟左右）...`);
  const startedAt = Date.now();
  const compiled = spawnSync(makensis, ["/V2", nsiPath], { encoding: "utf8", windowsHide: true });
  const elapsedMs = Date.now() - startedAt;
  if (compiled.status !== 0) {
    const detail = [compiled.stdout, compiled.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`makensis 编译失败 (exit=${compiled.status})\n${detail}`);
  }
  if (!existsSync(outFile)) throw new Error(`makensis 返回成功但未生成产物: ${outFile}`);

  rmSync(nsiPath, { force: true });
  if (!args.keepStaging) {
    rmSync(stagingDir, { recursive: true, force: true });
  } else {
    console.log(`      （--keep-staging 保留了打包目录: ${stagingDir}）`);
  }

  const stat = statSync(outFile);
  console.log("完成 ✓");
  console.log(`  输出文件 : ${outFile} (${(stat.size / 1024 / 1024).toFixed(1)} MB)`);
  console.log(`  生成耗时 : ${(elapsedMs / 1000).toFixed(1)} s`);
}

try {
  main();
} catch (error) {
  console.error(`[error] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
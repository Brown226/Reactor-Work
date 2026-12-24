#!/usr/bin/env node
/**
 * Reactor 安装包「服务端地址预置」后处理工具（壳方案，不重压、不改原安装包）。
 *
 * 用法：
 *   node scripts/patch-installer-server-url.mjs --in <安装包.exe> --url <http(s)://host:port>
 *   node scripts/patch-installer-server-url.mjs --in <安装包.exe> --url <...> --out <输出.exe>
 *
 * 产物是一个 NSIS 壳 exe（= 原始安装包字节 + 几 KB 壳脚本，编译期不压缩、几秒出包）：
 *   1. 写入 %APPDATA%\睿核智伴\server-preset.json  {"serverUrl":"<url>"}
 *   2. 把内嵌的原始安装包解到临时目录并正常启动（原安装包一个字节都不改，
 *      签名 / blockmap / latest.yml 全部不受影响）
 *   3. 桌面端启动时读取 server-preset.json，把「服务端地址」预填进登录页（仍可编辑）
 *
 * 选项：
 *   --in <path>        原始安装包（Reactor-x.y.z-win-x64.exe）
 *   --url <url>        预置的服务端地址，必须 http:// 或 https:// 开头
 *   --out <path>       输出路径；默认 <in 同目录>\<原名>-patched.exe
 *   --icon <path>      壳的图标；默认 packages/desktop/build/icon_installer.ico
 *   --app-dir <name>   %APPDATA% 下的应用目录名；默认“睿核智伴”（正式版）
 *   --makensis <path>  指定 makensis.exe；默认从 PATH / electron-builder 缓存里找
 *   --keep-temp        保留临时目录（排查用）
 *   --help             显示帮助
 *
 * 依赖：Node 18+ 与 NSIS 3 的 makensis（electron-builder 打包缓存里自带，离线可用）。
 */

import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const DEFAULT_ICON = join(REPO_ROOT, "packages", "desktop", "build", "icon_installer.ico");
const DEFAULT_APP_DIR = "睿核智伴";
const PRESET_FILE_NAME = "server-preset.json";

function printHelp() {
  console.log(
    [
      "用法: node scripts/patch-installer-server-url.mjs --in <安装包.exe> --url <http(s)://host:port> [选项]",
      "",
      "  --in <path>        原始安装包（必填）",
      "  --url <url>        预置的服务端地址，必须 http:// 或 https:// 开头（必填）",
      "  --out <path>       输出路径；默认 <in 同目录>\\<原名>-patched.exe",
      "  --icon <path>      壳图标；默认 packages/desktop/build/icon_installer.ico",
      "  --app-dir <name>   %APPDATA% 下的应用目录名；默认“睿核智伴”",
      "  --makensis <path>  指定 makensis.exe",
      "  --keep-temp        保留临时目录",
      "  --help             显示本帮助",
    ].join("\n"),
  );
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
      continue;
    }
    if (token === "--keep-temp") {
      args.keepTemp = true;
      continue;
    }
    if (!token.startsWith("--")) {
      throw new Error(`无法识别的参数: ${token}`);
    }
    // `--app-dir` 这类带连字符的参数统一转成 camelCase（appDir）
    const key = token.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    const value = argv[i + 1];
    if (value == null || value.startsWith("--")) {
      throw new Error(`参数 ${token} 缺少取值`);
    }
    args[key] = value;
    i += 1;
  }
  return args;
}

/** NSIS 字符串转义：$ 是变量前缀；反斜杠不是转义符，无需处理。 */
function nsisEscape(value) {
  return String(value).replace(/\$/g, "$$$$").replace(/"/g, '$\\"');
}

function normalizeServerUrl(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) throw new Error("--url 不能为空");
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`--url 不是合法地址: ${trimmed}（需要形如 http://10.0.0.5:8791）`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`--url 只支持 http:// 或 https://，收到: ${parsed.protocol}`);
  }
  if (!parsed.hostname) throw new Error(`--url 缺少主机名: ${trimmed}`);
  // 保持用户书写形式（例如不带尾斜杠）；非 ASCII 内容才退回 URL 规范化结果。
  // eslint-disable-next-line no-control-regex
  const isPlainAscii = /^[\x21-\x7e]+$/.test(trimmed) && !/["\\]/.test(trimmed);
  return isPlainAscii ? trimmed : parsed.href;
}

function isPeFile(filePath) {
  let fd;
  try {
    fd = openSync(filePath, "r");
    const header = Buffer.alloc(2);
    readSync(fd, header, 0, 2, 0);
    return header[0] === 0x4d && header[1] === 0x5a; // "MZ"
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* 忽略关闭失败 */
      }
    }
  }
}

/** 在目录里递归找 makensis.exe（electron-builder 缓存目录层级随版本略有差异）。 */
function findMakensisUnder(rootDir, depth = 0) {
  if (depth > 4 || !existsSync(rootDir)) return undefined;
  let entries;
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === "makensis.exe") {
      return join(rootDir, entry.name);
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory() && /^nsis/i.test(entry.name)) {
      const hit = findMakensisUnder(join(rootDir, entry.name), depth + 1);
      if (hit) return hit;
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !/^nsis/i.test(entry.name)) {
      const hit = findMakensisUnder(join(rootDir, entry.name), depth + 1);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** 找 makensis.exe：显式参数 → PATH → electron-builder 缓存（nsis-* 目录里自带）。 */
function findMakensis(explicitPath) {
  if (explicitPath) {
    if (!existsSync(explicitPath)) throw new Error(`--makensis 指定的文件不存在: ${explicitPath}`);
    return explicitPath;
  }
  const pathHit = spawnSync("where.exe", ["makensis.exe"], { encoding: "utf8", windowsHide: true });
  if (pathHit.status === 0) {
    const first = pathHit.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (first) return first;
  }
  // 便携包（build-installer-patcher-bundle.mjs 打出来的单 exe，解包目录里 scripts/ 与 nsis/ 平级）自带的 NSIS
  for (const bundled of [join(REPO_ROOT, "nsis", "makensis.exe"), join(REPO_ROOT, "nsis", "Bin", "makensis.exe")]) {
    if (existsSync(bundled)) return bundled;
  }
  const cacheRoots = [
    process.env.ELECTRON_BUILDER_CACHE,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "electron-builder", "Cache") : undefined,
    join(process.env.HOME || process.env.USERPROFILE || "", ".cache", "electron-builder"),
  ].filter(Boolean);
  for (const root of cacheRoots) {
    const hit = findMakensisUnder(root);
    if (hit) return hit;
  }
  throw new Error(
    "找不到 makensis.exe：请先跑过一次 electron-builder 打包（缓存里自带 NSIS），或用 --makensis 指定路径",
  );
}

function buildNsiScript({ outFile, inFile, presetFile, iconFile, appDir }) {
  const appDirDefine = nsisEscape(appDir);
  const lines = [
    "\uFEFFUnicode true",
    `Name "${nsisEscape("Reactor 安装程序")}"`,
    `Caption "${nsisEscape("Reactor 安装程序")}"`,
    `OutFile "${nsisEscape(outFile)}"`,
    iconFile ? `Icon "${nsisEscape(iconFile)}"` : "",
    "RequestExecutionLevel user",
    "; 原安装包已压缩过，这里原样内嵌，避免再次压缩（这也是“秒级出包”的关键）",
    "SetCompress off",
    "ShowInstDetails nevershow",
    "AutoCloseWindow true",
    "Page instfiles",
    "",
    'Section "Install"',
    "  InitPluginsDir",
    "",
    "  ; 1) 写入预置地址：登录页「服务端地址」的初始值（仍可编辑）",
    `  CreateDirectory "$APPDATA\\${appDirDefine}"`,
    `  SetOutPath "$APPDATA\\${appDirDefine}"`,
    `  File "/oname=${PRESET_FILE_NAME}" "${nsisEscape(presetFile)}"`,
    "",
    "  ; 2) 解出内嵌的原始安装包并正常启动（原安装包字节未改动）",
    '  SetOutPath "$PLUGINSDIR"',
    `  File "/oname=Reactor-setup.exe" "${nsisEscape(inFile)}"`,
    "  ; 壳带 /S 运行时把 /S 透传给原安装包，方便脚本化静默部署",
    "  StrCpy $R0 '\"$PLUGINSDIR\\Reactor-setup.exe\"'",
    "  IfSilent silent_setup",
    "  Goto run_setup",
    "silent_setup:",
    "  StrCpy $R0 '\"$PLUGINSDIR\\Reactor-setup.exe\" /S'",
    "run_setup:",
    "  ; 等待原安装包（正常界面交互）结束；期间隐藏壳自己的进度窗，避免两个窗口叠在一起",
    "  HideWindow",
    "  ExecWait $R0 $0",
    "",
    "  ; 3) 清理临时副本（原安装包会自行清理自己的临时目录）",
    '  Delete "$PLUGINSDIR\\Reactor-setup.exe"',
    "SectionEnd",
    "",
  ];
  return lines.join("\r\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (!args.in) throw new Error("缺少 --in <安装包.exe>（--help 查看用法）");
  if (!args.url) throw new Error("缺少 --url <http(s)://host:port>（--help 查看用法）");

  const inFile = resolve(args.in);
  if (!existsSync(inFile)) throw new Error(`安装包不存在: ${inFile}`);
  const inStat = statSync(inFile);
  if (!inStat.isFile()) throw new Error(`--in 不是文件: ${inFile}`);
  if (!isPeFile(inFile)) throw new Error(`--in 不是 Windows 可执行文件（PE/MZ 头校验失败）: ${inFile}`);

  const serverUrl = normalizeServerUrl(args.url);
  const appDir = args.appDir ?? DEFAULT_APP_DIR;
  if (/[\\/:*?"<>|]/.test(appDir)) throw new Error(`--app-dir 含非法字符: ${appDir}`);

  const outFile = args.out
    ? resolve(args.out)
    : join(dirname(inFile), `${basename(inFile).replace(/\.exe$/i, "")}-patched.exe`);
  if (resolve(outFile) === resolve(inFile)) throw new Error("--out 不能与 --in 相同（避免覆盖原安装包）");
  mkdirSync(dirname(outFile), { recursive: true });

  const iconFile = args.icon ? resolve(args.icon) : DEFAULT_ICON;
  const iconOk = existsSync(iconFile) ? iconFile : undefined;
  if (!iconOk) console.warn(`[warn] 未找到图标文件，壳将使用 NSIS 默认图标: ${iconFile}`);

  const makensis = findMakensis(args.makensis);

  const workDir = mkdtempSync(join(tmpdir(), "reactor-preset-"));
  const presetPath = join(workDir, PRESET_FILE_NAME);
  const nsiPath = join(workDir, "stub.nsi");
  // 预置只写 serverUrl 一个字段；JSON 由 Node 以 UTF-8 写，NSIS 只是原样拷贝字节。
  writeFileSync(presetPath, `${JSON.stringify({ serverUrl }, null, 2)}\n`, "utf8");
  writeFileSync(
    nsiPath,
    buildNsiScript({ outFile, inFile, presetFile: presetPath, iconFile: iconOk, appDir }),
    "utf8",
  );

  const startedAt = Date.now();
  const result = spawnSync(makensis, ["/V2", nsiPath], { encoding: "utf8", windowsHide: true });
  const elapsedMs = Date.now() - startedAt;
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error(`makensis 编译失败 (exit=${result.status})\n${detail}\n临时目录: ${workDir}`);
  }

  if (!existsSync(outFile)) throw new Error(`makensis 返回成功但未生成产物: ${outFile}`);
  const outStat = statSync(outFile);

  if (!args.keepTemp) rmSync(workDir, { recursive: true, force: true });

  console.log("完成 ✓");
  console.log(`  预置地址 : ${serverUrl}`);
  console.log(`  写入位置 : %APPDATA%\\${appDir}\\${PRESET_FILE_NAME}（安装前由壳写入）`);
  console.log(`  原安装包 : ${inFile} (${(inStat.size / 1024 / 1024).toFixed(1)} MB，未改动)`);
  console.log(`  输出文件 : ${outFile} (${(outStat.size / 1024 / 1024).toFixed(1)} MB)`);
  console.log(`  生成耗时 : ${(elapsedMs / 1000).toFixed(1)} s`);
}

try {
  main();
} catch (error) {
  console.error(`[error] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
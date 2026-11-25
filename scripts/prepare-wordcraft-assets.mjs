#!/usr/bin/env node
/**
 * WordCraft CLI 的资产 staging（docs/plugins/2026-11-25-wordcraft-docx-editing-engine.md）。
 *
 * 目的：把 `wordcraft-cli` 作为 `docx` 技能「编辑已有文档」路由的命令级引擎带进发行包，
 * 产出只读资产树供 electron-builder 打进安装包：
 *   bundled-tools/win32-x64/wordcraft → resources/tools/wordcraft
 * 开发态由技能从 bundled-tools 直接解析（见 spec §5.2 的解析顺序）。
 *
 * **范围：只支持 Windows x64。** macOS / Linux 不在矩阵内——未实测的内容不进配置，
 * 避免"配置在、实际没验证"的半成品。其他平台跑本脚本会直接报错；文档技能检测不到
 * 引擎时回退到 OOXML 手术路径，不会因此中断任务。
 *
 * 固定策略（对齐 prepare-file-tools-assets.mjs / prepare-office-engines-assets.mjs）：
 * - **校验源是上游 release 的 SHA256SUMS.txt**，不用「首次 --record 一次就固化」：
 *   自记录只能防后续漂移，防不住第一次就抄错。压缩包 hash 不符立即失败。
 * - 只提取 CLI 与许可证文件。portable.zip 里还有 139,851,632 B 的 GUI `wordcraft.exe`，
 *   与本能力无关，必须排除，否则白占 ~140 MB。
 * - 内网构建：默认从 GitHub release 下载，仅适用于有外网的构建机；内网构建机用
 *   `--asset-dir <dir>` 从预置包读取，两种来源产出完全一致。不做运行时下载。
 *
 * 用法：
 *   node scripts/prepare-wordcraft-assets.mjs [--platform win32-x64] [--asset-dir <dir>] [--keep-cache]
 */

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { downloadFile, sha256OfFile } from "./lib/download-asset.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
const platformKey = readArg("--platform") ?? `${process.platform}-${process.arch}`;
const assetDirOverride = readArg("--asset-dir");
const keepCache = process.argv.includes("--keep-cache");

const WORDCRAFT_VERSION = "0.18.1";
const RELEASE_BASE = `https://github.com/storytold/wordcraft/releases/download/v${WORDCRAFT_VERSION}`;

/**
 * 平台 → 发布资产。**当前只支持 Windows x64**（产品决定，见 spec §5.1）。
 *
 * archiveSha256 取自上游 `SHA256SUMS.txt`（2026-11-25 核对，本地复算一致），
 * cliSha256 是解包后二进制的实测量值。两者都不允许空值：只收录真正跑通过的平台，
 * 未实测的 macOS / Linux 不进矩阵，避免"配置在、实际没验证"的半成品。
 */
const PLATFORM_ASSETS = {
  "win32-x64": {
    archive: `wordcraft-${WORDCRAFT_VERSION}-windows-x64-portable.zip`,
    archiveSha256: "257f670514057cb14967b88c85ac82d165da43ee7671e185acead61420af0389",
    cliName: "wordcraft-cli.exe",
    cliSha256: "30981622793de8ef7e1bda4aa577cef104527107b1f9fc89719208ab20081211",
  },
};

const SUPPORTED_PLATFORMS = Object.keys(PLATFORM_ASSETS);

/** 随包分发的许可证文件（包根目录，实测 v0.18.1 齐全）。 */
const LICENSE_PREFIXES = ["LICENSE-", "OFL-"];
const LICENSE_FILES = ["NOTICE", "ATTRIBUTION.md"];

function readArg(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return null;
  return process.argv[index + 1] ?? null;
}

/**
 * 解包。tar 必须在目标目录内用相对路径：Windows 自带 bsdtar 会把 "C:\..." 当远程主机名
 * （见 scripts/lib/download-asset.mjs 头注释的实测坑）。zip 先试 unzip，再回退 PowerShell。
 */
/**
 * 解压 portable.zip。先试 unzip，再回退 PowerShell Expand-Archive——
 * Windows 构建机上两者至少有一个可用，不额外引入 zip 依赖。
 */
function extractArchive(archive, dest) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });

  if (!archive.endsWith(".zip")) {
    throw new Error(`只支持 zip 资产（当前矩阵仅 Windows portable.zip）：${archive}`);
  }

  const unzip = spawnSync("unzip", ["-o", "-q", archive, "-d", dest], { stdio: "pipe" });
  if (unzip.status === 0) return;
  const ps = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`,
    ],
    { stdio: "pipe" },
  );
  if (ps.status === 0) return;
  throw new Error(`解包失败 ${archive}：unzip exit ${unzip.status}，Expand-Archive exit ${ps.status}`);
}

/** 在解包树里找 CLI：顶层目录名不固定（portable.zip 有 wordcraft-<ver>-<plat>/ 前缀）。 */
function findCli(root, cliName) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (entry.name === cliName && statSync(full).size > 1024 * 1024) return full;
    }
  }
  return null;
}

/** 许可证文件都在包根目录；按前缀/文件名匹配，不硬编码具体名单（字体会随上游增删）。 */
function collectLicenses(root) {
  const found = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      const matches =
        LICENSE_PREFIXES.some((prefix) => entry.name.startsWith(prefix)) ||
        LICENSE_FILES.includes(entry.name);
      if (matches) found.push(full);
    }
  }
  return found;
}

async function obtainArchive(asset) {
  // 1) 内网/离线：从预置目录取，同样校验 hash（不允许跳过）。
  if (assetDirOverride) {
    const local = join(resolve(assetDirOverride), asset.archive);
    if (!existsSync(local)) throw new Error(`--asset-dir 下缺少 ${asset.archive}`);
    const digest = sha256OfFile(local);
    if (digest !== asset.archiveSha256) {
      throw new Error(`离线资产 sha256 不匹配：${local}（${digest} ≠ ${asset.archiveSha256}）`);
    }
    return local;
  }
  // 2) 有外网的构建机：下载到缓存，重复构建不重复拉 118 MB。
  const cacheDir = join(repoRoot, ".tmp-wordcraft-assets", platformKey);
  const cached = join(cacheDir, asset.archive);
  if (existsSync(cached) && sha256OfFile(cached) === asset.archiveSha256) {
    process.stdout.write(`[wordcraft] 复用缓存 ${cached}\n`);
    return cached;
  }
  const url = `${RELEASE_BASE}/${asset.archive}`;
  process.stdout.write(`[wordcraft] 下载 ${url}\n`);
  // downloadFile 内部按 sha256 校验，不符即抛（禁止漂移）。
  await downloadFile([url], cached, { sha256: asset.archiveSha256, timeoutMs: 900_000 });
  return cached;
}

async function main() {
  const asset = PLATFORM_ASSETS[platformKey];
  if (!asset) {
    throw new Error(
      `WordCraft 引擎当前只随 Windows 桌面版分发，不支持 ${platformKey}` +
        `（支持 ${SUPPORTED_PLATFORMS.join(" / ")}）。其他平台请勿打包该资产：` +
        `docx 技能的 edit 路由检测不到引擎时会回退到 OOXML 手术路径。`,
    );
  }

  process.stdout.write(`[wordcraft] staging platform: ${platformKey}（v${WORDCRAFT_VERSION}）\n`);

  const archive = await obtainArchive(asset);
  const extractDir = join(repoRoot, ".tmp-wordcraft-assets", "extract", platformKey);
  extractArchive(archive, extractDir);

  const cliPath = findCli(extractDir, asset.cliName);
  if (!cliPath) {
    throw new Error(`解包树里找不到 ${asset.cliName}：${extractDir}`);
  }
  const cliSha256 = sha256OfFile(cliPath);
  if (asset.cliSha256 && cliSha256 !== asset.cliSha256) {
    throw new Error(`CLI 二进制 sha256 不匹配：${cliSha256} ≠ ${asset.cliSha256}`);
  }

  const outRoot = join(repoRoot, "packages", "desktop", "bundled-tools", platformKey, "wordcraft");
  rmSync(outRoot, { recursive: true, force: true });
  mkdirSync(outRoot, { recursive: true });

  const cliTarget = join(outRoot, asset.cliName);
  copyFileSync(cliPath, cliTarget);

  const licenses = collectLicenses(extractDir);
  if (!licenses.length) {
    throw new Error("解包树里没有许可证文件，拒绝分发（合规要求）");
  }
  for (const licensePath of licenses) {
    copyFileSync(licensePath, join(outRoot, basename(licensePath)));
  }

  const guiBytes = 139_851_632;
  const cliBytes = statSync(cliTarget).size;
  const assetsJson = join(repoRoot, "scripts", "wordcraft-assets.json");
  writeFileSync(
    assetsJson,
    `${JSON.stringify(
      {
        version: WORDCRAFT_VERSION,
        license: "MIT OR Apache-2.0",
        note: "压缩包 sha256 取自上游 release 的 SHA256SUMS.txt；cliSha256 为解包后二次校验，未实测平台为 null。",
        platforms: PLATFORM_ASSETS,
      },
      null,
      2,
    )}\n`,
  );

  process.stdout.write(
    `[wordcraft] staged → ${outRoot}\n` +
      `  CLI: ${asset.cliName} ${(cliBytes / 1024 / 1024).toFixed(1)} MiB (sha256 ${cliSha256.slice(0, 12)}…)\n` +
      `  许可证: ${licenses.length} 个\n` +
      `  已排除 GUI wordcraft.exe（约 ${(guiBytes / 1024 / 1024).toFixed(0)} MiB）\n`,
  );

  if (!keepCache) rmSync(extractDir, { recursive: true, force: true });
}

// 只在直接执行时 staging；被测试 import 时只取常量，不触发下载与写盘。
const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename);
if (invokedDirectly) await main();

export { PLATFORM_ASSETS, SUPPORTED_PLATFORMS, WORDCRAFT_VERSION };

#!/usr/bin/env node
/**
 * 预装工具归档的构建期 staging（内网部署）。
 *
 * 上游 `packages/desktop/src/preinstalled-tools/download.ts` 在运行时从
 * `https://cdn-zcode.z.ai/zcode/preinstalled-tools` 下载第三方工具运行时
 * （python / qpdf / pandoc / poppler / libreoffice，Windows x64 合计约 2.12 GB）。
 * 本仓库是纯内网部署，安装环境访问不到该 CDN，因此改为**构建期把归档打进安装包**：
 *
 *   .tmp-preinstalled/<resourceId>.tar.gz
 *     → packages/desktop/bundled-tools/<platformKey>/bundled-preinstalled-tools/<resourceId>.tar.gz
 *
 * 运行时 `download.ts` 先查这个目录（`findBundledArchive`），命中则本地拷贝并按 catalog
 * 的 sizeBytes / sha256 校验；未命中才回退 CDN。
 *
 * 与 `prepare-file-tools-assets.mjs` 的差别：那边从本工作区 node_modules 取 npm 依赖，
 * 这边取的是**第三方软件运行时**，制品不在仓库里，需要先在有网环境下载（见 --help）。
 *
 * 用法：
 *   node scripts/prepare-preinstalled-tools-assets.mjs                    # 用 .tmp-preinstalled 里已有的归档
 *   node scripts/prepare-preinstalled-tools-assets.mjs --fetch            # 先下载缺失的归档
 *   node scripts/prepare-preinstalled-tools-assets.mjs --platform win32-x64
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { copyFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const repoRoot = resolve(import.meta.dirname, "..");
const catalogPath = join(
  repoRoot,
  "packages",
  "desktop",
  "src",
  "preinstalled-tools",
  "catalog.json",
);
const sourceDir = join(repoRoot, ".tmp-preinstalled");
// 企业版不内置官方 cdn-zcode.z.ai：CDN 基址留空占位，默认只用 .tmp-preinstalled 里已下载的归档；
// 需要 --fetch 时由 ZCODE_PREINSTALLED_TOOLS_CDN_BASE_URL 显式提供内网 CDN 基址。
const CDN_BASE = process.env.ZCODE_PREINSTALLED_TOOLS_CDN_BASE_URL?.trim() || "";

const args = process.argv.slice(2);
const fetchMissing = args.includes("--fetch");
const platformArg = args.find((arg) => arg.startsWith("--platform="))?.split("=")[1];

function platformKey() {
  if (platformArg) return platformArg;
  const os = process.platform === "win32" ? "win32" : process.platform;
  const arch = process.arch === "x64" ? "x64" : process.arch;
  return `${os}-${arch}`;
}

/** catalog 里该平台需要打包的资源；一个工具在同一平台只命中一个资源。 */
function resolveTargetResources(key) {
  const [platform, arch] = key.split("-");
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
  const targets = [];
  for (const tool of catalog) {
    const resource = tool.resources.find((item) =>
      item.platforms.some((target) => target.platform === platform && target.arch === arch),
    );
    if (resource) targets.push({ toolId: tool.toolId, resource });
  }
  return targets;
}

async function sha256Of(path) {
  const hash = createHash("sha256");
  const stream = await import("node:fs").then((fs) => fs.createReadStream(path));
  await new Promise((ok, fail) => {
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", fail);
    stream.on("end", ok);
  });
  return hash.digest("hex");
}

async function download(url, target) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(target));
}

async function main() {
  const key = platformKey();
  const targets = resolveTargetResources(key);
  if (targets.length === 0) {
    console.log(`[preinstalled-tools] ${key} 没有 catalog 资源，跳过`);
    return;
  }
  const outDir = join(
    repoRoot,
    "packages",
    "desktop",
    "bundled-tools",
    key,
    "bundled-preinstalled-tools",
  );
  mkdirSync(outDir, { recursive: true });
  mkdirSync(sourceDir, { recursive: true });

  let staged = 0;
  let totalBytes = 0;
  for (const { toolId, resource } of targets) {
    const archiveName = `${resource.resourceId}.tar.gz`;
    const source = join(sourceDir, archiveName);
    const target = join(outDir, archiveName);

    if (!existsSync(source)) {
      if (!fetchMissing) {
        console.error(
          `[preinstalled-tools] 缺少 ${archiveName}；先在有网环境用 --fetch 下载，` +
            `或手工放到 ${sourceDir}`,
        );
        process.exitCode = 1;
        continue;
      }
      if (!CDN_BASE) {
        console.error(
          `[preinstalled-tools] 缺少 ${archiveName}；企业版未内置官方 CDN，` +
            `请手工放到 ${sourceDir}，或设置 ZCODE_PREINSTALLED_TOOLS_CDN_BASE_URL 后重试 --fetch`,
        );
        process.exitCode = 1;
        continue;
      }
      const url = `${CDN_BASE}/${resource.archive.path}`;
      console.log(`[preinstalled-tools] 下载 ${toolId}：${url}`);
      await download(url, source);
    }

    // 完整性：大小与 SHA-256 都必须与 catalog 一致，否则不打包（损坏的归档比缺失更难查）。
    const size = statSync(source).size;
    if (size !== resource.archive.sizeBytes) {
      console.error(
        `[preinstalled-tools] ${archiveName} 大小不符：${size} != ${resource.archive.sizeBytes}`,
      );
      process.exitCode = 1;
      continue;
    }
    const digest = await sha256Of(source);
    if (digest !== resource.archive.sha256) {
      console.error(`[preinstalled-tools] ${archiveName} SHA-256 不符`);
      process.exitCode = 1;
      continue;
    }

    if (existsSync(target) && statSync(target).size === size) {
      console.log(`[preinstalled-tools] 已就绪 ${toolId} (${(size / 1024 / 1024).toFixed(0)} MB)`);
    } else {
      await rm(target, { force: true });
      await copyFile(source, target);
      console.log(`[preinstalled-tools] 已 staged ${toolId} (${(size / 1024 / 1024).toFixed(0)} MB)`);
    }
    staged += 1;
    totalBytes += size;
  }
  console.log(
    `[preinstalled-tools] ${key}: ${staged}/${targets.length} 个资源，合计 ` +
      `${(totalBytes / 1024 / 1024 / 1024).toFixed(2)} GB → ${outDir}`,
  );
}

await main();

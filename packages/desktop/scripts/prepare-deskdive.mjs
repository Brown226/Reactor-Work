#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { getTargetPlatform } from "./target-platform.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopPackageRoot = resolve(scriptDir, "..");
const repoRoot = resolve(desktopPackageRoot, "..", "..");
const DESKDIVE_VENDOR_RELATIVE = "third-party/deskdive";
const DESKDIVE_MANIFEST_RELATIVE = `${DESKDIVE_VENDOR_RELATIVE}/manifest.json`;
const DESKDIVE_EXE_NAME = "deskdive.exe";
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

export function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function readDeskDiveManifest(repoRootPath = repoRoot) {
  const manifestPath = resolve(repoRootPath, DESKDIVE_MANIFEST_RELATIVE);
  if (!existsSync(manifestPath)) {
    throw new Error(`[prepare-deskdive] missing vendored manifest: ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest?.platform !== "win32" || manifest?.arch !== "x64") {
    throw new Error(
      `[prepare-deskdive] unsupported vendored platform: ${String(manifest?.platform)}/${String(manifest?.arch)}`,
    );
  }
  if (typeof manifest?.version !== "string" || !manifest.version.trim()) {
    throw new Error("[prepare-deskdive] manifest.version is required");
  }
  const exeSha256 = manifest?.sha256?.[DESKDIVE_EXE_NAME];
  if (typeof exeSha256 !== "string" || !SHA256_PATTERN.test(exeSha256)) {
    throw new Error(`[prepare-deskdive] manifest.sha256["${DESKDIVE_EXE_NAME}"] is invalid`);
  }
  if (!Array.isArray(manifest?.licenseFiles) || manifest.licenseFiles.length === 0) {
    throw new Error("[prepare-deskdive] manifest.licenseFiles is required");
  }
  return manifest;
}

/**
 * 把 third-party/deskdive/win32-x64 的已校验发布产物暂存到
 * packages/desktop/bundled-tools/win32-x64/deskdive，供 electron-builder 打进
 * resources/tools/deskdive。
 */
export function stageVendoredDeskDiveAssets({
  repoRootPath = repoRoot,
  outputRoot = resolve(desktopPackageRoot, "bundled-tools"),
  targetPlatform = getTargetPlatform(),
  log = console.log,
} = {}) {
  if (targetPlatform.os !== "win32" || targetPlatform.arch !== "x64") {
    log(`[prepare-deskdive] skip unsupported platform: ${targetPlatform.os}/${targetPlatform.arch}`);
    return { skipped: true };
  }

  const manifest = readDeskDiveManifest(repoRootPath);
  const sourceRoot = resolve(repoRootPath, DESKDIVE_VENDOR_RELATIVE, manifest.path ?? "win32-x64");
  const sourceExe = resolve(sourceRoot, DESKDIVE_EXE_NAME);
  if (!existsSync(sourceExe)) {
    throw new Error(`[prepare-deskdive] missing vendored executable: ${sourceExe}`);
  }
  const actualSourceSha256 = sha256File(sourceExe);
  const expectedSha256 = manifest.sha256[DESKDIVE_EXE_NAME].toLowerCase();
  if (actualSourceSha256 !== expectedSha256) {
    throw new Error(
      `[prepare-deskdive] vendored executable SHA-256 mismatch: expected ${expectedSha256}, received ${actualSourceSha256}`,
    );
  }
  for (const licenseEntry of manifest.licenseFiles) {
    const licensePath = resolve(sourceRoot, licenseEntry);
    if (!existsSync(licensePath)) {
      throw new Error(`[prepare-deskdive] missing vendored license asset: ${licensePath}`);
    }
  }

  const outputDir = resolve(outputRoot, targetPlatform.key, "deskdive");
  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(outputDir, { recursive: true });
  copyFileSync(sourceExe, resolve(outputDir, DESKDIVE_EXE_NAME));
  for (const licenseEntry of manifest.licenseFiles) {
    const sourcePath = resolve(sourceRoot, licenseEntry);
    const targetPath = resolve(outputDir, licenseEntry);
    if (existsSync(sourcePath) && !existsSync(dirname(targetPath))) {
      mkdirSync(dirname(targetPath), { recursive: true });
    }
    cpSync(sourcePath, targetPath, { recursive: true });
  }
  const stagedSha256 = sha256File(resolve(outputDir, DESKDIVE_EXE_NAME));
  if (stagedSha256 !== expectedSha256) {
    throw new Error(
      `[prepare-deskdive] staged executable SHA-256 mismatch: expected ${expectedSha256}, received ${stagedSha256}`,
    );
  }
  writeFileSync(
    resolve(outputDir, "SOURCES.json"),
    `${JSON.stringify(
      {
        schema: 1,
        name: "deskdive",
        version: manifest.version,
        platform: manifest.platform,
        arch: manifest.arch,
        source: manifest.source,
        archive: manifest.archive,
        archiveSha256: manifest.archiveSha256,
        sha256: manifest.sha256,
        licenseFiles: manifest.licenseFiles,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  log(
    `[prepare-deskdive] staged DeskDive ${manifest.version} ${targetPlatform.os}/${targetPlatform.arch} -> ${outputDir}`,
  );
  return { skipped: false, outputDir, version: manifest.version, sha256: stagedSha256 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const releaseStage = (process.env.REACTOR_RELEASE_STAGE ?? "latest").trim().toLowerCase();
  const releaseStageOrder = ["1.5", "1.6", "1.7", "1.7.5", "1.8", "1.9", "2.0", "2.1"];
  const stageAtLeast = (min) =>
    releaseStage === "latest" ||
    (releaseStageOrder.includes(releaseStage) &&
      releaseStageOrder.indexOf(releaseStage) >= releaseStageOrder.indexOf(min));
  if (stageAtLeast("1.6")) {
    stageVendoredDeskDiveAssets();
  } else {
    console.log("[prepare-deskdive] skip: release stage is below 1.6");
  }
}

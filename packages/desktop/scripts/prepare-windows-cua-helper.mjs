#!/usr/bin/env node

import process from "node:process";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  prepareWindowsCuaHelperAssets,
  resolveWindowsCuaHelperSourceRoot,
  stagePackagedWindowsCuaHelperAssets,
} from "./windows-cua-helper-assets.mjs";
import { isRealComputerUseProducerInstalled } from "./computer-use-producer.mjs";
import {
  hasVendoredWindowsCuaHelper,
  resolveVendoredWindowsCuaHelperRoot,
} from "./zcode-cua-runtime-vendor.mjs";
import { getTargetPlatform } from "./target-platform.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopPackageRoot = resolve(scriptDir, "..");
const repoRoot = resolve(desktopPackageRoot, "..", "..");
const servicesPackageRoot = resolve(desktopPackageRoot, "..", "services");
const targetPlatform = getTargetPlatform();
const releaseStage = (process.env.REACTOR_RELEASE_STAGE ?? "latest").trim().toLowerCase();
const releaseStageOrder = ["1.5", "1.6", "1.7", "1.7.5", "1.8", "1.9", "2.0", "2.1"];
const stageAtLeast = (min) =>
  releaseStage === "latest" ||
  (releaseStageOrder.includes(releaseStage) &&
    releaseStageOrder.indexOf(releaseStage) >= releaseStageOrder.indexOf(min));

if (targetPlatform.os !== "win32") {
  console.log("[prepare-windows-cua-helper] skip unsupported platform");
  process.exit(0);
}

if (!stageAtLeast("1.6")) {
  console.log("[prepare-windows-cua-helper] skip: release stage is below 1.6");
  process.exit(0);
}

const desktopPackage = JSON.parse(
  await readFile(resolve(desktopPackageRoot, "package.json"), "utf8"),
);
const electronVersion = desktopPackage.devDependencies.electron;
const hasRealProducer = isRealComputerUseProducerInstalled({ desktopPackageRoot });

if (hasRealProducer) {
  const sourceRoot = await resolveWindowsCuaHelperSourceRoot({
    runtimePackageDir: process.env.ZCODE_CUA_HELPER_RUNTIME_PACKAGE_DIR,
    devRoot: process.env.ZCODE_CUA_DEV_ROOT,
    servicesPackageRoot,
  });
  const result = await prepareWindowsCuaHelperAssets({
    sourceRoot,
    outputRoot: resolve(desktopPackageRoot, "bundled-tools"),
    targetPlatform,
    electronVersion,
  });
  console.log(
    `[prepare-windows-cua-helper] staged ${result.manifest.packageVersion} ${result.manifest.platform}/${result.manifest.arch} PE=0x${result.peMachine.toString(16)} -> ${result.outputDir}`,
  );
  process.exit(0);
}

if (hasVendoredWindowsCuaHelper({ repoRoot, arch: targetPlatform.arch })) {
  const sourceRoot = resolveVendoredWindowsCuaHelperRoot({
    repoRoot,
    arch: targetPlatform.arch,
  });
  const result = await stagePackagedWindowsCuaHelperAssets({
    sourceRoot,
    outputRoot: resolve(desktopPackageRoot, "bundled-tools"),
    targetPlatform,
    electronVersion,
  });
  console.log(
    `[prepare-windows-cua-helper] staged vendored ${result.manifest.packageVersion} ${result.manifest.platform}/${result.manifest.arch} PE=0x${result.peMachine.toString(16)} -> ${result.outputDir}`,
  );
  process.exit(0);
}

console.log(
  "[prepare-windows-cua-helper] skip: no real Computer Use producer and no vendored win32-x64 cua-helper assets",
);

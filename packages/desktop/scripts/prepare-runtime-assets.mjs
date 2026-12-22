#!/usr/bin/env node

import process from "node:process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveNativeSearchReleasePlan } from "../../../scripts/native-search-tools-config.mjs";
import { runCommand } from "../../../scripts/spawn-command.mjs";
import { getTargetPlatform } from "./target-platform.mjs";
import { isRealComputerUseProducerInstalled } from "./computer-use-producer.mjs";
import { hasVendoredWindowsCuaHelper } from "./zcode-cua-runtime-vendor.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");
const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const target = getTargetPlatform();
const releaseStage = (process.env.REACTOR_RELEASE_STAGE ?? "latest").trim().toLowerCase();
const releaseStageOrder = ["1.5", "1.6", "1.7", "1.7.5", "1.8", "1.9", "2.0", "2.1"];
const stageAtLeast = (min) =>
  releaseStage === "latest" ||
  (releaseStageOrder.includes(releaseStage) &&
    releaseStageOrder.indexOf(releaseStage) >= releaseStageOrder.indexOf(min));
const computerControlIncluded = stageAtLeast("1.6");
const nativeSearchReleasePlan = resolveNativeSearchReleasePlan({
  platform: target.os,
  arch: target.arch,
});
// Windows Chrome 导入入口未启用，默认构建继续编译 helper 会增加 CI 时间和发布签名面。
// 保留显式开关，后续恢复入口时仍可复用既有原生实现和供应链校验。
const shouldPrepareWindowsBrowserImportHelper =
  target.os === "win32" && process.env.ZCODE_ENABLE_WINDOWS_BROWSER_IMPORT === "1";
// Windows Computer Use Helper 由真实 producer 或 vendored 官方运行时提供；
// 开源占位包且没有 vendored Helper 时跳过准备。
const repoRoot = resolve(desktopRoot, "..", "..");
const shouldPrepareWindowsCuaHelper =
  computerControlIncluded &&
  target.os === "win32" &&
  (isRealComputerUseProducerInstalled({ desktopPackageRoot: desktopRoot }) ||
    hasVendoredWindowsCuaHelper({ repoRoot, arch: target.arch }));
// CUA 权限浮窗的吸附数据源。仅 macOS；缺 swiftc 时脚本内部自行降级为跳过（浮窗 fail-open
// 到屏幕底部，仍可用），所以无条件挂在 darwin 上不会让构建变脆。
const shouldPrepareMacosWindowBounds = target.os === "darwin";

// 本机桌面包不再内置 glm 原生二进制（prepare:glm），改为内置 agent 的 JS bundle（prepare:agent-bundle），
// 运行时由 app 的 Electron Node runtime 执行。Source Server 资源由独立 stage:remote-assets 入口负责。
const localRuntimeScripts = [
  "prepare:agent-bundle",
  // 预装文档工具的归档（内网部署：构建期随包分发，运行时不访问 CDN）。
  // 归档需先在有网环境下载到 .tmp-preinstalled（见脚本 --fetch）；缺失时脚本报错退出，
  // 让打包失败而不是产出缺资源的安装包。
  "prepare:preinstalled-tools",
  // 预装工具的 Windows 入口都由这个 shim 提供；缺失时入口无法写入
  // （entries.ts 会抛「缺少 Windows 入口 shim」）。
  ...(target.os === "win32" ? ["prepare:preinstalled-entry-shim"] : []),
  ...(target.os === "win32" ? ["prepare:windows-runtime-host"] : []),
  // DeskDive 桌面控制引擎（Windows x64 单二进制）：暂存到 bundled-tools/win32-x64/deskdive，
  // 由 electron-builder 打进 resources/tools/deskdive；缺失时让打包失败，不产出缺引擎的安装包。
  ...(computerControlIncluded && target.os === "win32" && target.arch === "x64"
    ? ["prepare:deskdive"]
    : []),
  // 路线 0 快速路径边车（reactor-storage-prep.exe）：清单 --check + cargo build + stage 到 bundled-tools
  ...(target.os === "win32" ? ["prepare:storage-prep"] : []),
  // 路线 1b 影子监管试点（reactor-kernel-shadow.exe）：storage-prep 监督模式由独立 flag 启用
  ...(target.os === "win32" ? ["prepare:kernel-shadow"] : []),
  ...(shouldPrepareWindowsCuaHelper ? ["prepare:windows-cua-helper"] : []),
  ...(nativeSearchReleasePlan.enabled ? ["prepare:native-search"] : []),
  ...(shouldPrepareWindowsBrowserImportHelper ? ["prepare:browser-import-helper"] : []),
  ...(shouldPrepareMacosWindowBounds ? ["prepare:macos-window-bounds"] : []),
];

function runTimedPnpmScript(scriptName) {
  const startMs = Date.now();
  console.log(`[ci][timer] prepare-runtime-assets:${scriptName} start`);
  try {
    runCommand(pnpmCommand, [scriptName], {
      cwd: desktopRoot,
      env: process.env,
    });
  } finally {
    console.log(
      `[ci][timer] prepare-runtime-assets:${scriptName} end duration_ms=${Date.now() - startMs}`,
    );
  }
}

for (const scriptName of localRuntimeScripts) {
  runTimedPnpmScript(scriptName);
}

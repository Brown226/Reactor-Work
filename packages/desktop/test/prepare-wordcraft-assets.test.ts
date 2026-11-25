import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  PLATFORM_ASSETS,
  SUPPORTED_PLATFORMS,
  WORDCRAFT_VERSION,
} from "../../../scripts/prepare-wordcraft-assets.mjs";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
const manifestPath = join(repoRoot, "scripts", "wordcraft-assets.json");
const builderConfigPath = join(repoRoot, "packages", "desktop", "electron-builder.config.js");

const SHA256_HEX = /^[0-9a-f]{64}$/u;

function readManifest(): {
  version: string;
  license: string;
  platforms: Record<string, { archive: string; archiveSha256: string; cliSha256: string | null }>;
} {
  return JSON.parse(readFileSync(manifestPath, "utf8"));
}

describe("wordcraft 资产平台矩阵", () => {
  it("只收录 Windows x64（产品范围决定，见 spec §5.1）", () => {
    expect(SUPPORTED_PLATFORMS).toEqual(["win32-x64"]);
    expect(Object.keys(PLATFORM_ASSETS)).toEqual(["win32-x64"]);
  });

  it("macOS / Linux 不在矩阵内，避免未实测平台冒充已支持", () => {
    for (const platformKey of ["darwin-x64", "darwin-arm64", "linux-x64", "linux-arm64"]) {
      expect(PLATFORM_ASSETS[platformKey], platformKey).toBeUndefined();
    }
  });

  it("压缩包与 CLI 二进制摘要都是 64 位十六进制，不留未验证的空值", () => {
    // 校验源是上游 SHA256SUMS.txt；退化成「首次记录」会出现空串或非 hex。
    const asset = PLATFORM_ASSETS["win32-x64"];
    expect(asset.archiveSha256).toMatch(SHA256_HEX);
    expect(asset.cliSha256).toMatch(SHA256_HEX);
  });

  it("Windows 资产名与 CLI 文件名保持 portable.zip + .exe 约定", () => {
    const windows = PLATFORM_ASSETS["win32-x64"];
    expect(windows.archive).toContain(WORDCRAFT_VERSION);
    expect(windows.archive.endsWith("-portable.zip")).toBe(true);
    expect(windows.cliName).toBe("wordcraft-cli.exe");
  });
});

describe("wordcraft-assets.json 清单", () => {
  it("与脚本常量完全一致，防止改了脚本忘记重新 staging", () => {
    const manifest = readManifest();
    expect(manifest.version).toBe(WORDCRAFT_VERSION);
    expect(manifest.platforms).toEqual(PLATFORM_ASSETS);
  });

  it("声明双许可，与上游 MIT OR Apache-2.0 一致", () => {
    expect(readManifest().license).toBe("MIT OR Apache-2.0");
  });
});

describe("打包接线", () => {
  it("wordcraft 资产映射只在 win32 分支，资源落到 resources/tools/wordcraft", () => {
    const config = readFileSync(builderConfigPath, "utf8");
    // 缺映射时资产 staged 了也进不了安装包；缺 win32 条件时 macOS/Linux 打包会因目录不存在失败。
    expect(config).toContain("bundled-tools/${targetPlatform.key}/wordcraft");
    expect(config).toContain('to: "tools/wordcraft"');
    expect(config).toMatch(/targetPlatform\.os === "win32"[\s\S]{0,600}?wordcraft/u);
  });
});

describe("资产树（本地已 staging 时）", () => {
  const stagedRoot = join(repoRoot, "packages", "desktop", "bundled-tools", "win32-x64", "wordcraft");

  it("不含 GUI 二进制，许可证随包", () => {
    if (!existsSync(stagedRoot)) return; // 资产树被 .gitignore 排除，CI 未 staging 时跳过
    expect(existsSync(join(stagedRoot, "wordcraft.exe"))).toBe(false);
    expect(existsSync(join(stagedRoot, "wordcraft-cli.exe"))).toBe(true);
    for (const required of ["LICENSE-APACHE", "LICENSE-MIT", "NOTICE", "ATTRIBUTION.md"]) {
      expect(existsSync(join(stagedRoot, required)), required).toBe(true);
    }
  });
});

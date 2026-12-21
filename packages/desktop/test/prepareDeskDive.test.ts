import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  readDeskDiveManifest,
  sha256File,
  stageVendoredDeskDiveAssets,
} from "../scripts/prepare-deskdive.mjs";

const repoRoot = resolve(import.meta.dirname, "../../..");
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const WIN32_X64 = { os: "win32", arch: "x64", key: "win32-x64" } as const;

it("仓库内 vendored DeskDive 0.4.1 资产与 manifest 哈希一致", () => {
  const manifest = readDeskDiveManifest(repoRoot);
  expect(manifest.version).toBe("0.4.1");
  const sourceRoot = resolve(repoRoot, "third-party/deskdive", manifest.path ?? "win32-x64");
  expect(sha256File(join(sourceRoot, "deskdive.exe"))).toBe(manifest.sha256["deskdive.exe"]);
  for (const licenseEntry of manifest.licenseFiles) {
    expect(existsSync(resolve(sourceRoot, licenseEntry))).toBe(true);
  }
});

it("暂存 exe、许可文件与 SOURCES.json 到 bundled-tools/win32-x64/deskdive", async () => {
  const fixtureRoot = await makeTemp("deskdive-vendor-");
  const sourceRoot = join(fixtureRoot, "third-party/deskdive/win32-x64");
  await mkdir(join(sourceRoot, "THIRD_PARTY_LICENSES"), { recursive: true });
  const exeContent = Buffer.from("MZ fake deskdive executable");
  await writeFile(join(sourceRoot, "deskdive.exe"), exeContent);
  await writeFile(join(sourceRoot, "LICENSE-APACHE"), "Apache");
  await writeFile(join(sourceRoot, "THIRD_PARTY_LICENSES/Apache-2.0.txt"), "Apache 2.0");
  const exeSha256 = createHash("sha256").update(exeContent).digest("hex");
  await writeFile(
    join(fixtureRoot, "third-party/deskdive/manifest.json"),
    JSON.stringify({
      schema: 1,
      source: "test",
      version: "0.4.1",
      platform: "win32",
      arch: "x64",
      path: "win32-x64",
      sha256: { "deskdive.exe": exeSha256 },
      licenseFiles: ["LICENSE-APACHE", "THIRD_PARTY_LICENSES"],
    }),
  );

  const outputRoot = join(fixtureRoot, "bundled-tools");
  const result = stageVendoredDeskDiveAssets({
    repoRootPath: fixtureRoot,
    outputRoot,
    targetPlatform: WIN32_X64,
    log: () => {},
  });

  expect(result).toMatchObject({ skipped: false, version: "0.4.1", sha256: exeSha256 });
  const outputDir = join(outputRoot, "win32-x64/deskdive");
  expect(sha256File(join(outputDir, "deskdive.exe"))).toBe(exeSha256);
  expect(existsSync(join(outputDir, "LICENSE-APACHE"))).toBe(true);
  expect(existsSync(join(outputDir, "THIRD_PARTY_LICENSES/Apache-2.0.txt"))).toBe(true);
  const sources = JSON.parse(await readFile(join(outputDir, "SOURCES.json"), "utf8"));
  expect(sources).toMatchObject({
    name: "deskdive",
    version: "0.4.1",
    sha256: { "deskdive.exe": exeSha256 },
  });
});

it("vendored exe 哈希与 manifest 不一致时拒绝暂存", async () => {
  const fixtureRoot = await makeTemp("deskdive-mismatch-");
  const sourceRoot = join(fixtureRoot, "third-party/deskdive/win32-x64");
  await mkdir(sourceRoot, { recursive: true });
  await writeFile(join(sourceRoot, "deskdive.exe"), "tampered");
  await writeFile(join(sourceRoot, "LICENSE-MIT"), "MIT");
  await writeFile(
    join(fixtureRoot, "third-party/deskdive/manifest.json"),
    JSON.stringify({
      version: "0.4.1",
      platform: "win32",
      arch: "x64",
      path: "win32-x64",
      sha256: { "deskdive.exe": "0".repeat(64) },
      licenseFiles: ["LICENSE-MIT"],
    }),
  );
  expect(() =>
    stageVendoredDeskDiveAssets({
      repoRootPath: fixtureRoot,
      outputRoot: join(fixtureRoot, "bundled-tools"),
      targetPlatform: WIN32_X64,
      log: () => {},
    }),
  ).toThrow(/SHA-256 mismatch/u);
});

it("非 win32-x64 目标跳过暂存", async () => {
  const fixtureRoot = await makeTemp("deskdive-skip-");
  const result = stageVendoredDeskDiveAssets({
    repoRootPath: fixtureRoot,
    outputRoot: join(fixtureRoot, "bundled-tools"),
    targetPlatform: { os: "darwin", arch: "arm64", key: "darwin-arm64" },
    log: () => {},
  });
  expect(result).toEqual({ skipped: true });
  expect(existsSync(join(fixtureRoot, "bundled-tools"))).toBe(false);
});

it("打包入口接入：prepare:runtime-assets 与 electron-builder 都携带 DeskDive 资产", async () => {
  const prepareRuntime = await readFile(
    resolve(repoRoot, "packages/desktop/scripts/prepare-runtime-assets.mjs"),
    "utf8",
  );
  expect(prepareRuntime).toContain('["prepare:deskdive"]');
  const ensureLocalRuntime = await readFile(
    resolve(repoRoot, "packages/desktop/scripts/ensure-local-runtime-assets.mjs"),
    "utf8",
  );
  expect(ensureLocalRuntime).toContain('script: "prepare:deskdive"');
  expect(ensureLocalRuntime).toContain('join(bundledToolsRoot, "deskdive", "deskdive.exe")');
  const builderConfig = await readFile(
    resolve(repoRoot, "packages/desktop/electron-builder.config.js"),
    "utf8",
  );
  expect(builderConfig).toContain('to: "tools/deskdive"');
  expect(builderConfig).toContain("assertPackagedDeskDive");
});

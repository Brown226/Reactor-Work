import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ZCODE_VERSION, remoteAssetDirsSchema } from "@zcode/shared";
import { afterEach, expect, it, vi } from "vitest";
import { resolveSourceServerReleaseAsset } from "../src/host/sourceServerReleaseResolver.js";

const cleanupPaths: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(cleanupPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function writeRelease(
  releaseDir: string,
  targets: readonly string[],
): Promise<{ archivePath: string; sha256: string; sizeBytes: number }[]> {
  await mkdir(releaseDir, { recursive: true });
  const archives = [];
  for (const target of targets) {
    const fileName = `zcode-server-${target}.tar.gz`;
    const content = Buffer.from(`archive:${target}:${ZCODE_VERSION}`);
    await writeFile(join(releaseDir, fileName), content);
    archives.push({
      target,
      version: ZCODE_VERSION,
      fileName,
      sha256: createHash("sha256").update(content).digest("hex"),
      sizeBytes: content.length,
      urls: [fileName],
    });
  }
  await writeFile(
    join(releaseDir, "source-server-release.json"),
    JSON.stringify({ schemaVersion: 1, version: ZCODE_VERSION, archives }),
  );
  return archives.map((archive) => ({
    archivePath: join(releaseDir, archive.fileName),
    sha256: archive.sha256,
    sizeBytes: archive.sizeBytes,
  }));
}

it("keeps bundledReleaseDir when host protocol validates remoteAssets", () => {
  const parsed = remoteAssetDirsSchema.parse({
    bundledReleaseDir: "/app/resources/remote-assets",
    remoteCacheDir: "/tmp/cache",
  });
  expect(parsed.bundledReleaseDir).toBe("/app/resources/remote-assets");
});

it("uses bundled release archive without network even when profile selects remote-download", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-bundled-release-"));
  cleanupPaths.push(root);
  const [archive] = await writeRelease(join(root, "releases", ZCODE_VERSION), ["linux-x64"]);
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network forbidden"));

  const resolved = await resolveSourceServerReleaseAsset(
    { platform: "linux", arch: "x64" } as never,
    {
      bundledReleaseDir: root,
      remoteCacheDir: join(root, "cache"),
      remoteCdnBaseUrls: ["http://cdn.invalid/releases"],
    },
    {
      kind: "ssh",
      host: "example.invalid",
      assetInstallMode: "remote-download",
    } as never,
  );

  expect(resolved.localArchivePath).toBe(archive.archivePath);
  expect(resolved.sha256).toBe(archive.sha256);
  expect(resolved.sizeBytes).toBe(archive.sizeBytes);
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("falls back to cached descriptor when bundled release has no archive for target", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-bundled-partial-"));
  cleanupPaths.push(root);
  await writeRelease(join(root, "bundled", "releases", ZCODE_VERSION), ["linux-x64"]);
  const cacheRoot = join(root, "cache");
  const [armArchive] = await writeRelease(join(cacheRoot, "source-server", ZCODE_VERSION), [
    "linux-arm64",
  ]);
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network forbidden"));

  const resolved = await resolveSourceServerReleaseAsset(
    { platform: "linux", arch: "arm64" } as never,
    { bundledReleaseDir: join(root, "bundled"), remoteCacheDir: cacheRoot },
    { kind: "ssh", host: "example.invalid" } as never,
  );

  expect(resolved.localArchivePath).toBe(armArchive.archivePath);
  expect(fetchSpy).not.toHaveBeenCalled();
});
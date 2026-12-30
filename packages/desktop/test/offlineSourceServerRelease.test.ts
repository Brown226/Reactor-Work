import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ZCODE_VERSION } from "@zcode/shared";
import { afterEach, expect, it, vi } from "vitest";
import { resolveSourceServerReleaseAsset } from "../src/host/sourceServerReleaseResolver.js";

const cleanupPaths: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    cleanupPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function writeRelease(releaseDir: string, target: string) {
  await mkdir(releaseDir, { recursive: true });
  const fileName = `zcode-server-${target}.tar.gz`;
  const content = Buffer.from(`archive:${target}:${ZCODE_VERSION}`);
  await writeFile(join(releaseDir, fileName), content);
  await writeFile(
    join(releaseDir, "source-server-release.json"),
    JSON.stringify({
      schemaVersion: 1,
      version: ZCODE_VERSION,
      archives: [
        {
          target,
          version: ZCODE_VERSION,
          fileName,
          sha256: createHash("sha256").update(content).digest("hex"),
          sizeBytes: content.length,
          urls: [fileName],
        },
      ],
    }),
  );
  return join(releaseDir, fileName);
}

it("离线目录命中时直接本地校验上传（remote-download 也不联网）", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-offline-release-"));
  cleanupPaths.push(root);
  const archivePath = await writeRelease(root, "linux-x64");
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("network unavailable"));

  const resolved = await resolveSourceServerReleaseAsset(
    { platform: "linux", arch: "x64" } as never,
    { offlineAssetsDir: root, remoteCdnBaseUrls: ["http://cdn.invalid/releases"] },
    {
      kind: "ssh",
      host: "example.invalid",
      assetInstallMode: "remote-download",
    } as never,
  );

  expect(resolved.localArchivePath).toBe(archivePath);
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("离线目录下放 releases/<version> 子目录也能命中", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-offline-release-nested-"));
  cleanupPaths.push(root);
  const archivePath = await writeRelease(join(root, "releases", ZCODE_VERSION), "linux-arm64");

  const resolved = await resolveSourceServerReleaseAsset(
    { platform: "linux", arch: "arm64" } as never,
    { offlineAssetsDir: root },
    { kind: "ssh", host: "example.invalid" } as never,
  );

  expect(resolved.localArchivePath).toBe(archivePath);
});

it("离线目录没有对应平台时静默回退缓存流程，不误伤没放离线包的人", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-offline-release-fallback-"));
  cleanupPaths.push(root);
  const cacheRoot = join(root, "cache");
  await writeRelease(root, "linux-x64");
  const armPath = await writeRelease(
    join(cacheRoot, "source-server", ZCODE_VERSION),
    "linux-arm64",
  );

  const resolved = await resolveSourceServerReleaseAsset(
    { platform: "linux", arch: "arm64" } as never,
    { offlineAssetsDir: root, remoteCacheDir: cacheRoot },
    { kind: "ssh", host: "example.invalid" } as never,
  );

  expect(resolved.localArchivePath).toBe(armPath);
});

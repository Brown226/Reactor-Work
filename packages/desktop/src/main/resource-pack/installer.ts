import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, truncateSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import { dirname, join } from "node:path";
import {
  installedResourcePackFileName,
  installedResourcePackSchema,
  resourcePackManifestSchema,
  type InstalledResourcePack,
  type ResourcePackProgress,
  type ResourcePackRelease,
} from "@zcode/shared";
import * as yauzl from "yauzl";
import { ResourcePackFailure } from "./paths.js";

export interface InstallResourcePackInput {
  root: string;
  baseUrl: string;
  release: ResourcePackRelease;
  signal: AbortSignal;
  onProgress: (progress: ResourcePackProgress) => void;
}

/**
 * 下载 + 解压所需的可用空间倍率。
 * 包要落盘一份、解压出约 2 倍内容（LibreOffice 528MB → 1.5GB），再留一点余量；
 * 空间不够时尽早失败，避免用户等到 80% 才看见 ENOSPC。
 */
const DISK_SPACE_FACTOR = 3;

/** 归档内的相对路径只接受普通文件与目录；拒绝穿越、盘符、控制字符与保留名前缀。 */
function validateEntryPath(name: string): string {
  if (
    !name ||
    name.length > 400 ||
    /[\\:]/.test(name) ||
    [...name].some((char) => char.charCodeAt(0) < 32)
  )
    throw new ResourcePackFailure("extract");
  for (const part of name.split("/")) {
    if (!part || part === "." || part === ".." || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))
      throw new ResourcePackFailure("extract");
  }
  return name;
}

async function extractArchive(
  archivePath: string,
  target: string,
  signal: AbortSignal,
): Promise<Set<string>> {
  const extracted = new Set<string>();
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(
      archivePath,
      // strictFileNames 会直接拒绝反斜杠条目，而 Windows 自带压缩工具产出的包就是反斜杠；
      // 因此交给 validateEntryPath 统一归一化后再校验路径。
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: false },
      (error, value) => (error ? reject(new ResourcePackFailure("extract")) : resolve(value!)),
    );
  });
  const fail = (error: unknown): never => {
    throw error instanceof ResourcePackFailure ? error : new ResourcePackFailure("extract");
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        try {
          zip.close();
        } catch {
          // 已关闭时 zip.close() 抛错不影响取消结果。
        }
        reject(new ResourcePackFailure("cancelled"));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      zip.on("error", () => reject(new ResourcePackFailure("extract")));
      zip.on("end", () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      });
      zip.on("entry", (entry: yauzl.Entry) => {
        void (async () => {
          if (signal.aborted) throw new ResourcePackFailure("cancelled");
          // Windows 自带「压缩(zipped)文件夹」会写反斜杠分隔符（不符合 ZIP 规范但很常见），
          // 统一成 `/` 后再校验，避免管理员用系统右键打的包装不上。
          const entryName = entry.fileName.split("\\").join("/");
          const isDirectory = entryName.endsWith("/");
          const name = validateEntryPath(isDirectory ? entryName.slice(0, -1) : entryName);
          // zip 里只允许普通文件与目录：符号链接、设备等一律拒绝。
          const fileType = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (fileType && fileType !== (isDirectory ? 0o040000 : 0o100000))
            throw new ResourcePackFailure("extract");
          const destination = join(target, name);
          if (isDirectory) {
            await mkdir(destination, { recursive: true });
          } else {
            const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) =>
              zip.openReadStream(entry, (error, value) =>
                error ? reject(new ResourcePackFailure("extract")) : resolve(value!),
              ),
            );
            await mkdir(dirname(destination), { recursive: true });
            await new Promise<void>((resolve, reject) => {
              const output = createWriteStream(destination);
              const onError = () => reject(new ResourcePackFailure("extract"));
              stream.on("error", onError);
              output.on("error", onError);
              output.on("close", () => resolve());
              stream.pipe(output);
            });
            extracted.add(name);
          }
          zip.readEntry();
        })().catch((error: unknown) => {
          try {
            zip.close();
          } catch {
            // 同上。
          }
          reject(fail(error));
        });
      });
      zip.readEntry();
    });
  } finally {
    try {
      zip.close();
    } catch {
      // 正常关闭后重复 close 会抛错。
    }
  }
  return extracted;
}

/** 平台键归一：服务端用 windows-x64，Node 侧是 win32-x64，两种写法都接受。 */
function normalizePackPlatformKey(value: string): string {
  const [osName, arch] = value.trim().toLowerCase().split("-");
  const normalizedOs = osName === "win32" ? "windows" : osName;
  return `${normalizedOs}-${arch ?? ""}`;
}

/** 把 `requiredPaths` 的通配符转成正则：`**` 跨目录，`*` 只在本段内。 */
function manifestPathMatcher(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
    .replace(/\*\*/gu, "\u0000")
    .replace(/\*/gu, "[^/]*")
    .replace(/\u0000/gu, ".*");
  return new RegExp(`^${escaped}$`, "u");
}

async function assertDiskSpace(root: string, sizeBytes: number): Promise<void> {
  try {
    const info = await statfs(dirname(root));
    const available = Number(info.bavail) * Number(info.bsize);
    if (Number.isFinite(available) && available > 0 && available < sizeBytes * DISK_SPACE_FACTOR) {
      throw new ResourcePackFailure("disk-space");
    }
  } catch (error) {
    // statfs 在部分文件系统/平台上不可用：跳过预检，由写盘 ENOSPC 兜底。
    if (error instanceof ResourcePackFailure) throw error;
  }
}

async function hashFile(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    const digest = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk: Buffer) => digest.update(chunk));
    stream.on("end", () => resolve(digest.digest("hex")));
    stream.on("error", () => resolve(null));
  });
}

/**
 * 下载 + 校验，支持续传。
 * 服务端已支持单区间 Range，这里按「已落盘字节数」继续拉：中断后重试不再从 0 开始。
 */
async function downloadArchive(
  url: string,
  destination: string,
  release: ResourcePackRelease,
  options: InstallResourcePackInput,
): Promise<void> {
  const target = new URL(url);
  const transport = target.protocol === "https:" ? https : http;
  const totalBytes = release.sizeBytes;
  await mkdir(dirname(destination), { recursive: true });

  let existing = 0;
  try {
    const info = await stat(destination);
    if (info.isFile() && info.size > 0 && info.size <= totalBytes) existing = info.size;
  } catch {
    // 没有历史下载文件。
  }

  // 已经下满：直接校验，避免重复传输。
  if (existing === totalBytes) {
    options.onProgress({ phase: "verifying", receivedBytes: totalBytes, totalBytes });
    if ((await hashFile(destination)) === release.sha256) return;
    await rm(destination, { force: true });
    existing = 0;
  }

  let digest = createHash("sha256");
  if (existing > 0) {
    // 续传前先补算已有部分的摘要，保证最终 checksum 覆盖整包。
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(destination);
      stream.on("data", (chunk: Buffer) => digest.update(chunk));
      stream.on("end", () => resolve());
      stream.on("error", () => reject(new ResourcePackFailure("network")));
    });
  }

  await new Promise<void>((resolve, reject) => {
    let receivedBytes = existing;
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    const output = createWriteStream(destination, { flags: existing > 0 ? "a" : "w" });
    const headers: Record<string, string> = { "accept-encoding": "identity" };
    if (existing > 0) headers.range = `bytes=${existing}-`;
    const request = transport.get(target, { signal: options.signal, headers }, (response) => {
      const status = response.statusCode ?? 0;
      // 服务端忽略 Range 时（200）必须回到 0 重来，不能把整包追加到半包后面。
      // 就地截断到 0 后继续写：append 模式在空文件上等价于重写，避免再发一次请求。
      if (existing > 0 && status === 200) {
        truncateSync(destination, 0);
        receivedBytes = 0;
        digest = createHash("sha256");
      }
      if (status < 200 || status >= 300) {
        response.resume();
        output.destroy();
        finish(new ResourcePackFailure("network"));
        return;
      }
      response.on("data", (chunk: Buffer) => {
        receivedBytes += chunk.length;
        if (receivedBytes > totalBytes) {
          response.destroy();
          output.destroy();
          finish(new ResourcePackFailure("network"));
          return;
        }
        digest.update(chunk);
        // 写盘背压时暂停读取，避免大包把内存打满。
        if (!output.write(chunk)) response.pause();
        options.onProgress({ phase: "downloading", receivedBytes, totalBytes });
      });
      output.on("drain", () => response.resume());
      response.on("error", () => {
        output.destroy();
        finish(new ResourcePackFailure("network"));
      });
      response.on("end", () => {
        output.end(() => {
          if (receivedBytes !== totalBytes) return finish(new ResourcePackFailure("network"));
          options.onProgress({ phase: "verifying", receivedBytes, totalBytes });
          finish(
            digest.digest("hex") === release.sha256
              ? undefined
              : new ResourcePackFailure("checksum"),
          );
        });
      });
    });
    request.on("error", (error: Error) => {
      output.destroy();
      finish(
        options.signal.aborted
          ? new ResourcePackFailure("cancelled")
          : error instanceof ResourcePackFailure
            ? error
            : new ResourcePackFailure("network"),
      );
    });
    output.on("error", () => {
      request.destroy();
      finish(new ResourcePackFailure("disk-space"));
    });
  });
}

/**
 * 读取并校验包内 `pack.json`。
 *
 * 返回 null 表示包内没有清单（历史包，按旧逻辑接受）；清单存在时必须与发布信息一致，
 * 且 `requiredPaths` 的每一项都能在解压结果里找到匹配文件——否则这个包「装上了也用不了」，
 * 宁可在这里失败并回滚，也不要在用户真的做转换时才暴露。
 */
async function validatePackManifest(
  staging: string,
  extracted: ReadonlySet<string>,
  release: ResourcePackRelease,
): Promise<{ component: string; displayName: string | null } | null> {
  let raw: string;
  try {
    raw = await readFile(join(staging, "pack.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw new ResourcePackFailure("content");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new ResourcePackFailure("content");
  }
  const manifest = resourcePackManifestSchema.safeParse(parsed);
  if (!manifest.success) throw new ResourcePackFailure("content");
  const value = manifest.data;
  if (normalizePackPlatformKey(value.platform) !== normalizePackPlatformKey(release.platform)) {
    throw new ResourcePackFailure("content");
  }
  if (value.version !== release.version) throw new ResourcePackFailure("content");
  if (release.component && value.component !== release.component) {
    throw new ResourcePackFailure("content");
  }
  const paths = [...extracted];
  for (const pattern of value.requiredPaths) {
    const matcher = manifestPathMatcher(pattern);
    if (!paths.some((path) => matcher.test(path))) {
      throw new ResourcePackFailure("content");
    }
  }
  return { component: value.component, displayName: value.displayName ?? null };
}

/**
 * 下载 → 校验 → 解压到 `current.installing` → 内容自证 → 原子替换 `current`。
 * 失败时保留原 `current`：旧目录先改名而不是删除，成功替换后才清理。
 */
export async function installResourcePack(
  options: InstallResourcePackInput,
): Promise<InstalledResourcePack> {
  const { root, release } = options;
  const archivePath = `${root}.download`;
  const staging = `${root}.installing`;
  const previous = `${root}.previous`;
  const url = new URL(
    release.downloadPath.startsWith("/") ? release.downloadPath : `/${release.downloadPath}`,
    `${options.baseUrl.replace(/\/+$/, "")}/`,
  ).href;
  let succeeded = false;
  try {
    await assertDiskSpace(root, release.sizeBytes);
    await downloadArchive(url, archivePath, release, options);
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    options.onProgress({
      phase: "extracting",
      receivedBytes: release.sizeBytes,
      totalBytes: release.sizeBytes,
    });
    const extracted = await extractArchive(archivePath, staging, options.signal);
    const manifest = await validatePackManifest(staging, extracted, release);
    const installed: InstalledResourcePack = installedResourcePackSchema.parse({
      version: release.version,
      platform: release.platform,
      ...(manifest?.component || release.component
        ? { component: manifest?.component ?? release.component }
        : {}),
      ...(manifest?.displayName ? { displayName: manifest.displayName } : {}),
      sha256: release.sha256,
      installedAt: new Date().toISOString(),
      sizeBytes: release.sizeBytes,
      root,
    });
    await writeFile(
      join(staging, installedResourcePackFileName),
      JSON.stringify(installed),
      "utf8",
    );
    options.onProgress({
      phase: "activating",
      receivedBytes: release.sizeBytes,
      totalBytes: release.sizeBytes,
    });
    await rm(previous, { recursive: true, force: true });
    const existed = await stat(root).then(
      (value) => value.isDirectory(),
      () => false,
    );
    if (existed) await rename(root, previous);
    try {
      await rename(staging, root);
    } catch (error) {
      if (existed) await rename(previous, root).catch(() => {});
      throw error instanceof ResourcePackFailure ? error : new ResourcePackFailure("disk-space");
    }
    await rm(previous, { recursive: true, force: true });
    succeeded = true;
    return installed;
  } finally {
    // 成功时删掉下载归档（否则常驻占一倍空间）；失败时保留，下次按 Range 续传。
    if (succeeded) await rm(archivePath, { force: true });
    await rm(staging, { recursive: true, force: true });
  }
}

/** 读安装记录；目录不存在、记录缺失或字段不合法都视为「未安装」。 */
export async function readInstalledResourcePack(
  root: string,
): Promise<InstalledResourcePack | null> {
  const content = await readFile(join(root, installedResourcePackFileName), "utf8").catch(
    () => null,
  );
  if (content === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(content) as unknown;
  } catch {
    return null;
  }
  const parsed = installedResourcePackSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

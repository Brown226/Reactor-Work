import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import { dirname, join } from "node:path";
import {
  installedResourcePackFileName,
  installedResourcePackSchema,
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
): Promise<void> {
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
}

/**
 * 用 node:http 而不是全局 fetch 下载：服务端经 nginx 反代时响应头带 `connection: close`，
 * undici 在「流读取有背压 + 连接随后关闭」时会抛不可捕获的断言错误（Parser.finish），
 * 直接崩掉主进程。node:http 的流没有这条路径，且同样支持流式写盘与取消。
 */
async function downloadArchive(
  url: string,
  destination: string,
  release: ResourcePackRelease,
  options: InstallResourcePackInput,
): Promise<void> {
  const target = new URL(url);
  const transport = target.protocol === "https:" ? https : http;
  const digest = createHash("sha256");
  const totalBytes = release.sizeBytes;
  await mkdir(dirname(destination), { recursive: true });
  await rm(destination, { force: true });
  await new Promise<void>((resolve, reject) => {
    let receivedBytes = 0;
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    const output = createWriteStream(destination);
    const request = transport.get(
      target,
      { signal: options.signal, headers: { "accept-encoding": "identity" } },
      (response) => {
        const status = response.statusCode ?? 0;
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
      },
    );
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
 * 下载 → 校验 → 解压到 `current.installing` → 原子替换 `current`。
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
  try {
    await downloadArchive(url, archivePath, release, options);
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    options.onProgress({
      phase: "extracting",
      receivedBytes: release.sizeBytes,
      totalBytes: release.sizeBytes,
    });
    await extractArchive(archivePath, staging, options.signal);
    // 资源包只按「能解开 + sha256 匹配」验收：内容由各组件按自己的目录约定读取，
    // 强制根 manifest.json 会拒绝 LibreOffice/Pandoc 等官方 ZIP，收益为零。
    const installed: InstalledResourcePack = installedResourcePackSchema.parse({
      version: release.version,
      platform: release.platform,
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
    return installed;
  } finally {
    await rm(archivePath, { force: true });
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

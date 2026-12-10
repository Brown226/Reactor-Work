import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PreinstalledToolManifest } from "@zcode/shared/preinstalled-tools";

/**
 * 随包归档（内网部署用）。
 *
 * 上游从 CDN 下载第三方工具运行时（python / qpdf / pandoc / poppler / libreoffice），
 * 本仓库是纯内网部署，安装环境访问不到 `cdn-zcode.z.ai`。因此构建期把归档打进安装包
 * （`bundled-preinstalled-tools/<platformKey>/<resourceId>.tar.gz`，见
 * `scripts/prepare-preinstalled-tools-assets.mjs` 与 electron-builder 的 extraResources），
 * 运行时优先从这里拷贝，**找不到才回退 CDN**（保留上游的多候选与开发态行为）。
 *
 * 完整性仍按 catalog 的 sizeBytes / sha256 校验：随包文件与 CDN 文件走同一套验证，
 * 不做「本地可信」的例外。
 */
export interface BundledArchiveLookup {
  /** 找到随包归档时返回其绝对路径；未打包该资源时返回 undefined。 */
  (manifest: PreinstalledToolManifest): Promise<string | undefined>;
}

/** 随包归档目录名（安装包内与开发态共用同一相对布局）。 */
export const BUNDLED_PREINSTALLED_TOOLS_DIR = "bundled-preinstalled-tools";

/**
 * 创建一个「先查随包、再查 CDN」的解析器。
 *
 * 归档可能分两处：Python 随安装包（`resources/bundled-preinstalled-tools`），
 * LibreOffice / Pandoc / Poppler / QPDF 在资源包（`%LOCALAPPDATA%\Reactor\resources\current`）。
 * 因此根目录按数组传入，依次探测，先命中先返回。
 *
 * @param bundledRoots 随包归档根目录（按优先级）；运行时由 main 推导。
 */
export function createBundledArchiveLookup(
  bundledRoots: string | readonly string[],
): BundledArchiveLookup {
  const roots = (typeof bundledRoots === "string" ? [bundledRoots] : bundledRoots).filter(
    (root): root is string => typeof root === "string" && root.length > 0,
  );
  return async (manifest) => {
    // 归档名用 resourceId：catalog 保证 resourceId 的内容不可变，改名即新资源。
    for (const root of roots) {
      const candidate = join(root, `${manifest.resourceId}.tar.gz`);
      try {
        const info = await stat(candidate);
        if (!info.isFile() || info.size === 0) continue;
        return candidate;
      } catch {
        continue;
      }
    }
    return undefined;
  };
}

/**
 * 从随包归档拷贝到下载目标位置，并做与 CDN 下载相同的完整性校验。
 *
 * 返回 `{ ok: false, reason }` 表示随包文件存在但校验不通过——调用方应回退 CDN 而不是
 * 直接失败：安装包被截断/损坏时，联网环境仍能自愈；纯内网环境则由后续 CDN 失败暴露问题。
 */
export async function copyBundledArchive(options: {
  source: string;
  target: string;
  manifest: PreinstalledToolManifest;
  signal: AbortSignal;
  progress(bytes: number): void;
  phase(value: "downloading" | "verifying"): void;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { source, target, manifest, signal } = options;
  signal.throwIfAborted();
  options.phase("downloading");
  options.progress(0);
  await copyFile(source, target);
  signal.throwIfAborted();
  options.phase("verifying");

  const hash = createHash("sha256");
  let read = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(target);
    stream.on("data", (chunk: Buffer) => {
      read += chunk.length;
      hash.update(chunk);
      options.progress(read);
    });
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  if (read !== manifest.archive.sizeBytes)
    return { ok: false, reason: `随包归档大小不符：${read} != ${manifest.archive.sizeBytes}` };
  if (hash.digest("hex") !== manifest.archive.sha256) return { ok: false, reason: "随包归档 SHA-256 不匹配" };
  return { ok: true };
}

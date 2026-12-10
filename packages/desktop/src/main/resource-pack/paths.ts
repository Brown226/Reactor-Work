import { resolveExternalResourcesRoot } from "@zcode/shared/node";
import type { ResourcePackError } from "@zcode/shared";

/** 安装链路的可预期失败；`code` 直接投影到界面文案。 */
export class ResourcePackFailure extends Error {
  constructor(readonly code: ResourcePackError) {
    super(code);
  }
}

/**
 * 资源包安装根：与 `externalResources.ts` 同一口径（env `REACTOR_RESOURCES_ROOT`
 * → 用户目录 `Reactor/resources/current`）。取不到时说明当前机器不支持该能力。
 */
export function resolveResourcePackRoot(): string {
  const root = resolveExternalResourcesRoot();
  if (!root) throw new ResourcePackFailure("unsupported");
  return root;
}

/** 服务端资源包按 `windows-x64` 这一类平台键区分；Electron 的 `win32` 需要映射。 */
export function resolveResourcePackPlatformKey(): string {
  const osName =
    process.platform === "win32"
      ? "windows"
      : process.platform === "darwin"
        ? "darwin"
        : process.platform === "linux"
          ? "linux"
          : null;
  if (!osName) throw new ResourcePackFailure("unsupported");
  return `${osName}-${process.arch}`;
}

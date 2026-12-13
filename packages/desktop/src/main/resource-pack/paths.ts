import { resolveExternalResourcePackRoot, resolveExternalResourcesRoot } from "@zcode/shared/node";
import type { ResourcePackError } from "@zcode/shared";

/** 安装链路的可预期失败；`code` 直接投影到界面文案。 */
export class ResourcePackFailure extends Error {
  constructor(readonly code: ResourcePackError) {
    super(code);
  }
}

/** 组件名与 pack.json 的约束保持一致；非法值退回旧单包目录，避免拼出越界路径。 */
const COMPONENT_PATTERN = /^[a-z][a-z0-9-]{0,63}$/u;

export function normalizeResourcePackComponent(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return COMPONENT_PATTERN.test(trimmed) ? trimmed : "";
}

/**
 * 资源包安装根。
 *
 * 组件维度：`<resources>/packs/<component>/current`；组件为空时退回旧单包目录
 * `<resources>/current`（兼容 2026-12-12 之前安装的机器与历史资源包）。
 */
export function resolveResourcePackRoot(component: unknown): string {
  const normalized = normalizeResourcePackComponent(component);
  const root = normalized
    ? resolveExternalResourcePackRoot(normalized)
    : resolveExternalResourcesRoot();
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

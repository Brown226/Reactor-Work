import { createHash } from "node:crypto";
import { join } from "node:path";

export function resolveZCodeBuiltinClientPlatform(): string {
  const target = process.platform === "win32" ? "windows" : process.platform;
  const arch =
    process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : process.arch;
  return `${target}-${arch}`;
}

export interface ZCodeBuiltinCachePathOptions {
  readonly environmentConfigRoot: string;
  readonly platform: string;
  readonly appVersion: string;
  readonly zcodeEndpointOrigin: string;
}

export interface ZCodeBuiltinCachePaths {
  readonly activeFilePath: string;
  readonly controlFilePath: string;
}

/** 按平台与 App 版本隔离 Active/LKG；路径本身就是兼容范围。 */
export function resolveZCodeBuiltinCachePaths(
  options: ZCodeBuiltinCachePathOptions,
): ZCodeBuiltinCachePaths {
  const platform = normalizeSegment(options.platform, "platform");
  const appVersion = normalizeSegment(options.appVersion, "appVersion");
  const endpointKey = createZCodeBuiltinEndpointKey(options.zcodeEndpointOrigin);
  const directory = join(
    options.environmentConfigRoot,
    "runtime",
    "provider",
    platform,
    appVersion,
    endpointKey,
  );
  return {
    activeFilePath: join(directory, "zcode-builtin.json"),
    controlFilePath: join(directory, "zcode-builtin-refresh.json"),
  };
}

/** 将 ZCode 控制面 Origin 规范化后映射为安全、稳定且碰撞风险可忽略的缓存路径段。 */
export function createZCodeBuiltinEndpointKey(zcodeEndpointOrigin: string): string {
  const normalized = normalizeZCodeBuiltinEndpointOrigin(zcodeEndpointOrigin);
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 32);
  return `endpoint-${digest}`;
}

/**
 * 未配置企业服务端时的稳定占位 Endpoint（仅用于缓存路径分段，绝不作为请求目标）。
 *
 * 企业版没有内置官方 zcode.z.ai：登录前 `resolveEndpointOrigin()` 会返回空串。
 * 这里曾经直接抛「不能为空」，导致 Provider 配置初始化失败、模型选择与企业服务端状态
 * 全部报错（2026-12-16 真机启动复现）。空值改用一个固定哨兵 origin，
 * 既保持路径稳定，也不把任何请求指向官方域名。
 */
export const UNCONFIGURED_ZCODE_ENDPOINT_ORIGIN = "http://unconfigured.invalid";

export function normalizeZCodeBuiltinEndpointOrigin(value: string): string {
  const normalized = value.trim();
  if (!normalized) return UNCONFIGURED_ZCODE_ENDPOINT_ORIGIN;
  const url = new URL(normalized);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("ZCode Built-in Endpoint Origin 只支持 HTTP(S)");
  }
  return url.origin;
}

function normalizeSegment(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized || normalized === "." || normalized === ".." || /[\\/]/u.test(normalized)) {
    throw new Error(`ZCode Built-in ${name} 不是合法路径段`);
  }
  return normalized;
}

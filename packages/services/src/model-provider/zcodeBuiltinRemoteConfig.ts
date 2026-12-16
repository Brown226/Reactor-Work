import {
  UNCONFIGURED_ZCODE_ENDPOINT_ORIGIN,
  downloadZCodeBuiltinRelease,
  type ZCodeBuiltinRelease,
} from "@zcode/provider-node";
import type { ApiClient, ZCodeJwtTokenResolver } from "@zcode/shared";

export interface FetchZCodeBuiltinRemoteReleaseOptions {
  readonly apiClient: ApiClient;
  readonly endpointOrigin: string;
  readonly appVersion: string;
  readonly platform: string;
  readonly signal?: AbortSignal;
  readonly resolveZcodeJwtToken?: ZCodeJwtTokenResolver;
}

/** Services 仅注入既有网络装配；URL、预算与 Release 校验由 provider-node 唯一实现。 */
export async function fetchZCodeBuiltinRemoteRelease(
  options: FetchZCodeBuiltinRemoteReleaseOptions,
): Promise<ZCodeBuiltinRelease | null> {
  // 企业版：未登录企业服务端时端点为空占位（缓存键用固定哨兵），此时没有远端配置能力，
  // 直接跳过下载，不向占位/官方域名发请求。
  if (
    !options.endpointOrigin?.trim() ||
    options.endpointOrigin.trim() === UNCONFIGURED_ZCODE_ENDPOINT_ORIGIN
  ) {
    return null;
  }
  return downloadZCodeBuiltinRelease({
    endpointOrigin: options.endpointOrigin,
    appVersion: options.appVersion,
    platform: options.platform,
    signal: options.signal,
    resolveZcodeJwtToken: options.resolveZcodeJwtToken,
    request: (url, init) => options.apiClient.request(url, init),
  });
}

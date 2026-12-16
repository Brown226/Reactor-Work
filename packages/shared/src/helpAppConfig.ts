import { z } from "zod";
import { buildZCodeEndpointUrls } from "./zcodeEndpoint.js";
import { getCommunityUrlFromConfigs, getFeedbackUrlFromConfig } from "./remoteAppConfig.js";

const helpConfigSchema = z.object({
  community_urls: z
    .object({
      "zh-CN": z.string().optional().catch(undefined),
      "en-US": z.string().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  feedback_url: z.string().optional().catch(undefined),
  feedback_use_external_form: z.boolean().optional().catch(undefined),
});
const envelopeSchema = z.object({
  code: z.literal(0),
  data: z.object({ configs: z.object({ feedbackUrl: helpConfigSchema }) }),
});
export type HelpAppConfig = z.infer<typeof helpConfigSchema>;

export function buildHelpAppConfigUrl(
  endpoint: string,
  version: string,
  platform?: string,
): string {
  const origin = buildZCodeEndpointUrls(endpoint).origin;
  // 企业版：无企业服务端时帮助配置接口留空占位，调用方按空串跳过请求。
  if (!origin) return "";
  const url = new URL("/api/v1/client/configs", origin);
  url.searchParams.set("app_version", version);
  if (platform) url.searchParams.set("platform", platform);
  return url.toString();
}

export function resolveHelpAppConfig(remote: unknown, local: unknown): HelpAppConfig {
  const remoteConfig = helpConfigSchema.safeParse(remote).data;
  const localConfig = helpConfigSchema.safeParse(local).data;
  return {
    community_urls: {
      "zh-CN": getCommunityUrlFromConfigs(remoteConfig, localConfig, "zh-CN"),
      "en-US": getCommunityUrlFromConfigs(remoteConfig, localConfig, "en-US"),
    },
    feedback_url: getFeedbackUrlFromConfig(remoteConfig) ?? getFeedbackUrlFromConfig(localConfig),
    // false 是远端明确配置，不能按 truthy 判断后回退到本地 true。
    feedback_use_external_form:
      remoteConfig?.feedback_use_external_form ?? localConfig?.feedback_use_external_form ?? false,
  };
}

/** 帮助配置仅做内存缓存；可选登录身份不同的响应不能互相复用。 */
export function createHelpAppConfigReader(options: {
  fetchImpl: typeof fetch;
  now?: () => number;
}) {
  const entries = new Map<
    string,
    { expiresAt: number; value?: HelpAppConfig; pending?: Promise<HelpAppConfig> }
  >();
  const now = options.now ?? Date.now;
  return async (url: string, headers?: RequestInit["headers"]): Promise<HelpAppConfig> => {
    for (const [key, entry] of entries) {
      if (!entry.pending && entry.expiresAt <= now()) entries.delete(key);
    }
    const key = JSON.stringify([url, new Headers(headers).get("authorization")]);
    const cached = entries.get(key);
    if (cached?.pending) return cached.pending;
    if (cached?.value && cached.expiresAt > now()) return cached.value;
    const entry: { expiresAt: number; value?: HelpAppConfig; pending?: Promise<HelpAppConfig> } = {
      expiresAt: 0,
    };
    entries.set(key, entry);
    entry.pending = (async () => {
      const response = await options.fetchImpl(url, {
        method: "GET",
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      // 企业服务端未提供客户端配置能力（未实现 404 / 需要登录 401 / 无权限 403）：
      // 返回空配置，由 resolveHelpAppConfig 回落到本地默认帮助配置，不算失败。
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        const empty: HelpAppConfig = {};
        entry.value = empty;
        entry.expiresAt = now() + 60 * 60 * 1000;
        return empty;
      }
      if (!response.ok) throw new Error(`Help config HTTP ${response.status}`);
      const value = envelopeSchema.parse(await response.json()).data.configs.feedbackUrl;
      entry.value = value;
      entry.expiresAt = now() + 60 * 60 * 1000;
      return value;
    })();
    try {
      return await entry.pending;
    } catch (error) {
      entries.delete(key);
      throw error;
    } finally {
      entry.pending = undefined;
    }
  };
}

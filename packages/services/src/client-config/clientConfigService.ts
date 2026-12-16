import {
  buildZCodeEndpointUrls,
  clientConfigReadOptionsSchema,
  parseClientConfigSnapshot,
  resolveOptionalZCodeAuthorization,
  type ApiClient,
  type ClientConfigSnapshot,
  type ZCodeJwtTokenResolver,
} from "@zcode/shared";
import type { IClientConfigService } from "./clientConfig.js";

const CACHE_TTL_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

interface RequestContext {
  endpointOrigin: string;
  appVersion: string;
  platform: string;
}

interface CacheEntry {
  snapshot?: ClientConfigSnapshot;
  expiresAt: number;
  pending?: Promise<ClientConfigSnapshot>;
}

const EMPTY_SNAPSHOT: ClientConfigSnapshot = {
  pluginStoreOrder: null,
  zsrcUrl: null,
  uiPluginRecommendations: [],
  draftModelMigration: null,
};

/** 只返回已裁剪的配置；不同请求身份不共用快照或在飞请求。 */
export function createClientConfigService(dependencies: {
  apiClient: ApiClient;
  resolveRequestContext: () => RequestContext | Promise<RequestContext>;
  resolveZcodeJwtToken?: ZCodeJwtTokenResolver;
}): IClientConfigService {
  const entries = new Map<string, CacheEntry>();

  async function fetchSnapshot(
    url: URL,
    authorization: string | null,
  ): Promise<ClientConfigSnapshot> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Public client config request timed out"));
      }, REQUEST_TIMEOUT_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await dependencies.apiClient.request(url, {
            method: "GET",
            ...(authorization ? { headers: { Authorization: authorization } } : {}),
            credentials: "omit",
            redirect: "error",
            signal: controller.signal,
          });
          if (response.status === 401 || response.status === 403 || response.status === 404) {
            // 企业服务端未提供客户端配置能力（未实现 404 / 需要鉴权 401 / 无权限 403）：
            // 快照项（插件市场排序、UI 插件推荐、草稿模型迁移等）均为服务端选配，缺省即空，
            // 不应作为写入日志的失败；按空快照缓存，避免每次读取都重复请求。
            return structuredClone(EMPTY_SNAPSHOT);
          }
          if (!response.ok) throw new Error(`Public client config HTTP ${response.status}`);
          // 设置中的 endpoint 可能在两次 await 之间变化；不能把新地址的响应缓存到旧地址。
          if (response.url && response.url !== url.toString()) {
            throw new Error("Public client config request context changed");
          }
          return parseClientConfigSnapshot(await response.json());
        })(),
        timedOut,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  return {
    async getSnapshot(options = {}) {
      const { forceRefresh } = clientConfigReadOptionsSchema.parse(options);
      const context = await dependencies.resolveRequestContext();
      const endpointOrigin = context.endpointOrigin?.trim();
      // 企业版：未登录企业服务端（无端点）时不发请求，返回空快照占位。
      if (!endpointOrigin) {
        return structuredClone(EMPTY_SNAPSHOT);
      }
      const authorization = await resolveOptionalZCodeAuthorization(
        dependencies.resolveZcodeJwtToken,
      );
      const url = new URL("/api/v1/client/configs", buildZCodeEndpointUrls(endpointOrigin).origin);
      url.searchParams.set("app_version", context.appVersion);
      url.searchParams.set("platform", context.platform);
      const now = Date.now();
      // 身份切换会增加缓存项；清理已过期项，避免旧 JWT 和快照长期驻留。
      // 在飞项必须保留，避免同身份并发读取重复发出请求。
      for (const [cacheKey, cached] of entries) {
        if (!cached.pending && cached.expiresAt <= now) entries.delete(cacheKey);
      }
      // 登录、换号或退出后不能继续复用上一身份的配置响应。
      const key = JSON.stringify([url.toString(), authorization]);
      const entry = entries.get(key) ?? { expiresAt: 0 };
      entries.set(key, entry);
      if (!forceRefresh && entry.snapshot && entry.expiresAt > now) {
        return structuredClone(entry.snapshot);
      }
      if (!entry.pending) {
        entry.pending = fetchSnapshot(url, authorization)
          .then((snapshot) => {
            entry.snapshot = snapshot;
            entry.expiresAt = Date.now() + CACHE_TTL_MS;
            return snapshot;
          })
          .finally(() => {
            entry.pending = undefined;
          });
      }
      return structuredClone(await entry.pending);
    },
  };
}

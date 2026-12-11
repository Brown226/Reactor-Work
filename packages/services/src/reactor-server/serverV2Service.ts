/**
 * Server-V2 原生 IReactorServerService 适配器。只由 host 侧装配；OAuth 回环登录依赖
 * node:http，真实 token/API Key 只进 ICredentialService。网络契约全部切到 Server-V2。
 */
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { REACTOR_DESKTOP_POLICY_FILE_NAME, REACTOR_SERVER_API_KEY_SENTINEL } from "@zcode/shared";

import { createServiceLogger } from "../logger/serviceLogger.js";
import { getZCodeDataRootDir } from "../paths.js";
import { getReactorServerApiMode, writeReactorServerApiMode } from "../serverApiMode.js";
import type { AuditBatchRequest, AuditBatchResponse } from "./auditContract.js";
import { createReactorPolicyCache } from "./reactorPolicyCache.js";
import { createReactorUsageReporting } from "./reactorUsageReporting.js";
import {
  REACTOR_SERVER_CREDENTIAL_KEYS,
  REACTOR_SERVER_LOCAL_MODE_PASSWORD,
  type ReactorServerAuditStatus,
  type ReactorServerBillingSnapshot,
  type ReactorServerCreditRequest,
  type ReactorServerKnowledgeModel,
  type ReactorServerLoginInput,
  type ReactorServerPolicyView,
  type ReactorServerRequestAuth,
  type ReactorServerStatus,
  type ReactorServerUsageOverview,
  type ReactorServerUserInfo,
} from "./reactorServer.js";
import type { ReactorMyQuota } from "./reactorServerP4Endpoints.js";
import { resetLocalModeAfterVersionChange } from "./localModeReset.js";
import type { ReactorServerModelInfo } from "./reactorServerClient.js";
import {
  loginServerV2WithLoopback,
  logoutServerV2LegacySession,
  refreshServerV2LegacyTokens,
  refreshServerV2Tokens,
  revokeServerV2Token,
} from "./serverV2Auth.js";
import {
  createServerV2Client,
  ServerV2ApiError,
  type ServerV2Client,
  type ServerV2CreditRequest,
  type ServerV2Tokens,
} from "./serverV2Client.js";
import { createManagedMcpAccessor } from "./serverV2ManagedMcp.js";
import {
  SERVER_V2_CREDENTIAL_KEYS,
  ServerV2PasswordChangeRequiredError,
  ServerV2ReauthenticationRequiredError,
  ServerV2UnsupportedError,
  type CreateServerV2ServiceOptions,
  type IServerV2ReactorServerService,
  type ServerV2BillingSnapshot,
  type ServerV2ResourceSession,
} from "./serverV2Contract.js";
import {
  buildKnowledgeModelCatalog,
  errorMessage,
  fetchAllServerV2Models,
  isUnauthorized,
  mapCatalogModel,
  normalizeAuditResponse,
  normalizeMyQuota,
  normalizeServerUrl,
  parseKnowledgeModelCatalog,
  parseStoredModelApiKey,
  parseStoredTokens,
  parseStoredUser,
  readJwtExpiryMs,
  resolveGatewayBaseUrl,
  SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY,
  toUserInfo,
  type StoredModelApiKey,
  type StoredTokens,
} from "./serverV2Mapping.js";
import {
  apiTypeForProtocol,
  claimDirectProviderName,
  clearEnterpriseProviderModels,
  directApiKeyCredentialKey,
  ensureDirectProvider,
  isManagedProvider,
  listManagedProviderIds,
  pruneStaleDirectProviders,
  readManagedProviderEntry,
  readManagedModelIds,
  reconcileProviderModels,
  resolveManagedProviderForModel,
  writeEnterpriseProviders,
  type ManagedProviderApiType,
} from "./serverV2Provider.js";

const logger = createServiceLogger("serverV2Service");
const providerLogger = {
  warn: (message: string, meta?: unknown) => logger.warn(undefined, message, meta),
};
const usageLogger = {
  debug: (message: string, meta?: unknown) => logger.debug(undefined, message, meta),
  warn: providerLogger.warn,
};

const ACCESS_REFRESH_MARGIN_MS = 5 * 60_000;
const API_KEY_ROTATE_MARGIN_MS = 7 * 24 * 60 * 60_000;
const SERVER_V2_AUDIT_BATCH_SIZE = 200;
const DEFAULT_API_KEY_NAME = "睿核智伴 Desktop";

const DEFAULT_POLICY_PATH = (): string =>
  join(getZCodeDataRootDir(), REACTOR_DESKTOP_POLICY_FILE_NAME);
export {
  SERVER_V2_CREDENTIAL_KEYS,
  ServerV2PasswordChangeRequiredError,
  ServerV2ReauthenticationRequiredError,
  ServerV2UnsupportedError,
  type CreateServerV2ServiceOptions,
  type IServerV2ReactorServerService,
  type ServerV2BillingSnapshot,
  type ServerV2ResourceSession,
} from "./serverV2Contract.js";

export function createServerV2Service(
  options: CreateServerV2ServiceOptions,
): IServerV2ReactorServerService {
  const { credentials, providerSettings } = options;
  const now = options.now ?? (() => Date.now());
  const fetchImpl = options.fetchImpl ?? fetch;
  const loginWithLoopback = options.loginWithLoopback ?? loginServerV2WithLoopback;
  const apiKeyName = options.modelApiKeyName?.trim() || DEFAULT_API_KEY_NAME;
  const sessionClientType = options.sessionClientType?.trim() || "desktop";
  const sessionClientVersion = options.sessionClientVersion?.trim() || "0.0.0";

  let cachedMachineId: string | null | undefined;

  let cachedServerUrl: string | null | undefined;
  let cachedTokens: StoredTokens | null | undefined;
  let cachedUser: ReactorServerUserInfo | null | undefined;
  let cachedModelApiKey: StoredModelApiKey | null | undefined;
  let cachedProviderId: string | null | undefined;
  let cachedProviderByModelId: ReadonlyMap<string, string> = new Map();
  let cachedGatewayBaseUrl: string | null | undefined;
  /**
   * 进行中的浏览器授权登录的取消通道。
   *
   * 浏览器授权没有天然终点（用户不开页面、开错页面、走开），必须能主动放弃，
   * 否则表单会一直停在「登录中…」且输入框禁用。同一时刻只允许一个登录流程，
   * 发起新登录会中止旧的。
   */
  let loginAbort: AbortController | null = null;
  let cachedModels: readonly string[] = [];
  let clientCache: { serverUrl: string; client: ServerV2Client } | null = null;
  let refreshInFlight: Promise<StoredTokens> | null = null;
  let modelKeyInFlight: Promise<StoredModelApiKey> | null = null;
  let syncInFlight: Promise<readonly string[]> | null = null;
  let syncPending: Promise<readonly string[]> | null = null;
  let sessionGeneration = 0;
  let knowledgeCatalogWrite: Promise<void> = Promise.resolve();
  let policyInFlight: Promise<ReactorServerPolicyView> | null = null;
  let lastError: string | null = null;
  const managedMcp = createManagedMcpAccessor({
    credentials,
    credentialKey: SERVER_V2_CREDENTIAL_KEYS.mcpApiKey,
    keyName: `${apiKeyName} MCP`,
    now,
    getSession: getServerSession,
  });

  const policyCache = createReactorPolicyCache({
    filePath: options.policyFilePath ?? DEFAULT_POLICY_PATH(),
    logger: providerLogger,
  });

  function getClientFor(serverUrl: string): ServerV2Client {
    if (clientCache?.serverUrl !== serverUrl) {
      clientCache = {
        serverUrl,
        client: createServerV2Client({ baseUrl: serverUrl, fetchImpl }),
      };
    }
    return clientCache.client;
  }

  async function loadServerUrl(): Promise<string | null> {
    if (cachedServerUrl !== undefined) return cachedServerUrl;
    cachedServerUrl = (await loadCredential(SERVER_V2_CREDENTIAL_KEYS.serverUrl))?.trim() || null;
    return cachedServerUrl;
  }

  /**
   * 读取凭据并吞掉"解不开"这一类错误。
   *
   * 为什么需要：`getStatus()` 是登录页判断该渲染浏览器登录还是密码表单的唯一依据。
   * 凭据库换了密钥、或者从别的机器拷了数据目录时，`credentials.load` 会抛
   * 解密错误；一旦上抛，Renderer 拿不到 status 就退化成旧密码表单，用户填什么都登不上。
   * 这里按"没有凭据"处理（等同未登录），让用户重新走一次授权即可自愈。
   */
  async function loadCredential(key: string): Promise<string | null> {
    try {
      return await credentials.load(key);
    } catch (error) {
      logger.warn(undefined, "企业服务端凭据不可用，按未登录处理", {
        key,
        error: errorMessage(error),
      });
      await credentials.delete(key).catch(() => undefined);
      return null;
    }
  }

  async function loadTokens(): Promise<StoredTokens | null> {
    if (cachedTokens !== undefined) return cachedTokens;
    cachedTokens = parseStoredTokens(await loadCredential(SERVER_V2_CREDENTIAL_KEYS.tokens));
    return cachedTokens;
  }

  async function loadUser(): Promise<ReactorServerUserInfo | null> {
    if (cachedUser !== undefined) return cachedUser;
    cachedUser = parseStoredUser(await loadCredential(SERVER_V2_CREDENTIAL_KEYS.user));
    return cachedUser;
  }

  /** 账户页展示用的知识库模型投影（向量 / 重排序），只读、不发网络请求。 */
  async function loadKnowledgeModelsForDisplay(): Promise<readonly ReactorServerKnowledgeModel[]> {
    const catalog = parseKnowledgeModelCatalog(
      await loadCredential(SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY),
    );
    return (catalog?.models ?? [])
      .filter(
        (model): model is typeof model & { kind: "embedding" | "rerank" } =>
          model.kind === "embedding" || model.kind === "rerank",
      )
      .map((model) => ({
        id: model.model,
        displayName: model.displayName,
        kind: model.kind,
        ...(model.dimension ? { dimension: model.dimension } : {}),
      }));
  }

  async function loadModelApiKey(): Promise<StoredModelApiKey | null> {
    if (cachedModelApiKey !== undefined) return cachedModelApiKey;
    cachedModelApiKey = parseStoredModelApiKey(
      await loadCredential(SERVER_V2_CREDENTIAL_KEYS.modelApiKey),
    );
    return cachedModelApiKey;
  }

  async function loadGatewayBaseUrl(): Promise<string | null> {
    if (cachedGatewayBaseUrl !== undefined) return cachedGatewayBaseUrl;
    cachedGatewayBaseUrl =
      (await loadCredential(SERVER_V2_CREDENTIAL_KEYS.gatewayBaseUrl))?.trim() || null;
    return cachedGatewayBaseUrl;
  }

  async function loadProviderId(): Promise<string | null> {
    if (cachedProviderId !== undefined) return cachedProviderId;
    try {
      cachedProviderId = await credentials.load(REACTOR_SERVER_CREDENTIAL_KEYS.providerId);
    } catch (error) {
      logger.warn(undefined, "企业 provider 凭据不可用，按缓存失效处理", {
        error: errorMessage(error),
      });
      await credentials.delete(REACTOR_SERVER_CREDENTIAL_KEYS.providerId).catch(() => undefined);
      cachedProviderId = null;
    }
    return cachedProviderId;
  }

  async function saveTokens(serverUrl: string, tokens: ServerV2Tokens): Promise<StoredTokens> {
    const accessExpiresAt =
      tokens.expiresIn > 0
        ? now() + tokens.expiresIn * 1000
        : readJwtExpiryMs(tokens.accessToken) || now();
    const stored: StoredTokens = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      accessExpiresAt,
      tokenType: tokens.tokenType,
      scope: tokens.scope,
      ...(tokens.grantId ? { grantId: tokens.grantId } : {}),
    };
    await credentials.save(SERVER_V2_CREDENTIAL_KEYS.serverUrl, serverUrl);
    await credentials.save(SERVER_V2_CREDENTIAL_KEYS.tokens, JSON.stringify(stored));
    // 真实登录成功必须清掉本地应急标记；否则 getStatus 仍会优先返回 localMode，
    // 用户看到“已授权成功”却仍停在应急模式。
    await credentials.delete(REACTOR_SERVER_CREDENTIAL_KEYS.localMode).catch(() => undefined);
    cachedServerUrl = serverUrl;
    cachedTokens = stored;
    return stored;
  }

  async function saveUser(user: ReactorServerUserInfo): Promise<void> {
    await credentials.save(SERVER_V2_CREDENTIAL_KEYS.user, JSON.stringify(user));
    cachedUser = user;
  }

  /**
   * 令牌路由用的登录方式：未记录（老会话）按 `oauth`。
   *
   * 这个值决定 refresh/revoke 打哪个端点，必须跟令牌的实际签发链路一致；猜错会让
   * 老会话刷新失败。登录页默认形态是另一回事，见 `loadLoginModeForDisplay`。
   */
  async function loadLoginMethod(): Promise<"oauth" | "password"> {
    return (await loadCredential(SERVER_V2_CREDENTIAL_KEYS.loginMethod)) === "password"
      ? "password"
      : "oauth";
  }

  /**
   * 登录页展示用的形态：未记录时按 `password`。
   *
   * 用户普遍反馈浏览器授权不好用，新装/升级后第一次打开就该看到账号密码表单；
   * 已记录 `oauth` 的会话保持浏览器授权，不强行改掉用户上次的选择。
   */
  async function loadLoginModeForDisplay(): Promise<"oauth" | "password"> {
    return (await loadCredential(SERVER_V2_CREDENTIAL_KEYS.loginMethod)) === "oauth"
      ? "oauth"
      : "password";
  }

  async function saveLoginMethod(method: "oauth" | "password"): Promise<void> {
    await credentials.save(SERVER_V2_CREDENTIAL_KEYS.loginMethod, method);
  }

  async function saveModelApiKey(created: {
    id: string;
    api_key: string;
    name: string;
    scopes: readonly string[];
    expires_at: string;
  }): Promise<StoredModelApiKey> {
    const stored: StoredModelApiKey = {
      id: created.id,
      apiKey: created.api_key,
      name: created.name,
      scopes: created.scopes,
      expiresAt: created.expires_at,
    };
    await credentials.save(SERVER_V2_CREDENTIAL_KEYS.modelApiKey, JSON.stringify(stored));
    cachedModelApiKey = stored;
    return stored;
  }

  function queueKnowledgeCatalogWrite(task: () => Promise<void>): Promise<void> {
    const next = knowledgeCatalogWrite.catch(() => undefined).then(task);
    knowledgeCatalogWrite = next.catch(() => undefined);
    return next;
  }

  async function clearLocalSession(clearProviderModels: boolean): Promise<void> {
    sessionGeneration += 1;
    await knowledgeCatalogWrite.catch(() => undefined);
    if (clearProviderModels) {
      await clearEnterpriseProviderModels(providerSettings, providerLogger).catch(
        (error: unknown) => {
          logger.warn(undefined, "清空企业 provider 模型失败（不阻断本地会话清理）", {
            error: errorMessage(error),
          });
        },
      );
      // Reactor：登出同时清理各直连 provider 的上游密钥（legacy 同款语义）。
      try {
        for (const managedId of await listManagedProviderIds(providerSettings)) {
          await credentials.delete(directApiKeyCredentialKey(managedId)).catch(() => undefined);
        }
      } catch (error) {
        logger.warn(undefined, "清理直连上游密钥失败（不阻断本地会话清理）", {
          error: errorMessage(error),
        });
      }
    }
    cachedTokens = null;
    cachedUser = null;
    cachedModelApiKey = null;
    cachedGatewayBaseUrl = null;
    cachedModels = [];
    await credentials.delete(SERVER_V2_CREDENTIAL_KEYS.tokens).catch(() => undefined);
    await credentials.delete(SERVER_V2_CREDENTIAL_KEYS.user).catch(() => undefined);
    await credentials.delete(SERVER_V2_CREDENTIAL_KEYS.modelApiKey).catch(() => undefined);
    await credentials.delete(SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY).catch(() => undefined);
    await credentials.delete(SERVER_V2_CREDENTIAL_KEYS.gatewayBaseUrl).catch(() => undefined);
    await credentials.delete(SERVER_V2_CREDENTIAL_KEYS.loginMethod).catch(() => undefined);
    await credentials.delete(SERVER_V2_CREDENTIAL_KEYS.passwordUsername).catch(() => undefined);
  }

  async function failAuthentication(message: string, cause?: unknown): Promise<never> {
    lastError = message;
    await clearLocalSession(false);
    await policyCache.clear().catch(() => undefined);
    usageReporting.stop();
    throw new ServerV2ReauthenticationRequiredError(
      message,
      cause !== undefined ? { cause } : undefined,
    );
  }

  function refreshAccessToken(): Promise<StoredTokens> {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async () => {
      const serverUrl = await loadServerUrl();
      const current = await loadTokens();
      if (!serverUrl || !current) throw new Error("尚未登录企业服务端");
      try {
        // 刷新端点必须跟签发端点配对：密码登录的 refresh token 属于 `reactor-legacy-web`
        // 客户端，`/oauth/token` 按 client_id 精确查不到它 → invalid_grant → 用户每小时被踢
        // 回登录页。反过来 OAuth 的 token 走 `/auth/refresh` 同样查不到。
        const refreshed =
          (await loadLoginMethod()) === "password"
            ? await refreshServerV2LegacyTokens({
                serverUrl,
                refreshToken: current.refreshToken,
                fetchImpl,
              })
            : await refreshServerV2Tokens({
                serverUrl,
                refreshToken: current.refreshToken,
                ...(options.clientId ? { clientId: options.clientId } : {}),
                fetchImpl,
              });
        const saved = await saveTokens(serverUrl, refreshed);
        lastError = null;
        return saved;
      } catch (error) {
        const message = isUnauthorized(error)
          ? "企业登录已过期，请重新登录"
          : `刷新企业登录失败：${errorMessage(error)}`;
        lastError = message;
        throw new ServerV2ReauthenticationRequiredError(message, { cause: error });
      }
    })().finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  }

  async function ensureAccessToken(): Promise<string> {
    const tokens = await loadTokens();
    if (!tokens) return failAuthentication("尚未登录企业服务端");
    if (tokens.accessExpiresAt - now() > ACCESS_REFRESH_MARGIN_MS) return tokens.accessToken;
    try {
      return (await refreshAccessToken()).accessToken;
    } catch (error) {
      return failAuthentication(errorMessage(error), error);
    }
  }

  async function refreshAfterUnauthorized(staleAccessToken: string): Promise<StoredTokens> {
    const latest = await loadTokens();
    if (latest && latest.accessToken !== staleAccessToken) return latest;
    return refreshAccessToken();
  }

  async function withAccessToken<T>(operation: (accessToken: string) => Promise<T>): Promise<T> {
    const accessToken = await ensureAccessToken();
    try {
      return await operation(accessToken);
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
      let refreshed: StoredTokens;
      try {
        refreshed = await refreshAfterUnauthorized(accessToken);
      } catch (refreshError) {
        return failAuthentication("企业登录已过期，请重新登录", refreshError);
      }
      try {
        return await operation(refreshed.accessToken);
      } catch (retryError) {
        if (!isUnauthorized(retryError)) throw retryError;
        return failAuthentication("企业登录已失效，请重新登录", retryError);
      }
    }
  }

  function requireNoPasswordChange(user: ReactorServerUserInfo | null): void {
    if (user?.mustChangePassword) throw new ServerV2PasswordChangeRequiredError();
  }

  async function createNewModelApiKey(): Promise<StoredModelApiKey> {
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未配置企业服务端地址");
    const created = await withAccessToken((accessToken) =>
      getClientFor(serverUrl).createApiKey(accessToken, {
        name: apiKeyName,
        scopes: ["model:invoke"],
        expiresInDays: 90,
      }),
    );
    return saveModelApiKey(created);
  }

  async function ensureModelApiKey(forceRotate = false): Promise<StoredModelApiKey> {
    if (modelKeyInFlight) return modelKeyInFlight;
    modelKeyInFlight = (async () => {
      const current = await loadModelApiKey();
      const currentExpiry = current ? Date.parse(current.expiresAt) : Number.NaN;
      const valid =
        current !== null &&
        Number.isFinite(currentExpiry) &&
        currentExpiry - now() > API_KEY_ROTATE_MARGIN_MS;
      if (valid && !forceRotate) return current;

      const serverUrl = await loadServerUrl();
      if (!serverUrl) throw new Error("尚未配置企业服务端地址");
      if (current) {
        try {
          const rotated = await withAccessToken((accessToken) =>
            getClientFor(serverUrl).rotateApiKey(accessToken, current.id),
          );
          return saveModelApiKey(rotated);
        } catch (error) {
          if (isUnauthorized(error)) throw error;
          if (!(error instanceof ServerV2ApiError) || error.status !== 404) {
            throw error;
          }
        }
      }
      return createNewModelApiKey();
    })().finally(() => {
      modelKeyInFlight = null;
    });
    return modelKeyInFlight;
  }

  async function postAuditBatch(request: AuditBatchRequest): Promise<AuditBatchResponse> {
    if (request.events.length === 0) return { accepted: 0, duplicates: 0, rejected: [] };
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未登录企业服务端：审计事件留在本地队列");

    const aggregate: AuditBatchResponse = { accepted: 0, duplicates: 0, rejected: [] };
    for (let index = 0; index < request.events.length; index += SERVER_V2_AUDIT_BATCH_SIZE) {
      const events = request.events.slice(index, index + SERVER_V2_AUDIT_BATCH_SIZE);
      const batchId = request.batchId
        ? `${request.batchId}-${Math.floor(index / SERVER_V2_AUDIT_BATCH_SIZE) + 1}`
        : undefined;
      const payload = await withAccessToken((accessToken) =>
        getClientFor(serverUrl).desktopAuditBatch(accessToken, {
          ...(batchId ? { batchId } : {}),
          events: events as unknown as readonly Record<string, unknown>[],
        }),
      );
      const response = normalizeAuditResponse(payload);
      aggregate.rejected.push(...response.rejected);
      aggregate.accepted += response.accepted;
      aggregate.duplicates += response.duplicates;
    }
    return aggregate;
  }

  const usageReporting = createReactorUsageReporting({
    ...(options.auditOutboxPath !== undefined ? { outboxPath: options.auditOutboxPath } : {}),
    postBatch: postAuditBatch,
    isEnterpriseLoggedIn: async () => (await loadTokens()) !== null,
    isEnterpriseProvider: (providerId) => isManagedProvider(providerSettings, providerId),
    ...(options.subscribeUsageDelta ? { subscribeUsageDelta: options.subscribeUsageDelta } : {}),
    ...(options.subscribeAuditFacts ? { subscribeAuditFacts: options.subscribeAuditFacts } : {}),
    ...(options.auditFlushDebounceMs !== undefined
      ? { debounceMs: options.auditFlushDebounceMs }
      : {}),
    ...(options.auditFlushIntervalMs !== undefined
      ? { intervalMs: options.auditFlushIntervalMs }
      : {}),
    logger: usageLogger,
  });

  async function runRefreshPolicy(): Promise<ReactorServerPolicyView> {
    const serverUrl = await loadServerUrl();
    const tokens = await loadTokens();
    if (!serverUrl || !tokens) {
      await policyCache.clear();
      return policyCache.getView();
    }
    try {
      const response = await withAccessToken((accessToken) =>
        getClientFor(serverUrl).desktopPolicy(accessToken),
      );
      await policyCache.save(response.policy);
      return policyCache.getView();
    } catch (error) {
      if (error instanceof ServerV2ReauthenticationRequiredError) throw error;
      const message = errorMessage(error);
      logger.warn(undefined, "获取组织策略失败，保留上一份", { error: message });
      return policyCache.markStale(message);
    }
  }

  function refreshPolicy(): Promise<ReactorServerPolicyView> {
    policyInFlight ??= runRefreshPolicy().finally(() => {
      policyInFlight = null;
    });
    return policyInFlight;
  }

  async function getBillingSnapshot(): Promise<ServerV2BillingSnapshot> {
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未登录企业服务端");
    const client = getClientFor(serverUrl);
    const account = await withAccessToken((accessToken) => client.billingAccount(accessToken));
    const entries = await withAccessToken((accessToken) =>
      client.billingEntries(accessToken, { page: 1, pageSize: 100 }),
    );
    return { account, entries: entries.items, total: entries.total };
  }

  /**
   * 设置页钱包用的协议无关快照。
   *
   * 与 `getBillingSnapshot` 的差异只在形状：V2 的 DTO 是 snake_case 且没有 UI 需要的
   * 空值语义（`item_name` 可能是 undefined）。这里做一次显式映射，UI 不感知协议。
   */
  async function getWalletSnapshot(): Promise<ReactorServerBillingSnapshot> {
    const snapshot = await getBillingSnapshot();
    return {
      account: {
        balance: snapshot.account.balance,
        frozen: snapshot.account.frozen,
        available: snapshot.account.available,
        quota: snapshot.account.quota,
        periodStartAt: snapshot.account.period_start_at ?? null,
        periodEndAt: snapshot.account.period_end_at ?? null,
      },
      entries: snapshot.entries.map((entry) => ({
        id: entry.id,
        entryType: entry.entry_type,
        category: entry.category,
        itemName: entry.item_name ?? null,
        creditDelta: entry.credit_delta,
        balanceAfter: entry.balance_after,
        occurredAt: entry.occurred_at,
      })),
      total: snapshot.total,
    };
  }

  function mapCreditRequest(item: ServerV2CreditRequest): ReactorServerCreditRequest {
    return {
      id: item.id,
      amount: item.amount,
      reason: item.reason,
      status: item.status,
      requestedAt: item.requested_at,
      reviewedAt: item.reviewed_at ?? null,
      reviewNote: item.review_note ?? null,
    };
  }

  async function listCreditRequests(): Promise<readonly ReactorServerCreditRequest[]> {
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未登录企业服务端");
    const client = getClientFor(serverUrl);
    const page = await withAccessToken((accessToken) => client.billingCreditRequests(accessToken));
    return page.items.map(mapCreditRequest);
  }

  async function submitCreditRequest(input: {
    amount: string;
    reason: string;
  }): Promise<ReactorServerCreditRequest> {
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未登录企业服务端");
    const client = getClientFor(serverUrl);
    const created = await withAccessToken((accessToken) =>
      client.submitBillingCreditRequest(accessToken, input),
    );
    return mapCreditRequest(created);
  }

  async function getUsageOverview(): Promise<ReactorServerUsageOverview> {
    const [policyView, auditStatus] = await Promise.all([
      policyCache.getView(),
      usageReporting.getStatus(),
    ]);
    const quota = policyView.policy?.quota;
    const quotaLimit = quota?.monthlyTokenLimit ?? null;
    const thresholds = quota?.alertThresholds ?? [];
    const maxThreshold = thresholds.length > 0 ? Math.max(...thresholds) : null;
    // 本月 token 累计取服务端聚合（权威口径，对齐旧 /desktop/usage/summary 语义）。
    // 端上 outbox 只存未确认事件，做不了月度累计；积分口径（billing）单位不同，
    // 同样不冒充 token —— 额度百分比按 policy.monthlyTokenLimit 计算。
    let monthTokens: number | null = null;
    if ((await loadTokens()) !== null) {
      try {
        const serverUrl = await loadServerUrl();
        if (serverUrl) {
          const client = getClientFor(serverUrl);
          const now = new Date();
          const summary = await withAccessToken((accessToken) =>
            client.usageSummary(accessToken, {
              groupBy: "model",
              from: new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).toISOString(),
              to: now.toISOString(),
            }),
          );
          monthTokens =
            typeof summary.totals?.totalTokens === "number" &&
            Number.isFinite(summary.totals.totalTokens)
              ? summary.totals.totalTokens
              : null;
        }
      } catch (error) {
        // 旧实现同样吞错（月度累计显示为空），设置页不应因瞬时失败报错登出。
        logger.debug(undefined, "读取 V2 月度用量失败，本月累计显示为空", {
          error: errorMessage(error),
        });
      }
    }
    // 「我的额度」：V2 的 /desktop/quota/me 与月度累计同源，但每项自带 used/limit，
    // 非管理员也能正确显示进度。取不到时保持 null，UI 按旧口径回落。
    let myQuota: ReactorMyQuota | null = null;
    if ((await loadTokens()) !== null) {
      try {
        const serverUrl = await loadServerUrl();
        if (serverUrl) {
          const client = getClientFor(serverUrl);
          myQuota = normalizeMyQuota(
            await withAccessToken((accessToken) => client.myQuota(accessToken)),
          );
        }
      } catch (error) {
        logger.debug(undefined, "读取 V2 我的额度失败，按旧口径展示", {
          error: errorMessage(error),
        });
      }
    }
    const percent =
      quotaLimit !== null && quotaLimit > 0 && monthTokens !== null
        ? monthTokens / quotaLimit
        : null;
    return {
      quotaLimit,
      alertThresholds: thresholds,
      policySource: policyView.source,
      policyStale: policyView.stale,
      commandBlacklistCount: policyView.policy?.commandBlacklist.length ?? 0,
      egressAllowlistCount: policyView.policy?.egressAllowlist.length ?? 0,
      productDocsUrl: policyView.policy?.productDocsUrl ?? null,
      monthTokens,
      percent,
      quotaExceeded: percent !== null && maxThreshold !== null && percent * 100 >= maxThreshold,
      myQuota,
      pendingEvents: auditStatus.pendingEvents,
      lastFlushAt: auditStatus.lastFlushAt,
      lastError: auditStatus.lastError ?? policyView.error,
    };
  }

  async function runSyncModels(): Promise<readonly string[]> {
    const serverUrl = await loadServerUrl();
    const generation = sessionGeneration;
    const tokens = await loadTokens();
    if (!serverUrl || !tokens) return [];
    const user = await loadUser();
    requireNoPasswordChange(user);
    await providerSettings.refresh("server-v2-model-sync");
    const catalog = await withAccessToken((accessToken) =>
      fetchAllServerV2Models(getClientFor(serverUrl), accessToken),
    );
    const gatewayBaseUrl =
      options.gatewayBaseUrl?.trim().replace(/\/+$/, "") ||
      resolveGatewayBaseUrl(catalog, serverUrl);
    if (!gatewayBaseUrl) {
      throw new ServerV2UnsupportedError("模型目录缺少 model_gateway.base_url");
    }
    const models = catalog.models
      .map(mapCatalogModel)
      .filter((model): model is ReactorServerModelInfo => model !== null);
    const knowledgeCatalog = buildKnowledgeModelCatalog(catalog.models, gatewayBaseUrl);
    await queueKnowledgeCatalogWrite(async () => {
      if (generation !== sessionGeneration) return;
      await credentials.save(
        SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY,
        JSON.stringify(knowledgeCatalog),
      );
    });
    // Reactor：直连分组（legacy 同款语义）——按 (直连地址, 协议族) 分组建直连 provider，
    // 同名模型直连优先；直连密钥按 providerId 进凭据库（不进配置文件），
    // 服务端撤掉直连配置后 prune 自动回收。表面由服务端统一管控，
    // 实际每个客户端按用户自己的出口 IP 直连上游，避免本地部署上游并发被网关集中打满。
    const directGroups = new Map<
      string,
      {
        baseUrl: string;
        apiType: ManagedProviderApiType;
        providerName: string | null;
        models: ReactorServerModelInfo[];
      }
    >();
    const directModelIds = new Set<string>();
    for (const model of models) {
      if (!model.directBaseUrl || model.directBaseUrl === gatewayBaseUrl) continue;
      const apiType = apiTypeForProtocol(model.protocol);
      const key = `${model.directBaseUrl}::${apiType}`;
      const group = directGroups.get(key) ?? {
        baseUrl: model.directBaseUrl,
        apiType,
        providerName: null,
        models: [],
      };
      if (!group.providerName && model.providerName) group.providerName = model.providerName;
      group.models.push(model);
      directGroups.set(key, group);
      directModelIds.add(model.id);
    }
    const gatewayModels = models.filter(
      (model) =>
        (!model.directBaseUrl || model.directBaseUrl === gatewayBaseUrl) &&
        !directModelIds.has(model.id),
    );
    const providers = await writeEnterpriseProviders(
      providerSettings,
      gatewayBaseUrl,
      gatewayModels,
      await loadProviderId(),
      providerLogger,
    );
    cachedProviderId = providers.primaryProviderId;
    const providerByModelId = new Map(providers.providerByModelId);
    const activeDirectKeys = new Set<string>();
    const reservedNames = new Set<string>();
    for (const group of directGroups.values()) {
      activeDirectKeys.add(`${group.baseUrl}::${group.apiType}`);
      try {
        const name = await claimDirectProviderName(
          providerSettings,
          group.baseUrl,
          reservedNames,
          group.providerName,
        );
        reservedNames.add(name.trim().toLocaleLowerCase());
        const providerId = await ensureDirectProvider(
          providerSettings,
          group.baseUrl,
          group.apiType,
          name,
          providerLogger,
        );
        await reconcileProviderModels(providerSettings, providerId, group.models, providerLogger);
        for (const model of group.models) providerByModelId.set(model.id, providerId);
        const directApiKey = group.models.find((model) => model.directApiKey)?.directApiKey ?? null;
        if (directApiKey) {
          await credentials.save(directApiKeyCredentialKey(providerId), directApiKey);
        } else if (await credentials.load(directApiKeyCredentialKey(providerId))) {
          // 本轮没下发 direct_api_key（旧服务端、字段缺失或单条模型未配置密钥）时，
          // 不能删掉上一轮已保存的密钥：删掉会让直连请求退回占位符并稳定 401，
          // 而用户只看到「Provider authentication failed」，无法判断是密钥丢了。
          providerLogger.warn(
            `直连 provider 本轮未下发上游密钥，保留已保存的密钥: ${group.baseUrl}`,
          );
        }
      } catch (error) {
        // 直连是"绕开上游 IP 限流"的优化：单个地址配错只跳过它、不抛给调用方，
        // 那些模型本轮不进下拉，仍可由管理员撤掉直连后回落网关。
        providerLogger.warn(
          `直连 provider 准备失败，该地址的模型本次不下发: ${errorMessage(error)}`,
        );
      }
    }
    await pruneStaleDirectProviders(
      providerSettings,
      gatewayBaseUrl,
      activeDirectKeys,
      providerLogger,
    );
    cachedProviderByModelId = providerByModelId;
    await credentials.save(REACTOR_SERVER_CREDENTIAL_KEYS.providerId, providers.primaryProviderId);
    await credentials.save(SERVER_V2_CREDENTIAL_KEYS.gatewayBaseUrl, gatewayBaseUrl);
    cachedGatewayBaseUrl = gatewayBaseUrl;
    cachedModels = models.map((model) => model.id);
    return cachedModels;
  }

  function syncModels(): Promise<readonly string[]> {
    if (!syncInFlight) {
      syncInFlight = runSyncModels().finally(() => {
        syncInFlight = null;
      });
      return syncInFlight;
    }
    syncPending ??= syncInFlight
      .catch(() => [])
      .then(() => {
        syncPending = null;
        return syncModels();
      });
    return syncPending;
  }

  async function getStatus(): Promise<ReactorServerStatus> {
    const serverUrl = await loadServerUrl();
    const tokens = await loadTokens();
    // 安装/升级后先清掉上一个版本遗留的本地应急标记，强制重新登录。
    await resetLocalModeAfterVersionChange(credentials, REACTOR_SERVER_CREDENTIAL_KEYS.localMode);
    // 本地应急模式优先：没有企业会话，但必须放行工作区，否则重启后又回登录页。
    // 有真实登录令牌时绝不能走应急分支：即使旧标记删除失败，也必须以企业身份进入。
    if (!tokens && (await credentials.load(REACTOR_SERVER_CREDENTIAL_KEYS.localMode))) {
      let localModels: readonly string[] = cachedModels;
      if (localModels.length === 0) {
        try {
          localModels = await readManagedModelIds(providerSettings);
        } catch {
          localModels = [];
        }
      }
      return {
        configured: Boolean(serverUrl),
        loggedIn: true,
        localMode: true,
        serverUrl,
        gatewayBaseUrl: serverUrl ? normalizeServerUrl(serverUrl) : null,
        user: null,
        models: localModels,
        lastError: null,
        apiMode: "v2",
        apiModePending: getReactorServerApiMode(),
        dataScopeSwitchRequired: false,
      };
    }
    let loggedIn = false;
    if (serverUrl && tokens) {
      if (tokens.accessExpiresAt - now() > ACCESS_REFRESH_MARGIN_MS) {
        loggedIn = true;
      } else {
        try {
          await refreshAccessToken();
          loggedIn = true;
        } catch {
          loggedIn = false;
        }
      }
    }
    // 模型目录只是登录态的附带信息。provider 配置读取失败（如内置 provider 资源缺失）
    // 不能让整个 getStatus 失败：登录页靠这个返回值判断该渲染浏览器登录还是密码表单，
    // 一旦抛错，Renderer 拿不到 loginMode 就会退化成旧的账号密码表单。
    let models: readonly string[] = cachedModels;
    if (models.length === 0) {
      try {
        models = await readManagedModelIds(providerSettings);
      } catch (error) {
        logger.warn(undefined, "读取企业 provider 模型目录失败，按空目录返回", {
          error: errorMessage(error),
        });
        models = [];
      }
    }
    return {
      configured: Boolean(serverUrl),
      loggedIn,
      loginMode: await loadLoginModeForDisplay(),
      serverUrl,
      gatewayBaseUrl: await loadGatewayBaseUrl(),
      user: await loadUser(),
      models,
      // 知识库模型（向量/重排序）走独立目录，账户页只读展示，不进对话模型选择器。
      knowledgeModels: await loadKnowledgeModelsForDisplay(),
      lastError,
      apiMode: "v2",
      apiModePending: getReactorServerApiMode(),
      // v2 协议不写数据命名空间 marker（`writeZCodeDataScopeMarker` 只存在于 legacy 服务），
      // 记忆 / 审计的数据根因此不会按 uid 分目录，登录后不存在「本进程 scope 与身份不符」
      // 的窗口 —— 恒为 false，登录成功直接进工作区。
      dataScopeSwitchRequired: false,
    };
  }

  async function login(input: ReactorServerLoginInput): Promise<ReactorServerStatus> {
    // 本地应急模式：在「服务端地址」框里填固定口令即可跳过浏览器授权，直接进本地工作区。
    // ⚠ 必须在 normalizeServerUrl 之前判定：口令不是合法地址，先 normalize 会直接抛错。
    // 也必须在任何网络请求之前：断网时连授权页都打不开，只有这条路能进去。
    // 口令填在地址框而非单独密码框，是为了不让旁人一眼看出存在后门。
    if (
      REACTOR_SERVER_LOCAL_MODE_PASSWORD &&
      input.serverUrl.trim() === REACTOR_SERVER_LOCAL_MODE_PASSWORD
    ) {
      await credentials.save(REACTOR_SERVER_CREDENTIAL_KEYS.localMode, new Date().toISOString());
      lastError = null;
      logger.warn(undefined, "已进入本地应急模式（未连接企业服务端）");
      return getStatus();
    }
    let serverUrl = normalizeServerUrl(input.serverUrl);
    // 新登录可能换服务端/用户：先作废旧知识库投影，避免旧目录配新 Key 被并发使用。
    sessionGeneration += 1;
    await knowledgeCatalogWrite.catch(() => undefined);
    await credentials.delete(SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY).catch(() => undefined);
    await credentials.delete(SERVER_V2_CREDENTIAL_KEYS.gatewayBaseUrl).catch(() => undefined);
    cachedGatewayBaseUrl = null;
    // V2 凭据由浏览器授权页收集；保留旧字段只为不破坏 IReactorServerLoginInput。
    const previousKey = await loadModelApiKey();
    // 每次登录一个独立的取消通道：用户点「取消」或再次发起登录时，
    // 上一次的回调等待必须立刻结束，否则表单会一直被禁用。
    loginAbort?.abort();
    const abort = new AbortController();
    loginAbort = abort;
    let tokens: ServerV2Tokens;
    try {
      tokens = await loginWithLoopback({
        serverUrl,
        openExternal: options.openExternal,
        ...(options.clientId ? { clientId: options.clientId } : {}),
        ...(options.scopes ? { scopes: options.scopes } : {}),
        ...(options.loginTimeoutMs !== undefined ? { timeoutMs: options.loginTimeoutMs } : {}),
        // 管理台前端地址与 API 端口不同时，以 OAuth issuer 为准持久化，
        // 否则后续模型目录/知识库同步仍会打到代理入口。
        onResolvedServerUrl: (resolved) => {
          serverUrl = normalizeServerUrl(resolved);
        },
        signal: abort.signal,
        fetchImpl,
      });
    } finally {
      // 只清理自己这一份，避免把并发登录的新通道也清掉。
      if (loginAbort === abort) loginAbort = null;
    }
    await saveTokens(serverUrl, tokens);
    await saveLoginMethod("oauth");

    try {
      const profile = await getClientFor(serverUrl).profile(tokens.accessToken);
      const user = toUserInfo(profile);
      await saveUser(user);
      lastError = null;
      if (user.mustChangePassword) {
        if (previousKey) {
          await credentials.delete(SERVER_V2_CREDENTIAL_KEYS.modelApiKey).catch(() => undefined);
          cachedModelApiKey = null;
        }
        await clearEnterpriseProviderModels(providerSettings, providerLogger).catch(
          () => undefined,
        );
        // 默认密码账号不再被踢回浏览器改密页，也不再抛错打断登录：保留会话并返回
        // 「已登录 + mustChangePassword」状态，由 Root 的强制改密弹窗拦住工作区。
        // 抛错会让登录页把它当失败处理，用户永远进不到弹窗。
        lastError = "账号需要先修改初始密码";
        return getStatus();
      }

      const modelKey = await createNewModelApiKey();
      if (previousKey && previousKey.id !== modelKey.id) {
        await getClientFor(serverUrl)
          .revokeApiKey(tokens.accessToken, previousKey.id)
          .catch(() => undefined);
      }
      try {
        await syncModels();
      } catch (error) {
        lastError = errorMessage(error);
        logger.warn(undefined, "登录成功但模型目录同步失败（不影响登录，可稍后重试）", {
          serverUrl,
          error: lastError,
        });
      }
      usageReporting.start();
      void usageReporting.flushNow().catch((error: unknown) => {
        logger.warn(undefined, "登录后补传用量失败（事件仍在本地队列）", {
          error: errorMessage(error),
        });
      });
      void refreshPolicy().catch((error: unknown) => {
        logger.warn(undefined, "登录后拉取组织策略失败", {
          error: errorMessage(error),
        });
      });
    } catch (error) {
      await clearLocalSession(false);
      lastError = errorMessage(error);
      throw error;
    }

    if (options.onLoginSuccess) {
      void Promise.resolve(options.onLoginSuccess()).catch((error: unknown) => {
        logger.warn(undefined, "登录后钩子失败（不阻断登录）", {
          error: errorMessage(error),
        });
      });
    }
    logger.info(undefined, "Server-V2 登录成功", { serverUrl });
    return getStatus();
  }

  async function loginWithPassword(input: {
    serverUrl: string;
    username: string;
    password: string;
  }): Promise<ReactorServerStatus> {
    const serverUrl = normalizeServerUrl(input.serverUrl);
    const response = await fetchImpl(`${serverUrl}/auth/login`, {
      method: "POST",
      // 桌面端显式声明来源：服务端据此跳过 Web 端受众策略（webAccess 只管 Web 管理台）。
      // 不能靠 Origin/Sec-Fetch-Site 推断——Web 网关同样在服务端调用这个接口。
      headers: { "content-type": "application/json", "X-MAI-Client": "desktop" },
      body: JSON.stringify({ username: input.username, password: input.password }),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) {
      const error = payload?.["error"];
      const message =
        typeof error === "object" &&
        error !== null &&
        typeof (error as { message?: unknown }).message === "string"
          ? (error as { message: string }).message
          : `登录失败（HTTP ${response.status}）`;
      throw new ServerV2ReauthenticationRequiredError(message);
    }
    const accessToken = typeof payload?.["accessToken"] === "string" ? payload["accessToken"] : "";
    const refreshToken =
      typeof payload?.["refreshToken"] === "string" ? payload["refreshToken"] : "";
    if (!accessToken || !refreshToken) {
      throw new ServerV2ReauthenticationRequiredError("身份服务未返回有效令牌");
    }
    const expiresAt = readJwtExpiryMs(accessToken);
    const expiresIn = expiresAt > 0 ? Math.max(1, Math.floor((expiresAt - now()) / 1000)) : 3600;
    const tokens: ServerV2Tokens = {
      accessToken,
      refreshToken,
      tokenType: "Bearer",
      expiresIn,
      scope: "",
    };
    sessionGeneration += 1;
    await credentials.delete(SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY).catch(() => undefined);
    await credentials.delete(SERVER_V2_CREDENTIAL_KEYS.gatewayBaseUrl).catch(() => undefined);
    cachedGatewayBaseUrl = null;
    const previousKey = await loadModelApiKey();
    await saveTokens(serverUrl, tokens);
    await saveLoginMethod("password");
    await credentials.save(SERVER_V2_CREDENTIAL_KEYS.passwordUsername, input.username.trim());
    const profile = await getClientFor(serverUrl).profile(accessToken);
    const passwordUser =
      typeof payload?.["user"] === "object" && payload["user"] !== null
        ? (payload["user"] as Record<string, unknown>)
        : null;
    const user = options.webUidFromPasswordLogin
      ? {
          ...toUserInfo(profile),
          uid:
            typeof passwordUser?.["uid"] === "string" && passwordUser["uid"]
              ? passwordUser["uid"]
              : toUserInfo(profile).uid,
          name:
            typeof passwordUser?.["name"] === "string" && passwordUser["name"]
              ? passwordUser["name"]
              : profile.name,
          role:
            typeof passwordUser?.["role"] === "string" && passwordUser["role"]
              ? passwordUser["role"]
              : profile.role,
          mustChangePassword: passwordUser?.["mustChangePassword"] === true,
        }
      : toUserInfo(profile);
    await saveUser(user);
    if (user.mustChangePassword) {
      // 同 OAuth 分支：保留会话并返回已登录状态，交给强制改密弹窗处理。
      return getStatus();
    }
    const modelKey = await createNewModelApiKey();
    if (previousKey && previousKey.id !== modelKey.id) {
      await getClientFor(serverUrl)
        .revokeApiKey(accessToken, previousKey.id)
        .catch(() => undefined);
    }
    await syncModels().catch((error: unknown) => {
      lastError = errorMessage(error);
      logger.warn(undefined, "登录成功但模型目录同步失败", { serverUrl, error: lastError });
    });
    usageReporting.start();
    void refreshPolicy().catch(() => undefined);
    lastError = null;
    if (options.onLoginSuccess) {
      void Promise.resolve(options.onLoginSuccess()).catch(() => undefined);
    }
    logger.info(undefined, "Server-V2 Web 密码登录成功", { serverUrl });
    return getStatus();
  }

  async function logout(): Promise<void> {
    const serverUrl = await loadServerUrl();
    const tokens = await loadTokens();
    const modelKey = await loadModelApiKey();
    await usageReporting.flushNow().catch(() => undefined);
    usageReporting.stop();
    await managedMcp.clear();

    if (serverUrl && tokens) {
      const client = getClientFor(serverUrl);
      // 登出撤销同样按登录方式分流：密码会话的令牌不在 OAuth 家族里，`/oauth/revoke`
      // 会静默失败、服务端令牌继续有效；旧 Web 契约的登出按 access token 吊销整个 grant。
      const loginMethod = await loadLoginMethod();
      const revoke =
        loginMethod === "password"
          ? logoutServerV2LegacySession({
              serverUrl,
              accessToken: tokens.accessToken,
              fetchImpl,
            })
          : revokeServerV2Token({
              serverUrl,
              token: tokens.refreshToken,
              ...(options.clientId ? { clientId: options.clientId } : {}),
              fetchImpl,
            });
      await revoke.catch((error: unknown) => {
        logger.warn(undefined, "Server-V2 登出撤销失败（本地仍会清理）", {
          error: errorMessage(error),
        });
      });
      if (modelKey) {
        await client.revokeApiKey(tokens.accessToken, modelKey.id).catch(() => undefined);
      }
    }

    await clearLocalSession(true);
    await policyCache.clear();
    lastError = null;
    if (options.onLogout) {
      await Promise.resolve(options.onLogout()).catch((error: unknown) => {
        logger.warn(undefined, "登出后钩子失败（本地会话已清理）", {
          error: errorMessage(error),
        });
      });
    }
    logger.info(undefined, "Server-V2 已登出");
  }

  async function resolveGatewayAuth(
    providerId: string,
    modelId: string,
  ): Promise<ReactorServerRequestAuth | null> {
    if (!(await isManagedProvider(providerSettings, providerId))) return null;
    requireNoPasswordChange(await loadUser());
    // Reactor：直连 provider（baseUrl ≠ 网关地址）不经网关，网关令牌没有意义。
    // 直连上游按其 API Key 鉴权，真密钥在 syncModels 时按 providerId 存入凭据库；
    // 未下发时用占位值（内网免鉴权上游）——null 会被上层解读为"未登录"，不能返回。
    const entry = await readManagedProviderEntry(providerSettings, providerId);
    const api = entry?.config.api as { baseUrl?: unknown } | undefined;
    const directBaseUrl = typeof api?.baseUrl === "string" ? api.baseUrl : undefined;
    if (directBaseUrl && cachedGatewayBaseUrl && directBaseUrl !== cachedGatewayBaseUrl) {
      await ensureAccessToken();
      const directKey = await credentials.load(directApiKeyCredentialKey(providerId));
      if (directKey) {
        logger.debug(undefined, "直连 provider 请求使用上游密钥", {
          providerId,
          modelId,
          directBaseUrl,
        });
        return { apiKey: directKey };
      }
      logger.debug(undefined, "直连 provider 请求使用占位凭据", {
        providerId,
        modelId,
        directBaseUrl,
      });
      // 占位符打到真实上游必然 401。明确提示「密钥缺失」而不是让用户去猜认证问题，
      // 并指出恢复方式：重新同步模型目录（或重新登录）即可从服务端重新拉取密钥。
      logger.warn(undefined, "直连 provider 缺少上游密钥，请求将失败，请重新同步模型目录", {
        providerId,
        modelId,
        directBaseUrl,
      });
      return { apiKey: REACTOR_SERVER_API_KEY_SENTINEL };
    }
    await ensureAccessToken();
    const modelKey = await ensureModelApiKey();
    logger.debug(undefined, "为企业模型请求现场解析 V2 API Key", { providerId, modelId });
    return { apiKey: modelKey.apiKey };
  }

  async function getServerSession(): Promise<ServerV2ResourceSession | null> {
    const serverUrl = await loadServerUrl();
    const tokens = await loadTokens();
    if (!serverUrl || !tokens) return null;
    return {
      serverUrl,
      accessToken: await ensureAccessToken(),
      client: getClientFor(serverUrl),
    };
  }

  async function withSession<T>(
    operation: (session: ServerV2ResourceSession) => Promise<T>,
  ): Promise<T> {
    const session = await getServerSession();
    if (!session) throw new Error("尚未登录企业服务端");
    return operation(session);
  }

  async function refreshProfile(): Promise<ReactorServerUserInfo> {
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未登录企业服务端");
    const profile = await withAccessToken((accessToken) =>
      getClientFor(serverUrl).profile(accessToken),
    );
    let user = toUserInfo(profile);
    if (options.webUidFromPasswordLogin) {
      const existing = await loadUser();
      if (existing?.uid) user = { ...user, uid: existing.uid };
    }
    await saveUser(user);
    return user;
  }

  async function updateProfile(input: {
    name?: string;
    email?: string;
  }): Promise<ReactorServerStatus> {
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未登录企业服务端");
    const result = await withAccessToken((accessToken) =>
      getClientFor(serverUrl).updateProfile(accessToken, input),
    );
    let user = toUserInfo(result.user);
    const existing = await loadUser();
    // PATCH /me 的回执不带 has_password；保留上一份，避免改完昵称后内联改密入口消失。
    if (user.hasPassword === undefined && existing?.hasPassword !== undefined) {
      user = { ...user, hasPassword: existing.hasPassword };
    }
    // Web 端 uid 是账号名而不是服务端用户 id，沿用 refreshProfile 的保留规则。
    if (options.webUidFromPasswordLogin && existing?.uid) {
      user = { ...user, uid: existing.uid };
    }
    await saveUser(user);
    return getStatus();
  }

  async function rotateModelApiKey(): Promise<void> {
    await ensureModelApiKey(true);
  }

  async function getProviderForModel(modelId: string): Promise<string | null> {
    const id = modelId.trim();
    if (!id) return null;
    const cached = cachedProviderByModelId.get(id);
    if (cached) return cached;
    const resolved = await resolveManagedProviderForModel(providerSettings, id);
    if (!resolved) return loadProviderId();
    cachedProviderByModelId = new Map(cachedProviderByModelId).set(id, resolved);
    return resolved;
  }

  async function getClient(): Promise<ServerV2Client> {
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未配置企业服务端地址");
    return getClientFor(serverUrl);
  }

  // V2 改密依赖浏览器会话 + CSRF（无 Bearer 等价接口）；桌面端只能代跳服务端网页，
  // 与首登强制改密（登录发现 must_change_password 后清会话开网页）保持同一条路径。
  async function openChangePasswordPage(): Promise<void> {
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未登录企业服务端");
    await Promise.resolve(options.openExternal(`${serverUrl}/change-password`));
  }

  async function getOrCreateMachineId(): Promise<string> {
    if (cachedMachineId) return cachedMachineId;
    const stored = (await loadCredential(SERVER_V2_CREDENTIAL_KEYS.machineId))?.trim();
    if (stored) {
      cachedMachineId = stored;
      return stored;
    }
    const generated = randomUUID();
    await credentials.save(SERVER_V2_CREDENTIAL_KEYS.machineId, generated);
    cachedMachineId = generated;
    return generated;
  }

  async function reportSessionUpsert(
    sessionId: string,
    body: Record<string, unknown>,
  ): Promise<{ state_seq: number; acked_turn: number; server_time: string }> {
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未登录企业服务端");
    const machineId = await getOrCreateMachineId();
    return withAccessToken((accessToken) =>
      getClientFor(serverUrl).sessionUpsert(accessToken, sessionId, machineId, body),
    );
  }

  async function reportSessionTurns(
    sessionId: string,
    afterTurn: number,
    body: Record<string, unknown>,
  ): Promise<{
    acked_turn: number;
    accepted: number;
    duplicates: number;
    snapshots_acked: readonly string[];
  }> {
    const serverUrl = await loadServerUrl();
    if (!serverUrl) throw new Error("尚未登录企业服务端");
    const machineId = await getOrCreateMachineId();
    return withAccessToken((accessToken) =>
      getClientFor(serverUrl).sessionTurns(accessToken, sessionId, machineId, afterTurn, body),
    );
  }

  if (options.bootstrapOnStart === true) {
    void (async () => {
      if ((await loadTokens()) === null) {
        await policyCache.clear();
        return;
      }
      const user = await loadUser();
      if (user?.mustChangePassword) return;
      usageReporting.start();
      await refreshPolicy().catch((error: unknown) => {
        logger.warn(undefined, "启动拉取组织策略失败", { error: errorMessage(error) });
      });
      await usageReporting.flushNow().catch(() => undefined);
    })();
  }

  return {
    getStatus,
    getSessionIdentity: async () => {
      const serverUrl = await loadServerUrl();
      return serverUrl ? loadUser() : null;
    },
    loginWithPassword,
    login,
    logout,
    changePassword: async (oldPassword: string, newPassword: string) => {
      const serverUrl = await loadServerUrl();
      const tokens = await loadTokens();
      if (!serverUrl || !tokens) throw new Error("尚未登录企业服务端");
      try {
        await withAccessToken((accessToken) =>
          getClientFor(serverUrl).changePassword(accessToken, oldPassword, newPassword),
        );
      } catch (error) {
        // 老服务端没有 /api/v1/me/password：密码登录回落到旧兼容端点，OAuth 只能走网页。
        if (error instanceof ServerV2ApiError && error.status === 404) {
          if ((await loadLoginMethod()) !== "password") {
            throw new ServerV2UnsupportedError(
              "当前服务端不支持桌面内改密，请前往服务端网页修改密码",
            );
          }
          await withAccessToken((accessToken) =>
            getClientFor(serverUrl).changePasswordWithToken(accessToken, oldPassword, newPassword),
          );
        } else {
          throw error;
        }
      }
      // 服务端改密会吊销全部会话/令牌：有保存的账号名就自动重登；OAuth 账号没有
      // 保存密码，清会话后回登录页重新登录（改密本身已成功，不能报成失败）。
      const username = (await loadCredential(SERVER_V2_CREDENTIAL_KEYS.passwordUsername))?.trim();
      await clearLocalSession(false);
      if (!username) return getStatus();
      await loginWithPassword({ serverUrl, username, password: newPassword });
      return getStatus();
    },
    openChangePasswordPage,
    syncModels,
    resolveGatewayAuth,
    isEnterpriseProvider: (providerId) => isManagedProvider(providerSettings, providerId),
    flushUsageReports: (): Promise<ReactorServerAuditStatus> => usageReporting.flushNow(),
    getUsageReportStatus: (): Promise<ReactorServerAuditStatus> => usageReporting.getStatus(),
    refreshPolicy,
    getPolicy: () => policyCache.getView(),
    getPolicySnapshot: () => policyCache.peekPolicy(),
    getUsageOverview,
    getManagedMcpRelayAuth: async () => {
      // V2 当前没有旧桌面端 MCP relay 的短期凭据与数据面；不能伪造 token/serverUrl。
      return null;
    },
    // 本实现就是 v2 链路，返回常量而不是读 marker：marker 可能已被用户改成 legacy
    // （切换后尚未重启），此时界面必须显示「当前实际是新版」。
    getApiMode: async () => "v2",
    setApiMode: async (mode) => {
      const changed = getReactorServerApiMode() !== mode;
      writeReactorServerApiMode(mode);
      logger.info(undefined, "企业服务端协议偏好已更新，重启后生效", { mode });
      // 切回旧协议时清掉 V2 专属状态（OAuth token / API Key / 策略缓存 / 知识库模型目录）。
      // 留着会让旧链路读到 V2 格式的凭据，表现为登录态判断错乱。
      // 企业 provider 模型清单由 V2 自己写，切走后必须一并清空。
      if (changed && mode === "legacy") {
        await clearLocalSession(true).catch((error: unknown) => {
          logger.warn(undefined, "切换协议时清理 V2 会话失败（不阻断切换）", {
            error: errorMessage(error),
          });
        });
        await policyCache.clear().catch(() => undefined);
      }
    },
    getClient,
    getServerSession,
    getSessionReportingIdentity: async () => ({
      machineId: await getOrCreateMachineId(),
      clientType: sessionClientType,
      clientVersion: sessionClientVersion,
    }),
    reportSessionUpsert,
    reportSessionTurns,
    withSession,
    refreshProfile,
    updateProfile,
    rotateModelApiKey,
    rotateGatewayAuth: rotateModelApiKey,
    getProviderForModel,
    getManagedMcpConnection: managedMcp.getConnection,
    getBillingSnapshot,
    // 设置页钱包用：协议无关形状（camelCase），旧服务端不实现时为 undefined。
    getWalletSnapshot,
    listCreditRequests,
    submitCreditRequest,
    postAuditBatch,
    cancelLogin: () => {
      // 只中止当前这一轮；login 自己的 finally 会清引用。
      loginAbort?.abort();
    },
  };
}

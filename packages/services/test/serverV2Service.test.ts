/**
 * Server-V2 IReactorServerService 适配器回归。
 *
 * 运行：
 *   pnpm --filter @zcode/services exec tsx --test test/serverV2Service.test.ts
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { isReactorServerManagedApiKey, REACTOR_DESKTOP_POLICY_FILE_NAME } from "@zcode/shared";
import type { ICredentialService } from "../src/credential/credential.js";
import type { IProviderSettingsService } from "../src/model-provider/providerFacadeServices.js";
import type { ReactorServerLoginInput } from "../src/reactor-server/reactorServer.js";
import {
  loadServerV2KnowledgeModelConfig,
  SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY,
} from "../src/reactor-server/serverV2Mapping.js";
import {
  createServerV2Service,
  SERVER_V2_CREDENTIAL_KEYS,
  ServerV2ReauthenticationRequiredError,
  ServerV2UnsupportedError,
} from "../src/reactor-server/serverV2Service.js";

const SERVER_URL = "http://server-v2.test:8800";
const GATEWAY_URL = "https://gateway.test/v1";

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
  readonly authorization: string | null;
}

interface StubProvider {
  readonly providerId: string;
  providerName: string;
  config: Record<string, unknown> | null;
  readonly modelIds: Set<string>;
}

interface HarnessOptions {
  readonly profile?: Record<string, unknown>;
  readonly models?: readonly Record<string, unknown>[];
  readonly modelStatus?: number;
  readonly refreshStatus?: number;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function parseJsonBody(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/** 旧 Web 契约的 access token 是无签名 JWT；`saveTokens` 靠它的 `exp` 推过期时间。 */
function legacyJwt(subject: string, expiresAtMs: number): string {
  const payload = Buffer.from(
    JSON.stringify({ sub: subject, exp: Math.floor(expiresAtMs / 1000) }),
    "utf8",
  ).toString("base64url");
  return `eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.${payload}.`;
}

function defaultCatalog(models?: readonly Record<string, unknown>[]): Record<string, unknown> {
  return {
    models: models ?? [
      {
        id: "model-text",
        model: "gpt-text@model-text",
        display_name: "GPT Text",
        protocol: "openai_chat_completions",
        kind: "text",
        context_window_tokens: 128000,
        max_output_tokens: 8192,
        supports_vision: true,
        supports_reasoning: true,
      },
      {
        id: "model-chat",
        model: "gpt-chat@model-chat",
        display_name: "GPT Chat",
        protocol: "openai_chat_completions",
        kind: "chat",
      },
      {
        id: "model-legacy",
        model: "legacy@model-legacy",
        display_name: "Legacy",
        protocol: "openai_chat_completions",
      },
      {
        id: "model-embedding",
        model: "embedding@model-embedding",
        display_name: "Embedding",
        protocol: "openai_embeddings",
        kind: "embedding",
        embedding_config: { dimension: 1536 },
      },
      {
        id: "model-image",
        model: "image@model-image",
        display_name: "Image",
        protocol: "image",
        kind: "image",
      },
    ],
    total_count: models?.length ?? 5,
    page: 1,
    page_size: 200,
    model_gateway: { base_url: `${GATEWAY_URL}/`, authentication: "api_key" },
  };
}

async function createHarness(options: HarnessOptions = {}) {
  const directory = await mkdtemp(join(tmpdir(), "server-v2-service-"));
  const clock = { value: Date.parse("2026-11-28T00:00:00Z") };
  const credentialsStore = new Map<string, string>();
  const requests: RecordedRequest[] = [];
  const providers = new Map<string, StubProvider>();
  const apiKeys = new Map<string, Record<string, unknown>>();
  let providerSequence = 0;
  let providerRevision = 0;
  let keySequence = 0;
  let refreshCalls = 0;
  let legacyRefreshCalls = 0;
  let legacyLogoutCalls = 0;
  let rotateCalls = 0;
  let createKeyCalls = 0;

  const issueTokens = (suffix: string, expiresIn = 3600) => ({
    accessToken: `access-${suffix}`,
    refreshToken: `refresh-${suffix}`,
    tokenType: "Bearer",
    expiresIn,
    scope: "model:invoke",
  });
  const issueOAuthPayload = (suffix: string, expiresIn = 3600) => ({
    access_token: `access-${suffix}`,
    refresh_token: `refresh-${suffix}`,
    token_type: "Bearer",
    expires_in: expiresIn,
    scope: "model:invoke",
  });

  const providerView = () => ({
    revision: ++providerRevision,
    providers: [...providers.values()].map((provider) => ({
      providerId: provider.providerId,
      providerName: provider.providerName,
      ...(provider.config
        ? {
            personalConfig: {
              ...provider.config,
              personalModelIds: [...provider.modelIds],
            },
          }
        : {}),
      effectiveConfig: provider.config ?? {},
    })),
  });

  const providerSettings = {
    getView: async () => providerView(),
    refresh: async () => providerView(),
    createPersonalProvider: async (input?: { providerName?: string }) => {
      const providerId = `provider-${++providerSequence}`;
      providers.set(providerId, {
        providerId,
        providerName: input?.providerName ?? "Provider",
        config: null,
        modelIds: new Set(),
      });
      return { providerId };
    },
    savePersonalProviderOverlay: async (
      providerId: string,
      config: Record<string, unknown>,
      metadata?: { providerName?: string },
    ) => {
      const provider = providers.get(providerId);
      assert.ok(provider, `missing provider ${providerId}`);
      provider.config = config;
      if (metadata?.providerName) provider.providerName = metadata.providerName;
      return providerView();
    },
    deletePersonalProvider: async (providerId: string) => {
      providers.delete(providerId);
      return providerView();
    },
    addPersonalModel: async (providerId: string, modelId: string) => {
      const provider = providers.get(providerId);
      assert.ok(provider, `missing provider ${providerId}`);
      provider.modelIds.add(modelId);
      return providerView();
    },
    savePersonalModelDraft: async (input: { providerId: string; nextModelId: string }) => {
      const provider = providers.get(input.providerId);
      assert.ok(provider, `missing provider ${input.providerId}`);
      provider.modelIds.add(input.nextModelId);
      return providerView();
    },
    deletePersonalModel: async (providerId: string, modelId: string) => {
      const provider = providers.get(providerId);
      assert.ok(provider, `missing provider ${providerId}`);
      provider.modelIds.delete(modelId);
      return providerView();
    },
  } as unknown as IProviderSettingsService;

  const credentials = {
    load: async (key: string) => credentialsStore.get(key) ?? null,
    save: async (key: string, value: string) => {
      credentialsStore.set(key, value);
    },
    delete: async (key: string) => {
      credentialsStore.delete(key);
    },
  } as unknown as ICredentialService;

  const fetchImpl: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const rawBody = typeof init?.body === "string" ? init.body : null;
    const headers = new Headers(init?.headers);
    requests.push({
      method,
      url,
      body: parseJsonBody(rawBody),
      authorization: headers.get("authorization"),
    });

    const parsed = new URL(url);
    const path = parsed.pathname;
    const jsonBody =
      typeof parseJsonBody(rawBody) === "object" && parseJsonBody(rawBody) !== null
        ? (parseJsonBody(rawBody) as Record<string, unknown>)
        : {};

    if (method === "POST" && path === "/oauth/token") {
      refreshCalls += 1;
      if (options.refreshStatus !== undefined && options.refreshStatus !== 200) {
        return jsonResponse(
          { error: "invalid_grant", error_description: "refresh expired" },
          options.refreshStatus,
        );
      }
      return jsonResponse(issueOAuthPayload("2"));
    }
    if (method === "POST" && path === "/oauth/revoke") {
      return new Response(null, { status: 200 });
    }
    if (method === "GET" && path === "/api/v1/me") {
      return jsonResponse(
        options.profile ?? {
          id: "user-1",
          name: "企业用户",
          email: "user@example.com",
          role: "user",
          must_change_password: false,
        },
      );
    }
    if (method === "POST" && path === "/api/v1/api-keys") {
      createKeyCalls += 1;
      const scopes = Array.isArray(jsonBody.scopes)
        ? jsonBody.scopes.filter((scope): scope is string => typeof scope === "string")
        : [];
      assert.ok(
        scopes.includes("model:invoke") || scopes.includes("mcp:invoke"),
        `未知 API Key scope: ${scopes.join(",")}`,
      );
      const id = `key-${++keySequence}`;
      const created = {
        id,
        name: String(jsonBody.name ?? "Reactor Desktop"),
        key_prefix: "mk_test",
        scopes,
        expires_at: new Date(clock.value + 90 * 24 * 60 * 60_000).toISOString(),
        created_at: new Date(clock.value).toISOString(),
        api_key: `${id}-secret`,
      };
      apiKeys.set(id, created);
      return jsonResponse(created, 201);
    }
    if (method === "POST" && /^\/api\/v1\/api-keys\/[^/]+\/rotate$/.test(path)) {
      rotateCalls += 1;
      const oldId = decodeURIComponent(path.split("/")[4] ?? "");
      apiKeys.delete(oldId);
      const id = `key-${++keySequence}`;
      const rotated = {
        id,
        name: "Reactor Desktop",
        key_prefix: "mk_test",
        scopes: ["model:invoke"],
        expires_at: new Date(clock.value + 90 * 24 * 60 * 60_000).toISOString(),
        created_at: new Date(clock.value).toISOString(),
        api_key: `${id}-secret`,
      };
      apiKeys.set(id, rotated);
      return jsonResponse(rotated, 201);
    }
    if (method === "DELETE" && /^\/api\/v1\/api-keys\/[^/]+$/.test(path)) {
      apiKeys.delete(decodeURIComponent(path.split("/")[4] ?? ""));
      return new Response(null, { status: 204 });
    }
    if (method === "GET" && path === "/api/v1/models") {
      if (options.modelStatus !== undefined && options.modelStatus !== 200) {
        return jsonResponse(
          { error: { code: "unauthorized", message: "model 401" } },
          options.modelStatus,
        );
      }
      return jsonResponse(defaultCatalog(options.models));
    }
    if (method === "GET" && path === "/api/v1/desktop/policy") {
      return jsonResponse({
        policy: {
          defaultApprovalMode: "edit",
          commandBlacklist: ["rm -rf"],
          egressAllowlist: [],
          quota: { monthlyTokenLimit: 1000, alertThresholds: [80, 100] },
          productDocsUrl: null,
          allowedInterfaceModes: ["office"],
          developmentAllowed: true,
          managedMcp: { servers: [] },
          policyVersion: "policy-1",
        },
      });
    }
    if (method === "GET" && path === "/api/v1/desktop/quota/me") {
      return jsonResponse({
        period: "2026-12",
        items: [
          {
            scopeType: "org",
            scopeId: null,
            limitTokens: 1000,
            limitCost: null,
            usedTokens: 300,
            usedCost: 0,
            tokenPercent: 30,
            costPercent: null,
            alertThresholds: [80, 100],
            action: "warn",
            exceeded: false,
          },
        ],
        blocked: false,
      });
    }
    if (method === "POST" && path === "/auth/login") {
      return jsonResponse({
        accessToken: "legacy-access-1",
        refreshToken: "legacy-refresh-1",
        user: { uid: "user-1", name: "企业用户", role: "user", mustChangePassword: false },
      });
    }
    if (method === "POST" && path === "/auth/change-password") {
      return jsonResponse({ user: { uid: "user-1" } });
    }
    if (method === "POST" && path === "/auth/refresh") {
      legacyRefreshCalls += 1;
      const refreshToken =
        typeof jsonBody["refreshToken"] === "string" ? jsonBody["refreshToken"] : "";
      if (!refreshToken) {
        return jsonResponse(
          { error: { code: "invalid_request", message: "缺少 refreshToken" } },
          400,
        );
      }
      return jsonResponse({
        accessToken: legacyJwt("legacy-2", clock.value + 60 * 60_000),
        refreshToken: "refresh-legacy-2",
      });
    }
    if (method === "POST" && path === "/auth/logout") {
      legacyLogoutCalls += 1;
      return new Response(null, { status: 204 });
    }
    if (method === "GET" && path === "/api/v1/billing/account") {
      return jsonResponse({
        id: "account-1",
        user_id: "user-1",
        balance: "90",
        frozen: "0",
        available: "90",
        quota: "100",
      });
    }
    if (method === "GET" && path === "/api/v1/billing/entries") {
      return jsonResponse({ items: [], total: 0 });
    }
    if (method === "POST" && path === "/api/v1/desktop/audit/batch") {
      const events = Array.isArray(jsonBody.events) ? jsonBody.events : [];
      return jsonResponse({ accepted: events.length, duplicates: 0, rejected: [] });
    }
    return jsonResponse({ error: { code: "not_found", message: url } }, 404);
  };

  let loginOpenExternalCalls = 0;
  const service = createServerV2Service({
    credentials,
    providerSettings,
    openExternal: async () => {
      loginOpenExternalCalls += 1;
    },
    loginWithLoopback: async (input) => {
      assert.equal(typeof input.openExternal, "function");
      await input.openExternal("https://auth.test/authorize");
      return issueTokens("1");
    },
    fetchImpl,
    now: () => clock.value,
    policyFilePath: join(directory, REACTOR_DESKTOP_POLICY_FILE_NAME),
    auditOutboxPath: join(directory, "audit-outbox.jsonl"),
    bootstrapOnStart: false,
  });

  return {
    directory,
    service,
    clock,
    credentials,
    credentialsStore,
    requests,
    providers,
    apiKeys,
    counts: {
      refresh: () => refreshCalls,
      legacyRefresh: () => legacyRefreshCalls,
      legacyLogout: () => legacyLogoutCalls,
      rotate: () => rotateCalls,
      createKey: () => createKeyCalls,
      openExternal: () => loginOpenExternalCalls,
    },
  };
}

function loginInput(): ReactorServerLoginInput {
  return {
    serverUrl: SERVER_URL,
    username: "ignored-by-v2",
    password: "ignored-by-v2",
  };
}

function storedJson(store: Map<string, string>, key: string): Record<string, unknown> {
  const raw = store.get(key);
  assert.ok(raw, `missing credential ${key}`);
  return JSON.parse(raw) as Record<string, unknown>;
}

test("登录：持久化 V2 token/API Key，写哨兵 provider，并只下发 chat 模型", async (t) => {
  const harness = await createHarness();
  t.after(() => rm(harness.directory, { recursive: true, force: true }));

  const status = await harness.service.login(loginInput());
  await harness.service.refreshPolicy();

  assert.equal(status.loggedIn, true);
  assert.equal(status.user?.mustChangePassword, false);
  assert.equal(status.gatewayBaseUrl, GATEWAY_URL);
  assert.deepEqual(status.models, [
    "gpt-text@model-text",
    "gpt-chat@model-chat",
    "legacy@model-legacy",
  ]);
  assert.equal(harness.counts.createKey(), 1);
  assert.equal(harness.counts.openExternal(), 1);

  const tokens = storedJson(harness.credentialsStore, SERVER_V2_CREDENTIAL_KEYS.tokens);
  assert.equal(tokens.accessToken, "access-1");
  assert.equal(tokens.refreshToken, "refresh-1");
  assert.equal(harness.credentialsStore.has("reactor:accessToken"), false, "V2 token 不得写旧键");
  const key = storedJson(harness.credentialsStore, SERVER_V2_CREDENTIAL_KEYS.modelApiKey);
  assert.equal(key.apiKey, "key-1-secret");

  const provider = [...harness.providers.values()][0];
  assert.ok(provider);
  assert.equal(provider.config?.api?.baseUrl, GATEWAY_URL);
  assert.equal(isReactorServerManagedApiKey(provider.config?.access?.apiKey), true);
  assert.equal(
    provider.config?.access?.apiKey,
    "managed-by-reactor-server",
    "provider 只能保留哨兵，真实 key 不进配置",
  );
  assert.deepEqual(
    [...provider.modelIds],
    ["gpt-text@model-text", "gpt-chat@model-chat", "legacy@model-legacy"],
  );
});

test("refresh 单飞：并发状态读取只轮换一次，并保存新 refresh", async (t) => {
  const harness = await createHarness();
  t.after(() => rm(harness.directory, { recursive: true, force: true }));
  await harness.service.login(loginInput());
  await harness.service.refreshPolicy();

  harness.clock.value += 2 * 60 * 60_000;
  const [first, second, session] = await Promise.all([
    harness.service.getStatus(),
    harness.service.getStatus(),
    harness.service.getServerSession(),
  ]);
  assert.equal(first.loggedIn, true);
  assert.equal(second.loggedIn, true);
  assert.equal(session?.accessToken, "access-2");
  assert.equal(harness.counts.refresh(), 1, "并发 refresh 必须单飞");

  const tokens = storedJson(harness.credentialsStore, SERVER_V2_CREDENTIAL_KEYS.tokens);
  assert.equal(tokens.accessToken, "access-2");
  assert.equal(tokens.refreshToken, "refresh-2");

  await harness.service.getStatus();
  assert.equal(harness.counts.refresh(), 1, "access 有效期间不得重复 refresh");
});

test("401 不静默降级：refresh 失败后清本地会话并明确要求重新登录", async (t) => {
  const harness = await createHarness({ modelStatus: 401, refreshStatus: 401 });
  t.after(() => rm(harness.directory, { recursive: true, force: true }));
  harness.credentialsStore.set(SERVER_V2_CREDENTIAL_KEYS.serverUrl, SERVER_URL);
  harness.credentialsStore.set(
    SERVER_V2_CREDENTIAL_KEYS.tokens,
    JSON.stringify({
      accessToken: "access-seed",
      refreshToken: "refresh-seed",
      accessExpiresAt: harness.clock.value + 60 * 60_000,
      tokenType: "Bearer",
      scope: "model:invoke",
    }),
  );
  harness.credentialsStore.set(
    SERVER_V2_CREDENTIAL_KEYS.modelApiKey,
    JSON.stringify({
      id: "key-seed",
      apiKey: "key-seed-secret",
      name: "Reactor Desktop",
      scopes: ["model:invoke"],
      expiresAt: new Date(harness.clock.value + 30 * 24 * 60 * 60_000).toISOString(),
    }),
  );

  await assert.rejects(
    () => harness.service.syncModels(),
    (error: unknown) =>
      error instanceof ServerV2ReauthenticationRequiredError && /重新登录/.test(error.message),
  );

  assert.equal(harness.credentialsStore.has(SERVER_V2_CREDENTIAL_KEYS.tokens), false);
  assert.equal(harness.credentialsStore.has(SERVER_V2_CREDENTIAL_KEYS.modelApiKey), false);
  await assert.rejects(readFile(join(harness.directory, REACTOR_DESKTOP_POLICY_FILE_NAME), "utf8"));
  const status = await harness.service.getStatus();
  assert.equal(status.loggedIn, false);
  assert.match(status.lastError ?? "", /重新登录/);
  assert.equal(
    harness.requests.some((request) => request.url.includes("/auth/gateway-token")),
    false,
    "不得回退旧 gateway-token 链路",
  );
});

test("API Key：登录创建、401 后显式轮换，resolveGatewayAuth 返回现场值", async (t) => {
  const harness = await createHarness();
  t.after(() => rm(harness.directory, { recursive: true, force: true }));
  await harness.service.login(loginInput());
  assert.equal(harness.counts.createKey(), 1);
  await harness.service.refreshPolicy();

  await harness.service.rotateModelApiKey();
  assert.equal(harness.counts.rotate(), 1);
  const rotated = storedJson(harness.credentialsStore, SERVER_V2_CREDENTIAL_KEYS.modelApiKey);
  assert.equal(rotated.apiKey, "key-2-secret");

  const providerId = [...harness.providers.keys()][0];
  assert.ok(providerId);
  const auth = await harness.service.resolveGatewayAuth(providerId, "gpt-text@model-text");
  assert.deepEqual(auth, { apiKey: "key-2-secret" });
});

test("托管 MCP：按需创建 mcp:invoke Key，复用并在登出时撤销", async (t) => {
  const harness = await createHarness();
  t.after(() =>
    rm(harness.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }),
  );
  await harness.service.login(loginInput());

  const first = await harness.service.getManagedMcpConnection();
  assert.deepEqual(first, {
    serverUrl: SERVER_URL,
    apiKey: "key-2-secret",
  });
  const keys = [...harness.apiKeys.values()];
  assert.ok(keys.some((key) => (key.scopes as string[]).includes("mcp:invoke")));
  const stored = storedJson(harness.credentialsStore, SERVER_V2_CREDENTIAL_KEYS.mcpApiKey);
  assert.equal(stored.apiKey, "key-2-secret");

  const second = await harness.service.getManagedMcpConnection();
  assert.deepEqual(second, first);
  assert.equal(harness.counts.createKey(), 2, "复用未过期 MCP Key，不应重复创建");

  await harness.service.logout();
  assert.equal(harness.credentialsStore.has(SERVER_V2_CREDENTIAL_KEYS.mcpApiKey), false);
  assert.equal(
    harness.requests.filter(
      (request) => request.method === "DELETE" && request.url.includes("/api/v1/api-keys/key-2"),
    ).length,
    1,
  );
});

test("模型目录：text/chat/无 kind 进入 provider，embedding/image 被过滤", async (t) => {
  const harness = await createHarness({
    models: [
      { id: "m-text", model: "text@m-text", display_name: "Text", kind: "text" },
      { id: "m-chat", model: "chat@m-chat", display_name: "Chat", kind: "chat" },
      { id: "m-empty", model: "empty@m-empty", display_name: "Empty", kind: "" },
      {
        id: "m-embedding",
        model: "emb@m-embedding",
        display_name: "Embedding",
        kind: "embedding",
        protocol: "openai_embeddings",
        embedding_config: { dimension: 1536 },
      },
      {
        id: "m-rerank",
        model: "rerank@m-rerank",
        display_name: "Rerank",
        kind: "rerank",
        protocol: "cohere_rerank",
      },
    ],
  });
  t.after(() => rm(harness.directory, { recursive: true, force: true }));

  await harness.service.login(loginInput());
  await harness.service.refreshPolicy();
  const models = await harness.service.syncModels();
  assert.deepEqual(models, ["text@m-text", "chat@m-chat", "empty@m-empty"]);
  const provider = [...harness.providers.values()][0];
  assert.ok(provider);
  assert.deepEqual([...provider.modelIds], models);
  // 知识库目录收 text（映射成 chat）/chat/embedding/rerank：库设置的「解析摘要模型」
  // 从这里选，只收 embedding/rerank 会让该下拉框永远显示「未配置」。
  // 空 kind 只进 provider（`isChatKind` 视为 chat），不进知识库目录——知识库需要
  // 明确的模型类型才能分到 embedding/rerank/chat 三段。
  assert.deepEqual(
    storedJson(harness.credentialsStore, SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY),
    {
      version: 1,
      gatewayBaseUrl: GATEWAY_URL,
      models: [
        { id: "text@m-text", model: "text@m-text", displayName: "Text", kind: "chat" },
        { id: "chat@m-chat", model: "chat@m-chat", displayName: "Chat", kind: "chat" },
        {
          id: "emb@m-embedding",
          model: "emb@m-embedding",
          displayName: "Embedding",
          kind: "embedding",
          dimension: 1536,
        },
        {
          id: "rerank@m-rerank",
          model: "rerank@m-rerank",
          displayName: "Rerank",
          kind: "rerank",
        },
      ],
    },
  );
  assert.deepEqual(await loadServerV2KnowledgeModelConfig(harness.credentials), {
    baseUrl: GATEWAY_URL,
    apiKey: "key-1-secret",
    embeddingModels: [
      {
        id: "emb@m-embedding",
        model: "emb@m-embedding",
        displayName: "Embedding",
        kind: "embedding",
        dimension: 1536,
      },
    ],
    rerankModels: [
      {
        id: "rerank@m-rerank",
        model: "rerank@m-rerank",
        displayName: "Rerank",
        kind: "rerank",
      },
    ],
    chatModels: [
      { id: "text@m-text", model: "text@m-text", displayName: "Text", kind: "chat" },
      { id: "chat@m-chat", model: "chat@m-chat", displayName: "Chat", kind: "chat" },
    ],
  });
});

test("模型目录：按上游协议拆分企业 provider，并解析每个模型的 provider", async (t) => {
  const harness = await createHarness({
    models: [
      {
        id: "m-chat",
        model: "chat@m-chat",
        display_name: "Chat",
        kind: "text",
        protocol: "openai_chat_completions",
      },
      {
        id: "m-responses",
        model: "responses@m-responses",
        display_name: "Responses",
        kind: "text",
        protocol: "openai_responses",
      },
      {
        id: "m-anthropic",
        model: "anthropic@m-anthropic",
        display_name: "Anthropic",
        kind: "text",
        protocol: "anthropic",
      },
    ],
  });
  t.after(() => rm(harness.directory, { recursive: true, force: true }));

  await harness.service.login(loginInput());
  await harness.service.refreshPolicy();
  await harness.service.syncModels();

  const providers = [...harness.providers.values()];
  const byType = new Map(
    providers.map((provider) => [
      (provider.config?.api as { type?: string } | undefined)?.type,
      provider,
    ]),
  );
  assert.deepEqual([...(byType.get("openai-chat-completions")?.modelIds ?? [])], ["chat@m-chat"]);
  assert.deepEqual(
    [...(byType.get("openai-responses")?.modelIds ?? [])],
    ["responses@m-responses"],
  );
  assert.deepEqual(
    [...(byType.get("anthropic-messages")?.modelIds ?? [])],
    ["anthropic@m-anthropic"],
  );
  assert.equal(
    await harness.service.getProviderForModel("responses@m-responses"),
    byType.get("openai-responses")?.providerId,
  );
  assert.equal(
    await harness.service.getProviderForModel("anthropic@m-anthropic"),
    byType.get("anthropic-messages")?.providerId,
  );
});

test("登出：撤销 refresh/API Key、清模型清单与策略，保留 provider 锚点", async (t) => {
  const harness = await createHarness();
  t.after(() => rm(harness.directory, { recursive: true, force: true }));
  await harness.service.login(loginInput());
  await harness.service.refreshPolicy();

  await harness.service.logout();

  assert.equal(harness.credentialsStore.has(SERVER_V2_CREDENTIAL_KEYS.tokens), false);
  assert.equal(harness.credentialsStore.has(SERVER_V2_CREDENTIAL_KEYS.user), false);
  assert.equal(harness.credentialsStore.has(SERVER_V2_CREDENTIAL_KEYS.modelApiKey), false);
  assert.equal(harness.credentialsStore.has(SERVER_V2_KNOWLEDGE_MODELS_CREDENTIAL_KEY), false);
  assert.ok(
    harness.requests.some(
      (request) => request.method === "POST" && request.url.endsWith("/oauth/revoke"),
    ),
  );
  assert.ok(
    harness.requests.some(
      (request) => request.method === "DELETE" && request.url.includes("/api/v1/api-keys/"),
    ),
  );
  const provider = [...harness.providers.values()][0];
  assert.ok(provider, "provider 条目保留供下次登录复用");
  assert.deepEqual([...provider.modelIds], []);
  await assert.rejects(readFile(join(harness.directory, REACTOR_DESKTOP_POLICY_FILE_NAME), "utf8"));
  const status = await harness.service.getStatus();
  assert.equal(status.loggedIn, false);
  assert.deepEqual(status.models, []);
  assert.equal(await harness.service.getManagedMcpRelayAuth(), null);
});

test("mustChangePassword：保留会话交给强制改密弹窗，不创建模型 Key/目录", async (t) => {
  const harness = await createHarness({
    profile: {
      id: "user-must-change",
      name: "首次登录",
      email: "first@example.com",
      role: "user",
      must_change_password: true,
    },
  });
  t.after(() => rm(harness.directory, { recursive: true, force: true }));

  // 登录**不抛错**：抛错会被登录页当失败处理，用户永远进不到强制改密弹窗。
  // 正确行为是返回「已登录 + mustChangePassword」，由 Root 的门禁拦住工作区。
  const status = await harness.service.login(loginInput());
  assert.equal(status.loggedIn, true);
  assert.equal(status.user?.mustChangePassword, true);
  assert.equal(harness.counts.createKey(), 0);
  // 走的是浏览器授权登录，打开授权页是正常流程（1 次），不能因此判失败。
  assert.equal(harness.counts.openExternal(), 1);
  assert.equal(
    harness.requests.some((request) => request.url.includes("/api/v1/models")),
    false,
  );
  assert.equal(harness.credentialsStore.has(SERVER_V2_CREDENTIAL_KEYS.modelApiKey), false);
  // 会话必须保留：Root 的强制改密门禁读 status.loggedIn + user.mustChangePassword。
  assert.equal(harness.credentialsStore.has(SERVER_V2_CREDENTIAL_KEYS.tokens), true);

  // 改密：本用例走的是浏览器授权（OAuth）登录，没有本地密码。服务端桩没有
  // /api/v1/me/password（404）时只能引导用户去服务端网页改密，不能静默失败。
  await assert.rejects(
    () => harness.service.changePassword("old-password", "new-password"),
    (error: unknown) => error instanceof ServerV2UnsupportedError,
  );
});

test("密码登录：loginWithPassword 走 /auth/login 并在状态里如实标记 password", async (t) => {
  const harness = await createHarness();
  t.after(() => cleanupDirectory(harness.directory));

  const status = await harness.service.loginWithPassword?.({
    serverUrl: SERVER_URL,
    username: "user-1",
    password: "legacy-access-1",
  });
  assert.ok(status, "密码登录应返回登录态");
  assert.equal(status.loggedIn, true);
  assert.equal(status.loginMode, "password");
  assert.equal(harness.credentialsStore.get(SERVER_V2_CREDENTIAL_KEYS.passwordUsername), "user-1");
  assert.equal(
    harness.requests.some((request) => request.url.endsWith("/auth/login")),
    true,
  );
  // OAuth 回调没有被触发：两条登录链路不能混用。
  assert.equal(harness.counts.openExternal(), 0);
});

test("密码会话：过期后走 /auth/refresh 而不是 /oauth/token", async (t) => {
  const harness = await createHarness();
  t.after(() => cleanupDirectory(harness.directory));

  await harness.service.loginWithPassword?.({
    serverUrl: SERVER_URL,
    username: "user-1",
    password: "legacy-access-1",
  });
  // 密码登录签发的 access token 也是 JWT，过期时间同样由 exp 决定。
  assert.equal(harness.counts.legacyRefresh(), 0);

  harness.clock.value += 2 * 60 * 60_000;
  const status = await harness.service.getStatus();
  assert.equal(status.loggedIn, true);
  assert.equal(harness.counts.legacyRefresh(), 1);
  assert.equal(harness.counts.refresh(), 0, "密码会话不得去打 OAuth 刷新端点");

  const tokens = storedJson(harness.credentialsStore, SERVER_V2_CREDENTIAL_KEYS.tokens);
  assert.equal(tokens.refreshToken, "refresh-legacy-2");
  assert.equal(status.loginMode, "password");
});

test("密码会话：登出走 /auth/logout 并按 access token 吊销", async (t) => {
  const harness = await createHarness();
  t.after(() => cleanupDirectory(harness.directory));

  await harness.service.loginWithPassword?.({
    serverUrl: SERVER_URL,
    username: "user-1",
    password: "legacy-access-1",
  });
  const session = storedJson(harness.credentialsStore, SERVER_V2_CREDENTIAL_KEYS.tokens);
  await harness.service.logout();

  assert.equal(harness.counts.legacyLogout(), 1);
  assert.equal(
    harness.requests.some((request) => request.url.endsWith("/oauth/revoke")),
    false,
    "密码会话的 refresh token 不在 OAuth 家族里，撤销必然静默失败",
  );
  const logoutRequest = harness.requests.find((request) =>
    request.url.endsWith("/auth/logout"),
  );
  assert.ok(logoutRequest, "必须真的调用旧 Web 契约的登出");
  // 旧 Web 契约按 access token 吊销 grant；传 refresh token 会吊销不到任何东西。
  assert.equal(logoutRequest.authorization, `Bearer ${String(session.accessToken)}`);
  assert.equal(harness.credentialsStore.has(SERVER_V2_CREDENTIAL_KEYS.tokens), false);
});

test("登录形态：未记录时默认密码表单，已记录 oauth 保持浏览器授权", async (t) => {
  const harness = await createHarness();
  t.after(() => cleanupDirectory(harness.directory));

  const fresh = await harness.service.getStatus();
  assert.equal(fresh.loginMode, "password", "首次登录应默认账号密码表单");

  await harness.service.login(loginInput());
  const afterOauth = await harness.service.getStatus();
  assert.equal(afterOauth.loginMode, "oauth", "浏览器授权登录后不得被改回密码形态");
});

/** Windows 上 fire-and-forget 的策略写入会与清理竞争，有限重试即可，不改业务代码。 */
async function cleanupDirectory(directory: string): Promise<void> {
  // ENOTEMPTY：目录里还有并发写入；EBUSY/EPERM：句柄尚未释放。都只是清理时序问题。
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const retryable = code === "ENOTEMPTY" || code === "EBUSY" || code === "EPERM";
      if (!retryable || attempt === 4) return;
      // 真实等待是必要的：Windows 释放目录句柄需要时间，这不是可虚拟的定时器断言。
      await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
}

test("改密：密码会话走 /auth/change-password 并用新密码自动重登", async (t) => {
  const harness = await createHarness();
  t.after(() => cleanupDirectory(harness.directory));

  await harness.service.loginWithPassword?.({
    serverUrl: SERVER_URL,
    username: "user-1",
    password: "old-password",
  });
  const status = await harness.service.changePassword("old-password", "new-password");
  assert.equal(status.loggedIn, true);
  assert.equal(status.loginMode, "password");
  assert.equal(status.user?.mustChangePassword, false);
  assert.equal(
    harness.requests.filter((request) => request.url.endsWith("/auth/change-password")).length,
    1,
  );
  assert.equal(
    harness.requests.filter((request) => request.url.endsWith("/auth/login")).length,
    2,
    "服务端吊销会话后必须自动重登一次",
  );
});

test("我的额度：getUsageOverview 暴露服务端下发的同源 used/limit", async (t) => {
  const harness = await createHarness();
  t.after(() => cleanupDirectory(harness.directory));

  await harness.service.login(loginInput());
  const overview = await harness.service.getUsageOverview();
  assert.equal(overview.myQuota?.period, "2026-12");
  assert.equal(overview.myQuota?.items.length, 1);
  assert.equal(overview.myQuota?.items[0]?.scopeType, "org");
  assert.equal(overview.myQuota?.items[0]?.limitTokens, 1000);
  assert.equal(overview.myQuota?.items[0]?.usedTokens, 300);
  assert.equal(overview.myQuota?.items[0]?.tokenPercent, 30);
  assert.equal(
    harness.requests.some((request) => request.url.endsWith("/api/v1/desktop/quota/me")),
    true,
  );
});

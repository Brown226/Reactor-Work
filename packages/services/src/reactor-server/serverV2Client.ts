/**
 * Server-V2 Agent API 的浏览器安全客户端。
 *
 * 这里只放 fetch/类型，不引入 node:*；OAuth 回环服务器在 serverV2Auth.ts，
 * 只能由 host 侧（node.ts）使用。
 */
import type { ReactorMyQuota } from "./reactorServerP4Endpoints.js";

export interface ServerV2Tokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly tokenType: string;
  readonly expiresIn: number;
  readonly scope: string;
  readonly grantId?: string;
}

export interface ServerV2User {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: string;
  readonly avatar_url?: string;
  readonly must_change_password?: boolean;
  /** 账号名（users.login_name）；老服务端不下发，缺失时 UI 回落到 name。 */
  readonly login_name?: string;
  /** 是否具备本地密码（LDAP/SSO 账号为 false）；老服务端不下发。 */
  readonly has_password?: boolean;
  /** V2 分组（对应旧服务端「部门」）；仅 /api/v1/me 下发，缺失表示无分组。 */
  readonly groups?: readonly { id: string; name: string; is_supervisor?: boolean }[];
}

export interface ServerV2Model {
  readonly id: string;
  readonly model: string;
  readonly display_name: string;
  readonly protocol: string;
  readonly kind: string;
  readonly embedding_config?: { readonly dimension?: number };
  readonly context_window_tokens?: number;
  readonly max_output_tokens?: number;
  readonly supports_vision?: boolean;
  readonly supports_reasoning?: boolean;
  readonly tags?: readonly { id: string; name: string }[];
  // Reactor：直连模式——服务端对开启 direct_enabled 的会话模型下发自身上游地址与解密密钥，
  // 桌面端按用户自己的出口 IP 直连上游（不经网关）。
  readonly direct_base_url?: string;
  readonly direct_api_key?: string;
  readonly provider_name?: string;
}

export interface ServerV2ModelCatalog {
  readonly models: readonly ServerV2Model[];
  readonly total_count: number;
  readonly page: number;
  readonly page_size: number;
  readonly model_gateway?: { base_url?: string; authentication?: string };
}

// 对齐旧桌面契约 ReactorUsageSummaryRow（reactorServerP4Endpoints.ts）；
// 服务端 reactor/usagesummary 按同一形状聚合 model_calls。
export interface ServerV2UsageSummaryRow {
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly totalTokens: number;
  readonly cost: number;
}

export interface ServerV2UsageSummary {
  readonly groupBy: string;
  readonly from: string;
  readonly to: string;
  readonly rows: readonly ServerV2UsageSummaryRow[];
  readonly totals: ServerV2UsageSummaryRow;
}

export interface ServerV2ResolvedResources {
  readonly available: boolean;
  readonly prompt?: string;
  readonly rules: readonly Record<string, unknown>[];
  readonly skills: readonly Record<string, unknown>[];
  readonly connectors: readonly Record<string, unknown>[];
  readonly issues?: readonly Record<string, unknown>[];
  readonly version?: string;
}

export interface ServerV2ApiKey {
  readonly id: string;
  readonly name: string;
  readonly key_prefix: string;
  readonly scopes: readonly string[];
  readonly expires_at: string;
  readonly created_at: string;
  readonly revoked_at?: string;
}

export interface ServerV2CreatedApiKey extends ServerV2ApiKey {
  readonly api_key: string;
}

export interface ServerV2BillingAccount {
  readonly id: string;
  readonly user_id: string;
  readonly group_id?: string | null;
  readonly balance: string;
  readonly frozen: string;
  readonly available: string;
  readonly quota: string;
  readonly period_start_at?: string;
  readonly period_end_at?: string;
}

export interface ServerV2BillingEntry {
  readonly id: string;
  readonly entry_type: string;
  readonly category: string;
  readonly item_name?: string;
  readonly credit_delta: string;
  readonly balance_after: string;
  readonly occurred_at: string;
}

export interface ServerV2CreditRequest {
  readonly id: string;
  readonly user_id: string;
  readonly user_name: string;
  readonly user_email: string;
  readonly amount: string;
  readonly reason: string;
  readonly status: "pending" | "approved" | "rejected";
  readonly requested_at: string;
  readonly reviewed_at?: string | null;
  readonly review_note?: string | null;
}

export interface ServerV2DesktopPolicy {
  readonly defaultApprovalMode: string;
  readonly commandBlacklist: readonly string[];
  readonly egressAllowlist: readonly string[];
  readonly quota: {
    readonly monthlyTokenLimit: number | null;
    readonly alertThresholds: readonly number[];
  };
  readonly productDocsUrl: string | null;
  readonly allowedInterfaceModes: readonly string[];
  /** 当前账号是否具备开发能力（终端、代码、网络与部署）；缺省 false（老服务端/未配置 = 办公账号）。 */
  readonly developmentAllowed?: boolean;
  /** 当前用户是否被允许使用电脑控制；缺省 false（老服务端/未配置 = 禁止）。 */
  readonly computerUseAllowed?: boolean;
  /** 当前用户是否被允许使用浏览器控制；缺省 false（老服务端/未配置 = 禁止）。 */
  readonly browserUseAllowed?: boolean;
  /** 当前用户不可用的插件 id 列表；缺省空 = 不限制。 */
  readonly blockedPlugins?: readonly string[];
  readonly managedMcp?: { readonly servers: readonly Record<string, unknown>[] };
  readonly policyVersion?: string;
}

export interface ServerV2EffectivePermissions {
  readonly generatedAt: string;
  readonly catalogVersion: string;
  readonly user: {
    readonly id: string;
    readonly role: string;
    readonly legacyRole: string;
    readonly scope: string;
    readonly roleSource: string;
    readonly supervisedGroupCount: number;
  };
  readonly permissions: readonly string[];
}

export interface ServerV2AnalyticsAskInput {
  readonly question: string;
  readonly dataSourceId?: string;
  readonly datasetId?: string;
  readonly modelId?: string;
  readonly sessionId?: string;
}

export interface ServerV2AnalyticsColumn {
  readonly name: string;
  readonly type: string;
}

export interface ServerV2AnalyticsAskResult {
  readonly queryId: string;
  readonly columns: ServerV2AnalyticsColumn[];
  readonly rows: unknown[][];
  readonly truncated: boolean;
  readonly elapsedMs: number;
  readonly sql: string;
  readonly plan?: unknown;
  readonly card: unknown;
  readonly question: string;
  readonly dataset: { readonly id: string; readonly label: string; readonly table: string };
}

export interface ServerV2MutationResult {
  readonly ok: boolean;
  readonly state?: Record<string, unknown>;
}

/** 服务端下发的运营公告；`dedupeKey` 带版本信息，内容更新后 key 会变。 */
export interface ServerV2ActiveNotice {
  readonly id: number;
  readonly dedupeKey: string;
  readonly titleZh: string;
  readonly titleEn: string | null;
  readonly bodyZh: string;
  readonly bodyEn: string | null;
  readonly level: "info" | "warning" | "critical";
  readonly display: "banner" | "dialog";
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly updatedAt: string;
}

export interface ServerV2ActiveNoticeList {
  readonly notices: readonly ServerV2ActiveNotice[];
  readonly revision: string;
}

export class ServerV2ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly details: unknown;

  constructor(status: number, message: string, code: string | null, details?: unknown) {
    super(message);
    this.name = "ServerV2ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ServerV2ClientOptions {
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
}

export interface ServerV2RequestOptions {
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly body?: unknown;
  readonly accessToken?: string;
  readonly headers?: Record<string, string>;
}

function normalizeBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Server-V2 地址不能为空");
  return trimmed;
}

function errorMessage(
  payload: unknown,
  fallback: string,
): { message: string; code: string | null } {
  if (typeof payload !== "object" || payload === null) return { message: fallback, code: null };
  const record = payload as Record<string, unknown>;
  const nested =
    typeof record.error === "object" && record.error !== null
      ? (record.error as Record<string, unknown>)
      : null;
  const message =
    (nested && typeof nested.message === "string" && nested.message) ||
    (typeof record.error_description === "string" && record.error_description) ||
    (typeof record.message === "string" && record.message) ||
    fallback;
  const code =
    (nested && typeof nested.code === "string" && nested.code) ||
    (typeof record.error === "string" && record.error) ||
    null;
  return { message, code };
}

export function createServerV2Client(options: ServerV2ClientOptions) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? fetch;

  async function request<T>(path: string, init: ServerV2RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { ...init.headers };
    if (init.accessToken) headers.authorization = `Bearer ${init.accessToken}`;
    let body: string | undefined;
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(init.body);
    }
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(body !== undefined ? { body } : {}),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const parsed = errorMessage(payload, `HTTP ${response.status}`);
      throw new ServerV2ApiError(response.status, parsed.message, parsed.code, payload);
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  async function download(path: string, accessToken: string): Promise<Response> {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const parsed = errorMessage(payload, `HTTP ${response.status}`);
      throw new ServerV2ApiError(response.status, parsed.message, parsed.code, payload);
    }
    return response;
  }

  return {
    baseUrl,

    profile: (accessToken: string) => request<ServerV2User>("/api/v1/me", { accessToken }),

    /** 自改昵称/邮箱；服务端只接受这两个字段，身份与令牌不变。 */
    updateProfile: (accessToken: string, input: { name?: string; email?: string }) =>
      request<{ user: ServerV2User }>("/api/v1/me", {
        method: "PATCH",
        accessToken,
        body: input,
      }),

    myPermissions: (accessToken: string) =>
      request<ServerV2EffectivePermissions>("/api/v1/me/permissions", {
        accessToken,
      }),

    /**
     * 当前用户还没读过（或内容已更新）的公告。
     * 必须带令牌：已阅状态按人记录，匿名请求回答不了“这个人读过没有”。
     */
    activeNotices: (accessToken: string, platform?: "desktop" | "web") => {
      const suffix = platform ? `?platform=${platform}` : "";
      return request<ServerV2ActiveNoticeList>(`/api/v1/notices/active${suffix}`, {
        accessToken,
      });
    },

    /** 标记公告已阅；服务端幂等，重复调用只刷新读取时间。 */
    markNoticeRead: (accessToken: string, id: number) =>
      request<{ read: boolean; noticeId: number }>(
        `/api/v1/notices/${encodeURIComponent(String(id))}/read`,
        { method: "POST", accessToken },
      ),

    /**
     * 公开的 critical 旁路：登录态不可用时也要能看到“服务正在故障”。
     * 只返回 critical，且不含任何用户维度。
     */
    criticalNotices: (platform?: "desktop" | "web") => {
      const suffix = platform ? `?platform=${platform}` : "";
      return request<ServerV2ActiveNoticeList>(`/api/v1/notices/critical${suffix}`);
    },

    models: (accessToken: string, query: { page?: number; pageSize?: number } = {}) => {
      const params = new URLSearchParams();
      if (query.page) params.set("page", String(query.page));
      if (query.pageSize) params.set("page_size", String(query.pageSize));
      const suffix = params.size > 0 ? `?${params}` : "";
      return request<ServerV2ModelCatalog>(`/api/v1/models${suffix}`, { accessToken });
    },

    rules: (accessToken: string) =>
      request<{ version?: string; rules: readonly Record<string, unknown>[] }>(
        "/api/v1/rules",
        { accessToken },
      ),

    resolveResources: (accessToken: string, input: Record<string, unknown> = {}) =>
      request<ServerV2ResolvedResources>("/api/v1/resources/resolve", {
        method: "POST",
        accessToken,
        body: input,
      }),

    skills: (accessToken: string, query: { page?: number; pageSize?: number } = {}) => {
      const params = new URLSearchParams();
      if (query.page) params.set("page", String(query.page));
      if (query.pageSize) params.set("page_size", String(query.pageSize));
      const suffix = params.size > 0 ? `?${params}` : "";
      return request<Record<string, unknown>>(`/api/v1/skills${suffix}`, { accessToken });
    },

    skillCatalog: (
      accessToken: string,
      query: { page?: number; pageSize?: number; search?: string } = {},
    ) => {
      const params = new URLSearchParams();
      if (query.page) params.set("page", String(query.page));
      if (query.pageSize) params.set("page_size", String(query.pageSize));
      if (query.search) params.set("search", query.search);
      const suffix = params.size > 0 ? `?${params}` : "";
      return request<{ items: readonly Record<string, unknown>[]; total: number }>(
        `/api/v1/skills/catalog${suffix}`,
        { accessToken },
      );
    },

    experts: (accessToken: string) =>
      request<Record<string, unknown>>("/api/v1/experts", { accessToken }),

    expertCatalog: (
      accessToken: string,
      query: { page?: number; pageSize?: number; search?: string } = {},
    ) => {
      const params = new URLSearchParams();
      if (query.page) params.set("page", String(query.page));
      if (query.pageSize) params.set("page_size", String(query.pageSize));
      if (query.search) params.set("search", query.search);
      const suffix = params.size > 0 ? `?${params}` : "";
      return request<{ items: readonly Record<string, unknown>[]; total: number }>(
        `/api/v1/experts/catalog${suffix}`,
        { accessToken },
      );
    },

    expertManifest: (accessToken: string, id: string) =>
      request<Record<string, unknown>>(`/api/v1/experts/${encodeURIComponent(id)}/manifest`, {
        accessToken,
      }),

    skillState: (accessToken: string) =>
      request<{ items: readonly Record<string, unknown>[]; total: number }>(
        "/api/v1/skills/state",
        {
          accessToken,
        },
      ),

    expertState: (accessToken: string) =>
      request<{ items: readonly Record<string, unknown>[]; total: number }>(
        "/api/v1/experts/state",
        {
          accessToken,
        },
      ),

    installedSkills: (accessToken: string) =>
      request<{ items: readonly Record<string, unknown>[]; total: number }>(
        "/api/v1/skills/installed",
        { accessToken },
      ),

    featuredSkills: (accessToken: string) =>
      request<{ items: readonly Record<string, unknown>[]; total: number }>(
        "/api/v1/skills/featured",
        { accessToken },
      ),

    installedExperts: (accessToken: string) =>
      request<{ items: readonly Record<string, unknown>[]; total: number }>(
        "/api/v1/experts/installed",
        { accessToken },
      ),

    featuredExperts: (accessToken: string) =>
      request<{ items: readonly Record<string, unknown>[]; total: number }>(
        "/api/v1/experts/featured",
        { accessToken },
      ),

    /**
     * 本机工程软件连接器目录（transport=local）。
     *
     * 只下发「有哪些软件、怎么发现安装、走什么接口」；MCP 执行体仍在客户端本机，
     * 服务端不代理。见 Server-V2 internal/mcp/engineering.go。
     */
    engineeringConnectors: (accessToken: string) =>
      request<{ revision?: string; connectors?: readonly Record<string, unknown>[] }>(
        "/api/v1/engineering/connectors",
        { accessToken },
      ),

    installSkill: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/skills/${encodeURIComponent(id)}/install`, {
        method: "POST",
        accessToken,
      }),

    uninstallSkill: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/skills/${encodeURIComponent(id)}/install`, {
        method: "DELETE",
        accessToken,
      }),

    favoriteSkill: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/skills/${encodeURIComponent(id)}/favorite`, {
        method: "PUT",
        accessToken,
      }),

    unfavoriteSkill: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/skills/${encodeURIComponent(id)}/favorite`, {
        method: "DELETE",
        accessToken,
      }),

    enableSkill: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/skills/${encodeURIComponent(id)}/enabled`, {
        method: "PUT",
        accessToken,
      }),

    disableSkill: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/skills/${encodeURIComponent(id)}/enabled`, {
        method: "DELETE",
        accessToken,
      }),

    useSkill: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/skills/${encodeURIComponent(id)}/use`, {
        method: "POST",
        accessToken,
      }),

    installExpert: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/experts/${encodeURIComponent(id)}/install`, {
        method: "POST",
        accessToken,
      }),

    uninstallExpert: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/experts/${encodeURIComponent(id)}/install`, {
        method: "DELETE",
        accessToken,
      }),

    enableExpert: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/experts/${encodeURIComponent(id)}/enabled`, {
        method: "PUT",
        accessToken,
        body: { enabled: true },
      }),

    disableExpert: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/experts/${encodeURIComponent(id)}/enabled`, {
        method: "DELETE",
        accessToken,
      }),

    favoriteExpert: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/experts/${encodeURIComponent(id)}/favorite`, {
        method: "PUT",
        accessToken,
      }),

    unfavoriteExpert: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/experts/${encodeURIComponent(id)}/favorite`, {
        method: "DELETE",
        accessToken,
      }),

    useExpert: (accessToken: string, id: string) =>
      request<ServerV2MutationResult>(`/api/v1/experts/${encodeURIComponent(id)}/use`, {
        method: "POST",
        accessToken,
      }),

    billingAccount: (accessToken: string) =>
      request<ServerV2BillingAccount>("/api/v1/billing/account", { accessToken }),

    billingEntries: (accessToken: string, query: { page?: number; pageSize?: number } = {}) => {
      const params = new URLSearchParams();
      if (query.page) params.set("page", String(query.page));
      if (query.pageSize) params.set("page_size", String(query.pageSize));
      const suffix = params.size > 0 ? `?${params}` : "";
      return request<{ items: readonly ServerV2BillingEntry[]; total: number }>(
        `/api/v1/billing/entries${suffix}`,
        { accessToken },
      );
    },

    billingCreditRequests: (accessToken: string) =>
      request<{ items: readonly ServerV2CreditRequest[]; total: number }>(
        "/api/v1/billing/credit-requests",
        { accessToken },
      ),

    submitBillingCreditRequest: (accessToken: string, body: { amount: string; reason: string }) =>
      request<ServerV2CreditRequest>("/api/v1/billing/credit-requests", {
        method: "POST",
        body,
        accessToken,
      }),

    billingAlerts: (accessToken: string) =>
      request<{ items: readonly Record<string, unknown>[]; total: number }>(
        "/api/v1/billing/alerts",
        {
          accessToken,
        },
      ),

    // 月度 token 聚合（服务端权威口径，替代旧 /desktop/usage/summary）。
    usageSummary: (
      accessToken: string,
      query: { groupBy?: string; from?: string; to?: string } = {},
    ) => {
      const params = new URLSearchParams();
      if (query.groupBy) params.set("groupBy", query.groupBy);
      if (query.from) params.set("from", query.from);
      if (query.to) params.set("to", query.to);
      const suffix = params.size > 0 ? `?${params}` : "";
      return request<ServerV2UsageSummary>(`/api/v1/desktop/usage/summary${suffix}`, {
        accessToken,
      });
    },

    // 与旧服务端 /desktop/quota/me 同形状：分子（token 用量）与分母（桌面策略的
    // monthlyTokenLimit）由服务端同源给出，端侧不参与换算。
    myQuota: (accessToken: string) =>
      request<ReactorMyQuota>("/api/v1/desktop/quota/me", { accessToken }),

    // 旧 Web 兼容端点：Bearer 令牌即可改密（无需浏览器会话 + CSRF）。
    // 注意服务端会吊销全部会话/令牌，调用方必须随后重新登录。
    changePasswordWithToken: (accessToken: string, oldPassword: string, newPassword: string) =>
      request<{ user: Record<string, unknown> }>("/auth/change-password", {
        method: "POST",
        accessToken,
        body: { oldPassword, newPassword },
      }),

    /** V2 原生改密：任意 Bearer 会话（含 OAuth）可用，成功后服务端吊销全部令牌。 */
    changePassword: (accessToken: string, oldPassword: string, newPassword: string) =>
      request<{ user: Record<string, unknown> }>("/api/v1/me/password", {
        method: "POST",
        accessToken,
        body: { oldPassword, newPassword },
      }),

    desktopPolicy: (accessToken: string) =>
      request<{ policy: ServerV2DesktopPolicy }>("/api/v1/desktop/policy", { accessToken }),

    // 智能问数 Agent 接口：Server-V2 实际挂载在 /api/v1，响应含 GenUI card。
    analyticsAsk: (accessToken: string, input: ServerV2AnalyticsAskInput) =>
      request<ServerV2AnalyticsAskResult>("/api/v1/analytics/ask", {
        method: "POST",
        accessToken,
        body: input,
      }),

    desktopAuditBatch: (
      accessToken: string,
      input: { batchId?: string; events: readonly Record<string, unknown>[] },
    ) =>
      request<Record<string, unknown>>("/api/v1/desktop/audit/batch", {
        method: "POST",
        accessToken,
        body: {
          events: [...input.events],
          ...(input.batchId ? { batchId: input.batchId } : {}),
        },
      }),

    /** 会话元数据快照（Server-V2 会话上报）。 */
    sessionUpsert: (
      accessToken: string,
      sessionId: string,
      machineId: string,
      body: Record<string, unknown>,
    ) =>
      request<{ state_seq: number; acked_turn: number; server_time: string }>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
        {
          method: "PUT",
          accessToken,
          headers: { "X-MAI-Machine-ID": machineId },
          body,
        },
      ),

    /** 批量追加已完成的轮次事实。 */
    sessionTurns: (
      accessToken: string,
      sessionId: string,
      machineId: string,
      afterTurn: number,
      body: Record<string, unknown>,
    ) =>
      request<{
        acked_turn: number;
        accepted: number;
        duplicates: number;
        snapshots_acked: readonly string[];
      }>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/turns?after_turn=${encodeURIComponent(String(afterTurn))}`,
        {
          method: "POST",
          accessToken,
          headers: { "X-MAI-Machine-ID": machineId },
          body,
        },
      ),

    createApiKey: (
      accessToken: string,
      input: { name: string; scopes: readonly string[]; expiresInDays?: number },
    ) =>
      request<ServerV2CreatedApiKey>("/api/v1/api-keys", {
        method: "POST",
        accessToken,
        body: {
          name: input.name,
          scopes: [...input.scopes],
          ...(input.expiresInDays ? { expires_in_days: input.expiresInDays } : {}),
        },
      }),

    rotateApiKey: (accessToken: string, keyId: string) =>
      request<ServerV2CreatedApiKey>(`/api/v1/api-keys/${encodeURIComponent(keyId)}/rotate`, {
        method: "POST",
        accessToken,
      }),

    revokeApiKey: (accessToken: string, keyId: string) =>
      request<void>(`/api/v1/api-keys/${encodeURIComponent(keyId)}`, {
        method: "DELETE",
        accessToken,
      }),

    feedback: (
      accessToken: string,
      input: {
        category: "bug" | "feature" | "experience" | "other";
        content: string;
        platform: "desktop" | "mobile" | "web" | "other";
        clientVersion?: string;
      },
    ) =>
      request<Record<string, unknown>>("/api/v1/feedback", {
        method: "POST",
        accessToken,
        body: {
          category: input.category,
          content: input.content,
          platform: input.platform,
          ...(input.clientVersion ? { client_version: input.clientVersion } : {}),
        },
      }),

    feedbackMessages: (accessToken: string, feedbackId: string) =>
      request<{ messages: readonly Record<string, unknown>[]; total: number }>(
        `/api/v1/feedback/${encodeURIComponent(feedbackId)}/messages`,
        { accessToken },
      ),

    sendFeedbackMessage: (accessToken: string, feedbackId: string, body: string) =>
      request<Record<string, unknown>>(
        `/api/v1/feedback/${encodeURIComponent(feedbackId)}/messages`,
        { method: "POST", accessToken, body: { body } },
      ),

    releaseManifest: (platform: string, channel: string, deviceMid?: string) => {
      const params = new URLSearchParams({ platform, channel });
      if (deviceMid) params.set("device_mid", deviceMid);
      return request<Record<string, unknown>>(`/api/v1/releases/electron/manifest?${params}`);
    },

    skillPackage: (accessToken: string, id: string) =>
      download(`/api/v1/skills/${encodeURIComponent(id)}/package`, accessToken),
  };
}

export type ServerV2Client = ReturnType<typeof createServerV2Client>;

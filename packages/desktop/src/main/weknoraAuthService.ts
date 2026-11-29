/**
 * WeKnora 认证桥接：把 Reactor 的企业身份换成 WeKnora 的 JWT。
 *
 * ## 为什么需要这一层
 *
 * WeKnora 部署在服务器上，是知识库的唯一 owner；Reactor 桌面端只做展示。
 * 用户不该感知知识库是另一个系统，所以不能让他二次登录。
 *
 * 但 WeKnora 的前端只认自己的 `localStorage.weknora_token`，而建号又需要
 * SystemAdmin 权限（API key 一律被拒，见 psar `routes_auth_tenant.go:296-311`）。
 * 因此必须由**主进程**代为完成「建号 → 登录 → 取 token」，再注入 WebView。
 *
 * ## 身份映射
 *
 * identity 服务（`REACTOR_IDENTITY_URL`）只返回 `uid` + `username`，**没有 email**。
 * WeKnora 建号却要 email（它把 email 当唯一键与登录名，不做投递）。映射规则：
 *
 *   weknoraUsername = "reactor_" + uid
 *   weknoraEmail    = uid + "@reactor.local"
 *
 * 用保留域名 `@reactor.local` 明确表达「非真实邮箱」，避免与真实企业邮箱空间冲突。
 * 同一 uid 在多台机器登录会落到同一个 WeKnora 用户，符合「按人隔离」语义。
 *
 * ## 凭据安全
 *
 * - 管理员凭据与用户密码只存在主进程，经 `safeStorage` 加密后落盘；
 * - 绝不写日志、绝不经 IPC 下发到 renderer；
 * - `safeStorage` 不可用时降级为**不持久化**（每次重新登录），而不是明文落盘。
 *
 * ## 失败语义
 *
 * 每种失败都有明确错误码与中文说明，不静默降级 —— 知识库不可用是可接受的
 * 降级状态（对话主流程不受影响），但用户必须知道为什么。
 */
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { safeStorage } from "electron";

import { getAppConfigDir } from "@zcode/services/node";

/** 建号时给 WeKnora 的邮箱域。保留域名，不投递。 */
const WEKNORA_EMAIL_DOMAIN = "@reactor.local";
/** WeKnora 用户名上限 50 字符（`types/user.go:233` binding max=50）。 */
const MAX_WEKNORA_USERNAME = 50;

export type WeKnoraAuthErrorCode =
  | "CONFIG_MISSING"
  | "IDENTITY_UNREACHABLE"
  | "IDENTITY_LOGIN_FAILED"
  | "ADMIN_LOGIN_FAILED"
  | "USER_PROVISION_FAILED"
  | "USER_LOGIN_FAILED"
  /** 服务可达但拒绝了请求（4xx）：参数不合规、账号冲突、权限不足。 */
  | "WEKNORA_REJECTED"
  | "WEKNORA_UNREACHABLE"
  | "STORAGE_UNAVAILABLE";

export class WeKnoraAuthError extends Error {
  readonly code: WeKnoraAuthErrorCode;

  constructor(code: WeKnoraAuthErrorCode, message: string) {
    super(message);
    this.name = "WeKnoraAuthError";
    this.code = code;
  }
}

/** 一次有效登录的结果。token 只留在主进程，不进 renderer。 */
export interface WeKnoraCredentials {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** 过期时间戳（ms）。WeKnora 未给出时按 2h 估算。 */
  readonly expiresAt: number;
  /** 该用户所属租户；前端注入时写入 `weknora_selected_tenant_id`。 */
  readonly tenantId: number | null;
}

interface PersistedUserRecord {
  /** WeKnora 登录邮箱（即建号键）。 */
  readonly email: string;
  /** 建号时生成的随机密码，加密存储。 */
  readonly passwordCipher: string;
  /** 建号时该用户所属部门 id；仅用于诊断与将来的组织映射。 */
  readonly deptId?: number | null;
  /** 建号时该用户的部门路径；仅用于诊断与将来的组织映射。 */
  readonly deptPath?: string | null;
}

interface PersistedState {
  /** 管理员凭据（SystemAdmin），加密存储。 */
  readonly adminCipher?: string;
  readonly users?: Record<string, PersistedUserRecord>;
  readonly tokens?: Record<string, WeKnoraCredentials>;
}

export interface WeKnoraAuthConfig {
  /** WeKnora API 根，如 `https://psar.example.com/api/v1`。 */
  readonly baseUrl: string;
  /** WeKnora 前端页面地址，如 `https://psar.example.com`。 */
  readonly webUrl: string;
  /** SystemAdmin 账号，用于建号与重置密码。 */
  readonly adminEmail: string;
  readonly adminPassword: string;
}

export interface WeKnoraAuthServiceOptions {
  /** 读取配置；返回 null 表示未配置（知识库入口应提示去配置）。 */
  readonly loadConfig: () => WeKnoraAuthConfig | null;
  /** 状态文件路径，默认 `getAppConfigDir()/weknora-auth.json`。仅测试注入。 */
  readonly statePath?: string;
  /** fetch 注入，仅测试用。 */
  readonly fetchImpl?: typeof fetch;
  /** 当前时间注入，仅测试用。 */
  readonly now?: () => number;
}

/**
 * 调用方身份：uid 是必填的映射键，部门信息用于在 WeKnora 侧归组。
 *
 * 部门来自企业服务端的 `ReactorServerUserInfo.deptId` / `deptPath`，
 * 由 UI 从登录态取到后经 IPC 传入 —— 主进程不自己查身份，
 * 避免出现第二份「当前用户是谁」的判断。
 */
export interface WeKnoraCallerIdentity {
  readonly uid: string;
  /** 部门 id；未知时为 null。 */
  readonly deptId?: number | null;
  /** 部门路径（如 `集团/技术中心/平台组`）；未知时为 null。 */
  readonly deptPath?: string | null;
}

interface WeKnoraLoginResponse {
  token?: unknown;
  access_token?: unknown;
  refresh_token?: unknown;
  refreshToken?: unknown;
  expires_in?: unknown;
  user?: { tenant_id?: unknown } | null;
  tenant?: { id?: unknown } | null;
}

/**
 * 把 identity 的 uid 映射成 WeKnora 的登录身份。
 *
 * uid 白名单是 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`（`web/uid.ts`），但 WeKnora
 * 用户名上限 50，所以超长 uid 用哈希后缀截断，保证可逆性由邮箱承担。
 */
export function mapUidToWeKnoraIdentity(uid: string): { username: string; email: string } {
  const normalized = uid.trim();
  const rawUsername = `reactor_${normalized}`;
  const username =
    rawUsername.length <= MAX_WEKNORA_USERNAME
      ? rawUsername
      : `reactor_${normalized.slice(0, 30)}_${hashShort(normalized)}`;
  // 邮箱独立于用户名截断，保证唯一且不受长度限制影响。
  return { username, email: `${normalized.toLowerCase()}${WEKNORA_EMAIL_DOMAIN}` };
}

function hashShort(value: string): string {
  // 稳定短哈希：同一 uid 每次都得到同一结果，避免重复建号。
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(7, "0").slice(0, 7);
}

/**
 * 生成 WeKnora 建号用的密码。
 *
 * [实测依据 2026-11-27] WeKnora 的密码策略是 **8-32 字符，且必须同时含字母与数字**
 * （`internal/application/service/user.go:55`）；若运行时开了
 * `complex_password_enabled`，还要求大写+小写+数字+特殊字符。
 *
 * 原实现用 `Kb + base64url(24 字节)` = 34 字符，**超过 32 上限**，且 base64url
 * 可能一个数字都没有 —— 建号必然 400。这里改为固定模板 + 随机体：
 *
 *   `Rk1!` + 20 位 base62 = 24 字符
 *
 * 模板自带大写 R、小写 k、数字 1、特殊字符 `!`，两套策略同时满足；
 * 随机体取 base62，不含会破坏 JSON / 日志的字符。
 */
const PASSWORD_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const PASSWORD_RANDOM_LENGTH = 20;

export function generateWeKnoraPassword(): string {
  let body = "";
  for (let index = 0; index < PASSWORD_RANDOM_LENGTH; index += 1) {
    // randomInt 而非 % 取模：避免 256 % 62 的轻微分布偏斜。
    body += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  }
  return `Rk1!${body}`;
}

/**
 * 解出 WeKnora access token 里的 `exp` 与 `tenant_id`。
 *
 * [实测依据 2026-11-27] 登录响应不含 `expires_in`，有效期只在 JWT 里（默认 24h）。
 * 只看响应会误判成 2h，导致每小时白重登。这里只解码不验签：
 * 验签是服务端职责，客户端只需要一个续期时间点。解析失败返回 null。
 */
export function parseJwtClaims(token: string): {
  exp: number | null;
  tenantId: number | null;
} {
  const empty = { exp: null, tenantId: null };
  const parts = token.split(".");
  if (parts.length !== 3) return empty;
  try {
    const json = Buffer.from(parts[1] ?? "", "base64url").toString("utf8");
    const claims = JSON.parse(json) as { exp?: unknown; tenant_id?: unknown };
    const exp =
      typeof claims.exp === "number" && Number.isFinite(claims.exp) ? claims.exp : null;
    const tenantId =
      typeof claims.tenant_id === "number" && Number.isFinite(claims.tenant_id)
        ? claims.tenant_id
        : null;
    return { exp, tenantId };
  } catch {
    return empty;
  }
}

export function createWeKnoraAuthService(options: WeKnoraAuthServiceOptions) {
  const statePath = options.statePath ?? join(getAppConfigDir(), "weknora-auth.json");
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;

  // 内存态：避免每次注入都读盘解密。键是 uid。
  let state: PersistedState = loadState();

  function canPersist(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  function seal(plain: string): string {
    if (!canPersist()) {
      // 不落盘明文：调用方会看到空串并据此跳过持久化。
      return "";
    }
    return safeStorage.encryptString(plain).toString("base64");
  }

  function open(cipher: string | undefined): string | null {
    if (!cipher) return null;
    if (!canPersist()) return null;
    try {
      return safeStorage.decryptString(Buffer.from(cipher, "base64"));
    } catch {
      return null;
    }
  }

  function loadState(): PersistedState {
    if (!existsSync(statePath)) return {};
    try {
      const raw = readFileSync(statePath, "utf8");
      const parsed = JSON.parse(raw) as PersistedState;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      // 状态文件损坏时按空处理：会重新建号/登录，不影响正确性。
      return {};
    }
  }

  function persist(next: PersistedState): void {
    state = next;
    if (!canPersist()) return;
    mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
    const temp = `${statePath}.tmp`;
    writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    renameSync(temp, statePath);
  }

  async function postJson<T>(url: string, body: unknown, bearer?: string): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw new WeKnoraAuthError(
        "WEKNORA_UNREACHABLE",
        `无法连接知识库服务：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const payload = (await response.json().catch(() => null)) as
      | (T & { message?: unknown; error?: unknown })
      | null;
    if (!response.ok) {
      const detail = extractErrorDetail(payload);
      // 4xx 是「请求被拒」（密码不合规、账号已存在等），不是「连不上」。
      // 归到不同错误码，用户才能区分「改配置」还是「等服务恢复」。
      const code: WeKnoraAuthErrorCode =
        response.status >= 400 && response.status < 500
          ? "WEKNORA_REJECTED"
          : "WEKNORA_UNREACHABLE";
      throw new WeKnoraAuthError(
        code,
        `知识库服务返回 ${response.status}${detail ? `：${detail}` : ""}`,
      );
    }
    if (payload === null) {
      throw new WeKnoraAuthError("WEKNORA_UNREACHABLE", "知识库服务返回了无法解析的响应");
    }
    return payload;
  }

  function extractErrorDetail(payload: unknown): string {
    if (!payload || typeof payload !== "object") return "";
    const record = payload as { message?: unknown; error?: unknown };
    if (typeof record.message === "string") return record.message;
    if (typeof record.error === "string") return record.error;
    if (record.error && typeof record.error === "object") {
      const nested = record.error as { message?: unknown };
      if (typeof nested.message === "string") return nested.message;
    }
    return "";
  }

  /**
   * 从 JWT 的 payload 解出 `exp` 与 `tenant_id`。
   *
   * [实测依据] WeKnora 的登录响应**不返回 `expires_in`**（2026-11-27 实测），
   * 只有 `token` / `refresh_token` / `user`。真实有效期写在 JWT 的 `exp` 里
   * （默认 24h）。若不看 JWT 而按固定 2h 估算，会导致每 2 小时白重登一次。
   *
   * 这里只做 base64url 解码，不验签 —— 验签是服务端的事，客户端只需要
   * 一个「什么时候该续期」的时间点。解析失败返回 null，由调用方回退。
   */
  function decodeJwtClaims(token: string): { exp: number | null; tenantId: number | null } {
    return parseJwtClaims(token);
  }

  function normalizeLoginResponse(payload: WeKnoraLoginResponse): WeKnoraCredentials {
    const accessToken =
      firstString(payload.token) ?? firstString(payload.access_token) ?? "";
    const refreshToken =
      firstString(payload.refresh_token) ?? firstString(payload.refreshToken) ?? "";
    if (!accessToken) {
      throw new WeKnoraAuthError("USER_LOGIN_FAILED", "知识库登录未返回访问令牌");
    }

    const claims = decodeJwtClaims(accessToken);
    const expiresIn = firstNumber(payload.expires_in);
    // 优先级：JWT exp（权威）→ 响应 expires_in → 保守 2h 估算。
    const expiresAt =
      claims.exp !== null
        ? claims.exp * 1000
        : now() + (expiresIn ?? 7200) * 1000;
    const tenantId =
      claims.tenantId ??
      firstNumber(payload.user?.tenant_id) ??
      firstNumber(payload.tenant?.id) ??
      null;
    return { accessToken, refreshToken, expiresAt, tenantId };
  }

  function firstString(value: unknown): string | null {
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  function firstNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  async function loginWithAdmin(config: WeKnoraAuthConfig): Promise<string> {
    let payload: WeKnoraLoginResponse;
    try {
      payload = await postJson<WeKnoraLoginResponse>(`${config.baseUrl}/auth/login`, {
        email: config.adminEmail,
        password: config.adminPassword,
      });
    } catch (error) {
      throw new WeKnoraAuthError(
        "ADMIN_LOGIN_FAILED",
        `知识库管理员登录失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return normalizeLoginResponse(payload).accessToken;
  }

  /**
   * 确保该调用方在 WeKnora 有账号，并返回可登录的密码。
   *
   * 建号接口是幂等的：邮箱已存在时返回既有用户（`system.go:1768-1781`），
   * 所以重复调用安全。密码若与本地记录不一致（例如被管理员重置过），
   * 这里会用管理员权限重置一次，保证后续登录能成功。
   *
   * 部门只写进本地记录（用于诊断与将来在 WeKnora 侧建组织），
   * 不放进建号请求 —— WeKnora 的 `AdminCreateUserRequest` 只有
   * `username` / `email` / `password` 三个字段，多传会被忽略或报错。
   */
  async function ensureUser(
    config: WeKnoraAuthConfig,
    caller: WeKnoraCallerIdentity,
    adminToken: string,
  ): Promise<{ email: string; password: string }> {
    const uid = caller.uid;
    const identity = mapUidToWeKnoraIdentity(uid);
    const existing = state.users?.[uid];
    const storedPassword = open(existing?.passwordCipher);
    const password = storedPassword ?? generateWeKnoraPassword();

    if (!existing) {
      await postJson(
        `${config.baseUrl}/system/admin/users/create`,
        { username: identity.username, email: identity.email, password },
        adminToken,
      );
      const nextUsers = { ...state.users };
      nextUsers[uid] = {
        email: identity.email,
        passwordCipher: seal(password),
        deptId: caller.deptId ?? null,
        deptPath: caller.deptPath ?? null,
      };
      persist({ ...state, users: nextUsers });
    }

    return { email: identity.email, password };
  }

  async function resetPassword(
    config: WeKnoraAuthConfig,
    email: string,
    adminToken: string,
  ): Promise<string> {
    const password = generateWeKnoraPassword();
    await postJson(
      `${config.baseUrl}/system/admin/users/reset-password`,
      { email, password },
      adminToken,
    );
    return password;
  }

  async function loginUser(
    config: WeKnoraAuthConfig,
    email: string,
    password: string,
  ): Promise<WeKnoraCredentials> {
    const payload = await postJson<WeKnoraLoginResponse>(`${config.baseUrl}/auth/login`, {
      email,
      password,
    });
    return normalizeLoginResponse(payload);
  }

  return {
    /**
     * 取该调用方的有效凭据。命中缓存直接返回；否则建号 → 登录 → 缓存。
     *
     * 这是唯一的对外入口：调用方给出 uid（以及可选的部门），其余全由本服务处理。
     * 部门只参与建号时的归组，不改变登录身份。
     */
    async getCredentials(caller: WeKnoraCallerIdentity): Promise<WeKnoraCredentials> {
      const uid = caller.uid;
      const config = options.loadConfig();
      if (!config || !config.baseUrl || !config.webUrl) {
        throw new WeKnoraAuthError(
          "CONFIG_MISSING",
          "知识库服务地址未配置，请到设置 → 知识库填写服务端地址",
        );
      }
      if (!config.adminEmail || !config.adminPassword) {
        throw new WeKnoraAuthError(
          "CONFIG_MISSING",
          "知识库管理员凭据未配置，请到设置 → 知识库填写",
        );
      }

      const cached = state.tokens?.[uid];
      // 留 5 分钟余量：临近过期就重登，避免注入后立刻 401。
      if (cached && cached.expiresAt - 5 * 60 * 1000 > now()) {
        return cached;
      }

      const adminToken = await loginWithAdmin(config);
      const { email, password } = await ensureUser(config, caller, adminToken);

      let credentials: WeKnoraCredentials;
      try {
        credentials = await loginUser(config, email, password);
      } catch (firstError) {
        // 密码被外部重置过：用管理员权限重置一次再试，仅重试一次。
        const rotated = await resetPassword(config, email, adminToken);
        credentials = await loginUser(config, email, rotated).catch(() => {
          throw new WeKnoraAuthError(
            "USER_LOGIN_FAILED",
            `知识库用户登录失败：${
              firstError instanceof Error ? firstError.message : String(firstError)
            }`,
          );
        });
        const nextUsers = { ...state.users };
        nextUsers[uid] = { email, passwordCipher: seal(rotated) };
        persist({ ...state, users: nextUsers });
      }

      const nextTokens = { ...state.tokens };
      nextTokens[uid] = credentials;
      persist({ ...state, tokens: nextTokens });
      return credentials;
    },

    /** 主动失效该 uid 的缓存（用户点「重新登录」时调用）。 */
    invalidate(uid: string): void {
      if (!state.tokens?.[uid]) return;
      const nextTokens = { ...state.tokens };
      delete nextTokens[uid];
      persist({ ...state, tokens: nextTokens });
    },

    /**
     * 服务地址是否已配置（用于 UI 判断是否显示「去填地址」）。
     *
     * 只校验地址，不校验管理员凭据 —— 后者是**部署级**配置（环境变量注入），
     * 缺它时应该在真正建号那一刻报明确的 CONFIG_MISSING，而不是让用户看到
     * 「未配置」却找不到该填的地方（设置页并没有收集密码的输入框）。
     */
    isConfigured(): boolean {
      const config = options.loadConfig();
      return Boolean(config?.baseUrl && config?.webUrl);
    },

    /**
     * 管理员凭据是否就绪。与 isConfigured 分开，让错误信息能精确指出缺哪一项。
     */
    hasAdminCredentials(): boolean {
      const config = options.loadConfig();
      return Boolean(config?.adminEmail && config?.adminPassword);
    },

    /** 供测试与诊断：状态文件路径。 */
    statePath,
  };
}

export type WeKnoraAuthService = ReturnType<typeof createWeKnoraAuthService>;

/**
 * Server-V2 桌面端 OAuth 2.1 + PKCE 回环登录。
 *
 * 只能由 host 侧使用（依赖 node:http / node:crypto）；renderer 不直接引用。
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { ServerV2Tokens } from "./serverV2Client.js";

const DEFAULT_CLIENT_ID = "monkeyai-desktop";
/**
 * 等待浏览器回调的上限。
 *
 * 原来 5 分钟太长：地址填错时浏览器打开的是一个 404 页面，回调永远不会来，
 * 用户要盯着「登录中…」等满 5 分钟才能重试，期间输入框还是禁用的。
 * 2 分钟足够完成一次正常登录（含输密码、可能的一次密码错误重填）。
 */
const DEFAULT_TIMEOUT_MS = 2 * 60_000;
/**
 * 打开浏览器之前先探测服务端是否真的可用。
 *
 * 填错地址有两种表现：连不上，或连上了一个别的东西（比如管理台的 Vite dev
 * server，返回 200 但没有 /oauth/authorize）。两种情况都应该立刻报错，
 * 而不是先打开一个错误页面再干等回调。
 */
const PROBE_TIMEOUT_MS = 8_000;

export interface ServerV2PkcePair {
  readonly verifier: string;
  readonly challenge: string;
}

export interface ServerV2AuthorizeUrlInput {
  readonly serverUrl: string;
  readonly redirectUri: string;
  readonly state: string;
  readonly challenge: string;
  readonly clientId?: string;
  readonly scopes?: readonly string[];
}

export interface ServerV2LoopbackLoginOptions {
  readonly serverUrl: string;
  readonly openExternal: (url: string) => Promise<void> | void;
  readonly fetchImpl?: typeof fetch;
  readonly clientId?: string;
  readonly scopes?: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onListening?: (redirectUri: string) => void;
  /**
   * 探测后实际使用的服务端地址（可能与入参不同：同主机不同端口的代理入口
   * 会被纠正为 OAuth issuer）。调用方据此持久化正确的地址。
   */
  readonly onResolvedServerUrl?: (serverUrl: string) => void;
}

export class ServerV2OAuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ServerV2OAuthError";
    this.code = code;
  }
}

function normalizeServerUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Server-V2 地址不能为空");
  return trimmed;
}

/**
 * 打开浏览器之前探测服务端确实是本产品、而且确实是**这个地址**。
 *
 * 判据是 OAuth 元数据里的 `issuer`：Server-V2 的 control 把它设成自己的
 * PublicURL，且授权页也只在这个地址上。
 *
 * 为什么不能只看「元数据端点是否 200」：管理台的 Vite dev server 会把
 * `/.well-known/*` 和 `/api/*` 代理到后端，于是填 `http://localhost:5192`
 * 也能拿到 200 和一份合法元数据——但浏览器打开的是 5192 上的授权页，
 * 授权完成后回环回调仍然不会来，用户照样卡住。比对 issuer 能识别这种
 * 「代理转发导致探测通过、实际不可用」的情形。
 *
 * 只探测、不改状态；探测失败直接抛错，让表单立刻回到可编辑状态。
 *
 * 返回最终应使用的服务端地址：同主机不同端口（例如管理台前端 `:5175`
 * 代理到服务端 `:8800`）时自动纠正到 `issuer`，让填管理台地址也能登录；
 * 跨主机仍拒绝，避免被引导到另一台服务器。
 */
async function probeServerV2(
  serverUrl: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<string> {
  const base = normalizeServerUrl(serverUrl);
  const probeUrl = `${base}/.well-known/oauth-authorization-server`;
  // 用 AbortSignal.any 同时响应调用方取消与探测超时；任一触发都按失败处理。
  const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetchImpl(probeUrl, { method: "GET", signal: combined });
  } catch (cause) {
    const aborted = signal?.aborted === true;
    throw new ServerV2OAuthError(
      aborted ? "aborted" : "server_unreachable",
      aborted ? "登录已取消" : `无法连接服务端 ${base}，请检查地址与网络`,
      { cause },
    );
  }
  if (!response.ok) {
    throw new ServerV2OAuthError(
      "not_reactor_server",
      `${base} 不是 Reactor 服务端（缺少 OAuth 元数据，HTTP ${response.status}），请检查地址`,
    );
  }

  // 解析 issuer 并确认它就是这个地址。解析失败说明返回的不是我们的元数据
  // （例如 SPA 回落成了 HTML），同样按「不是 Reactor 服务端」处理。
  let issuer: string;
  try {
    const payload = (await response.json()) as { issuer?: unknown };
    if (typeof payload.issuer !== "string" || !payload.issuer.trim()) {
      throw new Error("missing issuer");
    }
    issuer = payload.issuer.trim();
  } catch (cause) {
    throw new ServerV2OAuthError(
      "not_reactor_server",
      `${base} 不是 Reactor 服务端（OAuth 元数据无效），请检查地址`,
      { cause },
    );
  }
  if (normalizeServerUrl(issuer) !== base) {
    if (isSameHostDifferentPort(base, issuer)) {
      return normalizeServerUrl(issuer);
    }
    throw new ServerV2OAuthError(
      "server_url_mismatch",
      `填写的地址 ${base} 与实际服务端 ${issuer} 不一致；请直接填写服务端地址`,
    );
  }
  return base;
}

/** 仅当协议与主机相同、只有端口不同时才视为同一台服务端的入口差异。 */
function isSameHostDifferentPort(requested: string, issuer: string): boolean {
  try {
    const left = new URL(requested);
    const right = new URL(issuer);
    return (
      left.protocol === right.protocol &&
      left.hostname.toLowerCase() === right.hostname.toLowerCase() &&
      left.port !== right.port
    );
  } catch {
    return false;
  }
}

export function createServerV2PkcePair(): ServerV2PkcePair {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function buildServerV2AuthorizeUrl(input: ServerV2AuthorizeUrlInput): string {
  const url = new URL(`${normalizeServerUrl(input.serverUrl)}/oauth/authorize`);
  url.searchParams.set("client_id", input.clientId ?? DEFAULT_CLIENT_ID);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  const scopes = input.scopes?.map((item) => item.trim()).filter(Boolean) ?? [];
  if (scopes.length > 0) url.searchParams.set("scope", scopes.join(" "));
  return url.toString();
}

function parseToken(payload: unknown): ServerV2Tokens {
  if (typeof payload !== "object" || payload === null) {
    throw new ServerV2OAuthError("invalid_token_response", "服务端未返回有效令牌");
  }
  const value = payload as Record<string, unknown>;
  const accessToken = typeof value.access_token === "string" ? value.access_token : "";
  const refreshToken = typeof value.refresh_token === "string" ? value.refresh_token : "";
  if (!accessToken || !refreshToken) {
    throw new ServerV2OAuthError("invalid_token_response", "服务端未返回 access/refresh token");
  }
  return {
    accessToken,
    refreshToken,
    tokenType: typeof value.token_type === "string" ? value.token_type : "Bearer",
    expiresIn: typeof value.expires_in === "number" ? value.expires_in : 0,
    scope: typeof value.scope === "string" ? value.scope : "",
    ...(typeof value.grant_id === "string" && value.grant_id ? { grantId: value.grant_id } : {}),
  };
}

async function postForm(
  fetchImpl: typeof fetch,
  url: string,
  body: Record<string, string>,
): Promise<ServerV2Tokens> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const record =
      typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
    const code = typeof record.error === "string" ? record.error : "oauth_error";
    const description =
      typeof record.error_description === "string"
        ? record.error_description
        : `HTTP ${response.status}`;
    throw new ServerV2OAuthError(code, description);
  }
  return parseToken(payload);
}

export async function exchangeServerV2Code(options: {
  serverUrl: string;
  code: string;
  redirectUri: string;
  verifier: string;
  clientId?: string;
  fetchImpl?: typeof fetch;
}): Promise<ServerV2Tokens> {
  return postForm(
    options.fetchImpl ?? fetch,
    `${normalizeServerUrl(options.serverUrl)}/oauth/token`,
    {
      grant_type: "authorization_code",
      client_id: options.clientId ?? DEFAULT_CLIENT_ID,
      redirect_uri: options.redirectUri,
      code: options.code,
      code_verifier: options.verifier,
    },
  );
}

export async function refreshServerV2Tokens(options: {
  serverUrl: string;
  refreshToken: string;
  clientId?: string;
  fetchImpl?: typeof fetch;
}): Promise<ServerV2Tokens> {
  return postForm(
    options.fetchImpl ?? fetch,
    `${normalizeServerUrl(options.serverUrl)}/oauth/token`,
    {
      grant_type: "refresh_token",
      client_id: options.clientId ?? DEFAULT_CLIENT_ID,
      refresh_token: options.refreshToken,
    },
  );
}

export async function revokeServerV2Token(options: {
  serverUrl: string;
  token: string;
  clientId?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${normalizeServerUrl(options.serverUrl)}/oauth/revoke`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: options.clientId ?? DEFAULT_CLIENT_ID,
      token: options.token,
    }),
  });
  if (!response.ok) {
    throw new ServerV2OAuthError("revoke_failed", `撤销令牌失败：HTTP ${response.status}`);
  }
}

/**
 * 密码登录（webcompat）的令牌刷新。
 *
 * 与 OAuth 刷新不是同一条链路，也不能互相替代：密码登录签发的 refresh token 属于
 * `reactor-legacy-web` 客户端，`/oauth/token` 按 client_id 精确查询，拿它去刷必然
 * `invalid_grant`——表现就是「用一小时被踢回登录页」。这里走服务端为旧 Web 契约保留的
 * `/auth/refresh`（JSON 入参、camelCase 回执）。
 *
 * 回执不带 `expires_in`，返回 0 交给 `saveTokens` 从 JWT 的 `exp` 推导。
 */
export async function refreshServerV2LegacyTokens(options: {
  serverUrl: string;
  refreshToken: string;
  fetchImpl?: typeof fetch;
}): Promise<ServerV2Tokens> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${normalizeServerUrl(options.serverUrl)}/auth/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refreshToken: options.refreshToken }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const errorMessage = readLegacyErrorMessage(payload);
    // 401 用 invalid_grant 表达：调用方据此判定「登录已过期」而不是网络故障。
    throw new ServerV2OAuthError(
      response.status === 401 ? "invalid_grant" : "refresh_failed",
      errorMessage ?? `刷新登录失败（HTTP ${response.status}）`,
    );
  }
  const accessToken = readStringField(payload, "accessToken");
  const refreshToken = readStringField(payload, "refreshToken");
  if (!accessToken || !refreshToken) {
    throw new ServerV2OAuthError("invalid_token_response", "服务端未返回有效令牌");
  }
  return { accessToken, refreshToken, tokenType: "Bearer", expiresIn: 0, scope: "" };
}

/** 旧 Web 契约的错误体是 `{ error: { code, message } }`；读不到就交给调用方用状态码兜底。 */
function readLegacyErrorMessage(payload: unknown): string | null {
  const record = asRecord(payload);
  const error = asRecord(record["error"]);
  return typeof error["message"] === "string" ? error["message"] : null;
}

/** 已解析的 JSON 在边界上只有 `unknown`：转成只读索引表后逐字段 `typeof` 校验。 */
function asRecord(value: unknown): Record<string, unknown> {
  // JSON 解析结果本就是无类型对象；这里只做容器判定，字段类型仍逐个校验。
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function readStringField(value: unknown, key: string): string {
  const field = asRecord(value)[key];
  return typeof field === "string" ? field : "";
}

/**
 * 密码登录的登出撤销。
 *
 * 密码会话的令牌同样不在 OAuth 家族里，`/oauth/revoke` 会静默失败、服务端令牌继续有效。
 * 旧 Web 契约的登出按 access token 吊销整个 grant，所以这里传 access 而不是 refresh。
 */
export async function logoutServerV2LegacySession(options: {
  serverUrl: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${normalizeServerUrl(options.serverUrl)}/auth/logout`, {
    method: "POST",
    headers: { authorization: `Bearer ${options.accessToken}` },
  });
  if (!response.ok) {
    throw new ServerV2OAuthError("logout_failed", `退出登录失败：HTTP ${response.status}`);
  }
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

function callbackHtml(ok: boolean, message: string): string {
  const title = escapeHtml(ok ? "登录成功" : "登录失败");
  const safeMessage = escapeHtml(message);
  const state = ok ? "success" : "error";
  const eyebrow = ok ? "AUTHORIZATION COMPLETE" : "AUTHORIZATION FAILED";
  const icon = ok
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8v4"/><path d="M12 16h.01"/><circle cx="12" cy="12" r="9"/></svg>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="robots" content="noindex">
  <title>${title}</title>
  <style>
    :root {
      color-scheme: light;
      --color-background: #f5f6f8;
      --color-background-alt: #eceff3;
      --color-card: #ffffff;
      --color-foreground: #171717;
      --color-foreground-subtle: #525252;
      --color-foreground-subtlest: #737373;
      --color-border: rgba(13, 13, 13, 0.1);
      --color-card-border: rgba(13, 13, 13, 0.12);
      --color-primary: #0061af;
      --color-primary-foreground: #ffffff;
      --color-success: #1e8a3e;
      --color-success-surface: #e9f6ec;
      --color-success-ring: rgba(30, 138, 62, 0.14);
      --color-success-glow: rgba(30, 138, 62, 0.16);
      --color-destructive: #b42318;
      --color-destructive-surface: #fdecea;
      --color-destructive-ring: rgba(180, 35, 24, 0.14);
      --color-destructive-glow: rgba(180, 35, 24, 0.16);
      --color-grid: rgba(13, 13, 13, 0.035);
      --shadow-card: 0 1px 2px rgba(13, 13, 13, 0.04), 0 18px 50px rgba(13, 13, 13, 0.08);
      --text-ui-xl: 18px;
      --text-ui-base: 14px;
      --text-ui-sm: 12px;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        color-scheme: dark;
        --color-background: #101113;
        --color-background-alt: #17191c;
        --color-card: #2b2b2b;
        --color-foreground: #f5f5f5;
        --color-foreground-subtle: #c4c4c4;
        --color-foreground-subtlest: #a3a3a3;
        --color-border: rgba(255, 255, 255, 0.1);
        --color-card-border: rgba(255, 255, 255, 0.12);
        --color-primary: #2fe0f9;
        --color-primary-foreground: #082b45;
        --color-success: #46bf72;
        --color-success-surface: #193b2a;
        --color-success-ring: rgba(70, 191, 114, 0.2);
        --color-success-glow: rgba(70, 191, 114, 0.18);
        --color-destructive: #ff6b6b;
        --color-destructive-surface: #452222;
        --color-destructive-ring: rgba(255, 107, 107, 0.2);
        --color-destructive-glow: rgba(255, 107, 107, 0.18);
        --color-grid: rgba(255, 255, 255, 0.035);
        --shadow-card: 0 1px 2px rgba(0, 0, 0, 0.3), 0 24px 64px rgba(0, 0, 0, 0.34);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-width: 280px;
      min-height: 100vh;
      min-height: 100svh;
      display: grid;
      place-items: center;
      padding: 64px 24px;
      background:
        radial-gradient(circle at 50% 30%, var(--color-background-alt), transparent 58%),
        var(--color-background);
      color: var(--color-foreground);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: var(--text-ui-base);
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
    }
    body::before {
      content: "";
      position: fixed;
      inset: 0;
      z-index: -1;
      pointer-events: none;
      background-image:
        linear-gradient(var(--color-grid) 1px, transparent 1px),
        linear-gradient(90deg, var(--color-grid) 1px, transparent 1px);
      background-size: 40px 40px;
      mask-image: radial-gradient(circle at 50% 42%, black, transparent 72%);
    }
    main { width: 100%; display: grid; justify-items: center; gap: 20px; }
    .card {
      position: relative;
      width: min(100%, 460px);
      padding: 40px;
      overflow: hidden;
      border: 1px solid var(--color-card-border);
      border-radius: 20px;
      background: var(--color-card);
      box-shadow: var(--shadow-card);
      animation: card-in 480ms cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .card::before {
      content: "";
      position: absolute;
      inset: 0 0 auto;
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--color-status-ring), transparent);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 36px;
      font-size: var(--text-ui-base);
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .brand-mark {
      width: 28px;
      height: 28px;
      display: grid;
      place-items: center;
      border-radius: 8px;
      background: var(--color-primary);
      color: var(--color-primary-foreground);
      font-size: var(--text-ui-sm);
      font-weight: 700;
    }
    .status-visual {
      position: relative;
      display: grid;
      place-items: center;
      width: 88px;
      height: 88px;
      margin-bottom: 28px;
    }
    .status-visual::before,
    .status-visual::after {
      content: "";
      position: absolute;
      inset: 0;
      border: 1px solid var(--color-status-ring);
      border-radius: 999px;
    }
    .status-visual::after {
      inset: 10px;
      background: var(--color-status-glow);
      animation: status-pulse 2.4s ease-out infinite;
    }
    .status-icon {
      position: relative;
      z-index: 1;
      width: 56px;
      height: 56px;
      display: grid;
      place-items: center;
      border-radius: 999px;
      background: var(--color-status-surface);
      color: var(--color-status);
      box-shadow: 0 0 0 8px var(--color-card);
    }
    .status-icon svg { width: 28px; height: 28px; }
    .eyebrow {
      margin: 0 0 10px;
      color: var(--color-status);
      font-size: var(--text-ui-sm);
      font-weight: 600;
      letter-spacing: 0.12em;
    }
    h1 {
      margin: 0 0 8px;
      font-size: calc(var(--text-ui-xl) + 10px);
      font-weight: 600;
      line-height: 1.3;
      letter-spacing: -0.03em;
    }
    .message {
      margin: 0;
      color: var(--color-foreground-subtle);
      font-size: var(--text-ui-base);
      line-height: 1.75;
      overflow-wrap: anywhere;
    }
    .next-step {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      margin-top: 24px;
      padding: 14px 16px;
      border: 1px solid var(--color-border);
      border-radius: 12px;
      background: var(--color-background-alt);
    }
    .step-icon {
      flex: 0 0 auto;
      width: 20px;
      height: 20px;
      margin-top: 2px;
      color: var(--color-status);
    }
    .step-icon svg { width: 100%; height: 100%; }
    .step-copy { min-width: 0; }
    .step-copy strong {
      display: block;
      color: var(--color-foreground);
      font-size: var(--text-ui-base);
      font-weight: 600;
    }
    .step-copy span {
      display: block;
      margin-top: 2px;
      color: var(--color-foreground-subtle);
      font-size: var(--text-ui-sm);
      line-height: 1.6;
    }
    .actions {
      display: flex;
      align-items: center;
      margin-top: 28px;
      padding-top: 24px;
      border-top: 1px solid var(--color-border);
    }
    .return-button {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      width: 100%;
      min-height: 40px;
      padding: 9px 16px;
      border: 1px solid transparent;
      border-radius: 10px;
      background: var(--color-primary);
      color: var(--color-primary-foreground);
      font: inherit;
      font-size: var(--text-ui-base);
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
      transition: filter 160ms ease, transform 160ms ease;
    }
    .return-button:hover { filter: brightness(1.06); }
    .return-button:active { transform: translateY(1px); }
    .return-button:focus-visible {
      outline: 2px solid var(--color-primary);
      outline-offset: 3px;
    }
    .return-button svg { width: 16px; height: 16px; }
    .card[data-state="success"] {
      --color-status: var(--color-success);
      --color-status-surface: var(--color-success-surface);
      --color-status-ring: var(--color-success-ring);
      --color-status-glow: var(--color-success-glow);
    }
    .card[data-state="error"] {
      --color-status: var(--color-destructive);
      --color-status-surface: var(--color-destructive-surface);
      --color-status-ring: var(--color-destructive-ring);
      --color-status-glow: var(--color-destructive-glow);
    }
    @keyframes card-in {
      from { opacity: 0; transform: translateY(12px) scale(0.985); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    @keyframes status-pulse {
      0% { opacity: 0.8; transform: scale(0.82); }
      70%, 100% { opacity: 0; transform: scale(1.18); }
    }
    @media (max-width: 480px) {
      body { padding: 24px 16px; }
      .card { padding: 28px 24px; border-radius: 16px; }
      .brand { margin-bottom: 28px; }
      .status-visual { width: 76px; height: 76px; margin-bottom: 24px; }
      .status-icon { width: 50px; height: 50px; }
      h1 { font-size: calc(var(--text-ui-xl) + 6px); }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation: none !important;
        transition: none !important;
      }
    }
  </style>
</head>
<body>
  <main>
    <section class="card" data-state="${state}" aria-labelledby="status-title">
      <div class="brand" aria-label="Reactor">
        <span class="brand-mark" aria-hidden="true">R</span>
        <span>Reactor</span>
      </div>
      <div class="status-visual" aria-hidden="true">
        <div class="status-icon">${icon}</div>
      </div>
      <p class="eyebrow">${eyebrow}</p>
      <h1 id="status-title">${title}</h1>
      <p class="message" role="${ok ? "status" : "alert"}">${safeMessage}</p>
      <div class="next-step">
        <span class="step-icon" aria-hidden="true">${icon}</span>
        <div class="step-copy">
          <strong>${ok ? "接下来" : "重新尝试"}</strong>
          <span>${ok ? "桌面端会自动继续，无需重复授权。" : "检查服务端地址与账号后，再发起一次登录。"}</span>
        </div>
      </div>
      <div class="actions">
        <button class="return-button" type="button" id="return-to-reactor">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>
          返回 Reactor
        </button>
      </div>
    </section>
  </main>
  <script>
    document.getElementById("return-to-reactor").addEventListener("click", function () {
      window.close();
      window.setTimeout(function () { window.location.replace("about:blank"); }, 120);
    });
  </script>
</body>
</html>`;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

export async function loginServerV2WithLoopback(
  options: ServerV2LoopbackLoginOptions,
): Promise<ServerV2Tokens> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const pkce = createServerV2PkcePair();
  const state = randomBytes(24).toString("base64url");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let resolveCode: (value: string) => void = () => undefined;
  let rejectCode: (error: Error) => void = () => undefined;
  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  let settled = false;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/oauth/callback") {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    if (settled) {
      response.writeHead(409, { "content-type": "text/html; charset=utf-8" });
      response.end(callbackHtml(false, "此次登录回调已处理。"));
      return;
    }
    settled = true;
    const error = url.searchParams.get("error");
    const returnedState = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    if (error) {
      response.writeHead(400, { "content-type": "text/html; charset=utf-8" });
      response.end(callbackHtml(false, `授权失败：${error}`));
      rejectCode(new ServerV2OAuthError(error, `授权失败：${error}`));
      return;
    }
    if (!returnedState || returnedState !== state) {
      response.writeHead(400, { "content-type": "text/html; charset=utf-8" });
      response.end(callbackHtml(false, "登录状态校验失败，请重新发起登录。"));
      rejectCode(new ServerV2OAuthError("invalid_state", "登录状态校验失败"));
      return;
    }
    if (!code) {
      response.writeHead(400, { "content-type": "text/html; charset=utf-8" });
      response.end(callbackHtml(false, "回调缺少授权码。"));
      rejectCode(new ServerV2OAuthError("missing_code", "回调缺少授权码"));
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(callbackHtml(true, "Reactor 已收到授权，正在完成登录。"));
    resolveCode(code);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo | null;
  if (!address) {
    await closeServer(server);
    throw new ServerV2OAuthError("listen_failed", "无法启动本地登录回调服务");
  }
  const redirectUri = `http://127.0.0.1:${address.port}/oauth/callback`;

  let timer: NodeJS.Timeout | undefined;
  let abortHandler: (() => void) | undefined;
  try {
    options.onListening?.(redirectUri);
    // 先探测服务端再打开浏览器：地址填错时在这里立刻失败，
    // 而不是打开一个 404 页面、让用户对着「登录中…」干等回调超时。
    // 探测同时返回纠正后的地址：管理台前端代理入口与 API 端口不同时以 issuer 为准。
    const resolvedServerUrl = await probeServerV2(options.serverUrl, fetchImpl, options.signal);
    if (resolvedServerUrl !== normalizeServerUrl(options.serverUrl)) {
      options.onResolvedServerUrl?.(resolvedServerUrl);
    }
    const authorizeUrl = buildServerV2AuthorizeUrl({
      serverUrl: resolvedServerUrl,
      redirectUri,
      state,
      challenge: pkce.challenge,
      ...(options.clientId ? { clientId: options.clientId } : {}),
      ...(options.scopes ? { scopes: options.scopes } : {}),
    });
    await options.openExternal(authorizeUrl);
    const code = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => {
        reject(new ServerV2OAuthError("timeout", "登录超时，请重新发起登录"));
      }, timeoutMs);
      if (options.signal) {
        abortHandler = () => reject(new ServerV2OAuthError("aborted", "登录已取消"));
        if (options.signal.aborted) abortHandler();
        else options.signal.addEventListener("abort", abortHandler, { once: true });
      }
      codePromise.then(resolve, reject);
    });
    return await exchangeServerV2Code({
      serverUrl: resolvedServerUrl,
      code,
      redirectUri,
      verifier: pkce.verifier,
      ...(options.clientId ? { clientId: options.clientId } : {}),
      fetchImpl,
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (abortHandler && options.signal) options.signal.removeEventListener("abort", abortHandler);
    await closeServer(server);
  }
}

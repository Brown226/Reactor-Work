/**
 * Server-V2 桌面端 OAuth 2.1 + PKCE 回环登录。
 *
 * 只能由 host 侧使用（依赖 node:http / node:crypto）；renderer 不直接引用。
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { ServerV2Tokens } from "./serverV2Client.js";
import { callbackHtml } from "./serverV2LoopbackPage.js";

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
      `${base} 不是睿核智伴服务端（缺少 OAuth 元数据，HTTP ${response.status}），请检查地址`,
    );
  }

  // 解析 issuer 并确认它就是这个地址。解析失败说明返回的不是我们的元数据
  // （例如 SPA 回落成了 HTML），同样按「不是睿核智伴服务端」处理。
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
      `${base} 不是睿核智伴服务端（OAuth 元数据无效），请检查地址`,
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
    response.end(callbackHtml(true, "睿核智伴已收到授权，正在完成登录。"));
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

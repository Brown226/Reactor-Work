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
const DEFAULT_TIMEOUT_MS = 5 * 60_000;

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
}

export class ServerV2OAuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ServerV2OAuthError";
    this.code = code;
  }
}

function normalizeServerUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Server-V2 地址不能为空");
  return trimmed;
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
    const record = typeof payload === "object" && payload !== null
      ? payload as Record<string, unknown>
      : {};
    const code = typeof record.error === "string" ? record.error : "oauth_error";
    const description =
      typeof record.error_description === "string" ? record.error_description : `HTTP ${response.status}`;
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
  return postForm(options.fetchImpl ?? fetch, `${normalizeServerUrl(options.serverUrl)}/oauth/token`, {
    grant_type: "authorization_code",
    client_id: options.clientId ?? DEFAULT_CLIENT_ID,
    redirect_uri: options.redirectUri,
    code: options.code,
    code_verifier: options.verifier,
  });
}

export async function refreshServerV2Tokens(options: {
  serverUrl: string;
  refreshToken: string;
  clientId?: string;
  fetchImpl?: typeof fetch;
}): Promise<ServerV2Tokens> {
  return postForm(options.fetchImpl ?? fetch, `${normalizeServerUrl(options.serverUrl)}/oauth/token`, {
    grant_type: "refresh_token",
    client_id: options.clientId ?? DEFAULT_CLIENT_ID,
    refresh_token: options.refreshToken,
  });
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

function callbackHtml(ok: boolean, message: string): string {
  const title = ok ? "登录成功" : "登录失败";
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${title}</title>
<body style="font:14px system-ui;padding:48px;color:#111">
<h1 style="font-size:20px">${title}</h1><p>${message}</p><p>可以关闭此页面并返回 Reactor。</p>
</body></html>`;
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
  const authorizeUrl = buildServerV2AuthorizeUrl({
    serverUrl: options.serverUrl,
    redirectUri,
    state,
    challenge: pkce.challenge,
    ...(options.clientId ? { clientId: options.clientId } : {}),
    ...(options.scopes ? { scopes: options.scopes } : {}),
  });

  let timer: NodeJS.Timeout | undefined;
  let abortHandler: (() => void) | undefined;
  try {
    options.onListening?.(redirectUri);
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
      serverUrl: options.serverUrl,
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

/* eslint-disable max-lines -- HTTP、WebSocket 与静态资源路由集中注册，保持同一鉴权顺序。 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { brotliCompress, gzip, constants as zlibConstants } from "node:zlib";
import { promisify } from "node:util";
import { hostname } from "node:os";
import { resolveServerOsUser } from "@zcode/shared/node";
import * as nodePath from "node:path";
import { basename, extname, resolve } from "node:path";
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import type { WebSocket } from "ws";
import {
  Emitter,
  VSBuffer,
  SocketProtocol,
  ChannelServer,
  ChannelClient,
  LoggingChannelServer,
  type ISocket,
} from "@zcode/rpc";
import type { TopicResourcePeers } from "@zcode/services/node";
import { TOPIC_RESOURCE_RELAY_CHANNEL } from "@zcode/shared";
import {
  ServiceCollection,
  IZCodeAgentService,
  createZCodeAgentConnectionScope,
  IBotsService,
  IProviderProvisioningTargetService,
  IReactorServerService,
} from "@zcode/services";
import {
  botProviders,
  formatLogPrefix,
  serverRemoteInfoOutputSchema,
  SERVER_REMOTE_PROTOCOL_VERSION,
  ZCODE_RPC_HOST_CAPABILITY_HEADER,
  ZCODE_COMPATIBILITY_MANIFEST,
  ZCODE_VERSION,
  type BotProvider,
  type ServerRemoteInfo,
  type ServerRemoteWorkspaceInfo,
} from "@zcode/shared";
import {
  SourceServerWorkspaceIdentityChannelServer,
  type SourceServerWorkspaceIdentityMapper,
} from "@zcode/services/node";
import { createHostCapabilityStore } from "./hostCapability.js";
import { registerKnowledgeRoutes } from "./knowledge/routes.js";
import {
  installLoginUidRecorder,
  registerUserWorkspaceRoutes,
  resolveUserWorkspaceRoot,
} from "./user-workspace.js";
import { createUserSpaceRoutes } from "./user-space/routes.js";
import {
  IdentityLoginError,
  clearWebSessionCookie,
  createLoginRateLimiter,
  getWebAuthSession,
  isCrossSiteMutation,
  isSessionProtectedPath,
  loginWithIdentity,
  readClientIp,
  readWebSessionCookie,
  resolveIdentityBaseUrl,
  setWebAuthSession,
  setWebSessionCookie,
} from "./web/sessionAuth.js";
import {
  createWebSessionStore,
  resolveWebSessionTtlSeconds,
  type WebSession,
} from "./web/sessionStore.js";
import { createWorkerWsBridge, type WorkerWsBridge } from "./web/workerBridge.js";
import { createWebWorkerRegistry, type WebWorkerRegistry } from "./web/workerRegistry.js";

function wrapWebSocket(ws: WebSocket): ISocket {
  const onData = new Emitter<VSBuffer>();
  const onClose = new Emitter<void>();
  const onEnd = new Emitter<void>();

  ws.on("message", (raw: Buffer | ArrayBuffer | Buffer[]) => {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
    onData.fire(VSBuffer.wrap(new Uint8Array(buf)));
  });
  ws.on("close", () => {
    onClose.fire();
    onEnd.fire();
  });
  ws.on("error", () => {
    onClose.fire();
    onEnd.fire();
  });

  return {
    onData: onData.event,
    onClose: onClose.event,
    onEnd: onEnd.event,
    write(buffer: VSBuffer) {
      if (ws.readyState === ws.OPEN) {
        ws.send(buffer.buffer);
      }
    },
    end() {
      ws.close();
    },
    drain() {
      return Promise.resolve();
    },
    dispose() {
      ws.close();
    },
  };
}

const log = (...args: unknown[]) =>
  console.log(formatLogPrefix("zcode-server:http", process.pid), ...args);

function setupChannelServer(
  ws: WebSocket,
  services: ServiceCollection,
  clientMode: "desktop-continuous" | "web-remote-replayable",
  workspaceIdentityMapper?: SourceServerWorkspaceIdentityMapper,
  resourcePeers?: TopicResourcePeers,
) {
  const socket = wrapWebSocket(ws);
  const protocol = new SocketProtocol(socket);
  const rawServer = new ChannelServer(protocol, "server");
  // 用日志中间件包装，统一记录所有 RPC 调用
  const loggedServer = new LoggingChannelServer(rawServer, log);
  const server = workspaceIdentityMapper
    ? new SourceServerWorkspaceIdentityChannelServer(loggedServer, workspaceIdentityMapper)
    : loggedServer;
  const agentService = services.getOptional(IZCodeAgentService);
  const reverseClient =
    clientMode === "desktop-continuous" && resourcePeers ? new ChannelClient(protocol) : undefined;
  const peer = reverseClient
    ? resourcePeers?.attach(reverseClient.getChannel(TOPIC_RESOURCE_RELAY_CHANNEL))
    : undefined;
  const connectionScope = agentService
    ? createZCodeAgentConnectionScope(peer ? peer.wrapAgent(agentService) : agentService, {
        connectionId: `server-ws-${randomUUID()}`,
        clientMode,
        role: clientMode === "desktop-continuous" ? "trusted-host-relay" : "terminal-client",
      })
    : undefined;
  const overrides = new Map<string, unknown>();
  if (connectionScope) {
    overrides.set(IZCodeAgentService.channelName, connectionScope.service);
  }
  // Provisioning 携带跨 Environment 凭据，只允许 Desktop trusted host 使用；普通 Web
  // remote/replayable 客户端即使知道频道名，也不能获得 target 写入接口。
  if (
    clientMode !== "desktop-continuous" &&
    services.getOptional(IProviderProvisioningTargetService)
  ) {
    overrides.set(IProviderProvisioningTargetService.channelName, {
      apply: async () => {
        throw new Error("Provider Provisioning 仅支持受信 Desktop Host");
      },
    });
  }
  services.exposeOnChannelServer(server, overrides);
  socket.onClose(() => {
    peer?.dispose();
    reverseClient?.dispose();
    void connectionScope?.dispose();
    rawServer.dispose();
  });
}

export interface HttpServerOptions {
  topicResourcePeers?: TopicResourcePeers;
  serverId?: string;
  virtualProjects?: boolean;
  migrationFailedPathCount?: number;
  workspaceIdentityMapper?: SourceServerWorkspaceIdentityMapper;
  name?: string;
  host?: string;
  authRequired?: boolean;
  authToken?: string;
  spaFallback?: boolean;
  staticRoot?: string;
  workspaces?: ServerRemoteWorkspaceInfo[];
  sessionAuth?: boolean;
  identityUrl?: string;
  webWorker?: boolean;
  /** 知识库数据根目录；提供时才挂 `/api/knowledge/owned/*` 网关。 */
  knowledgeDataRoot?: string;
}

function readTrimmedEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function resolveHttpServerId(options: HttpServerOptions = {}): string {
  return (
    options.serverId?.trim() || readTrimmedEnv("ZCODE_SERVER_ID") || hostname() || "zcode-server"
  );
}

function resolveServerWorkspaces(
  options: HttpServerOptions,
  sessionUid?: string | null,
): ServerRemoteWorkspaceInfo[] {
  if (options.workspaces) {
    return options.workspaces;
  }
  if (sessionUid) {
    const path = resolveUserWorkspaceRoot();
    const userDir = nodePath.join(path, sessionUid);
    try {
      mkdirSync(userDir, { recursive: true });
      return [{ path: userDir, label: sessionUid }];
    } catch {
      return [];
    }
  }
  if (options.sessionAuth) {
    return [];
  }
  const workspacePath = readTrimmedEnv("ZCODE_SERVER_WORKSPACE") || process.cwd();
  return [
    {
      path: workspacePath,
      label: basename(workspacePath) || workspacePath,
    },
  ];
}

function createServerInfo(
  options: HttpServerOptions,
  sessionUid?: string | null,
): ServerRemoteInfo {
  return serverRemoteInfoOutputSchema.parse({
    serverId: resolveHttpServerId(options),
    ...(options.name?.trim() || readTrimmedEnv("ZCODE_SERVER_NAME")
      ? { name: options.name?.trim() || readTrimmedEnv("ZCODE_SERVER_NAME") }
      : {}),
    version: ZCODE_VERSION,
    protocolVersion: SERVER_REMOTE_PROTOCOL_VERSION,
    authRequired:
      options.authRequired ??
      Boolean(options.sessionAuth || readTrimmedEnv("ZCODE_SERVER_TOKEN")),
    workspaces: resolveServerWorkspaces(options, sessionUid),
    compatibility: ZCODE_COMPATIBILITY_MANIFEST,
    migration: { failedPathCount: options.migrationFailedPathCount ?? 0 },
    identity: { osUser: resolveServerOsUser(), hostname: hostname() },
    capabilities: {
      desktopContinuous: true,
      websocketRpc: true,
      ...(options.virtualProjects ? { virtualProjects: true } : {}),
      processResourceTelemetry: true,
      remoteConversationTelemetry: true,
    },
  });
}

const zcodeLiteTokenCookieName = "zcode_lite_token";

const staticMimeTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function parseCookieHeader(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) {
    return cookies;
  }
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

function hasValidLiteToken(c: Context, token: string): boolean {
  const authorization = c.req.header("authorization");
  if (
    authorization?.startsWith("Bearer ") &&
    authorization.slice("Bearer ".length).trim() === token
  ) {
    return true;
  }
  const url = new URL(c.req.url);
  if (url.searchParams.get("token") === token) {
    c.header(
      "Set-Cookie",
      `${zcodeLiteTokenCookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax`,
    );
    return true;
  }
  return parseCookieHeader(c.req.header("cookie")).get(zcodeLiteTokenCookieName) === token;
}

function isTokenProtectedPath(pathname: string): boolean {
  return pathname === "/ws" || pathname.startsWith("/ws/") || pathname.startsWith("/api/");
}

function isStaticFallbackAllowed(pathname: string): boolean {
  return !isTokenProtectedPath(pathname);
}

// 盘符路径（"Z:/x"、"Z:\x"、"Z:x"）在 Windows 的 path.resolve 下会被当作绝对/盘符相对
// 路径解析到另一块盘（含 subst 虚拟盘与映射的网络盘），一律拒绝，不做静态资源解析。
const DRIVE_QUALIFIED_PATH_PATTERN = /^[a-zA-Z]:/;

export function isPathDriveQualified(pathname: string): boolean {
  return DRIVE_QUALIFIED_PATH_PATTERN.test(pathname);
}

// pathApi 可注入便于跨平台测试。Windows 跨盘时 path.relative 返回的是绝对路径（如
// "Z:\marker.txt"），不以 ".." 开头，曾因此被误判为「在静态根内」导致越盘读取；
// relative 结果为绝对路径的一律视为越界，posix 语义不受影响。
export function isInsideDirectory(
  root: string,
  candidate: string,
  pathApi: Pick<typeof nodePath, "relative" | "isAbsolute" | "sep"> = nodePath,
): boolean {
  const diff = pathApi.relative(root, candidate);
  if (pathApi.isAbsolute(diff)) return false;
  return diff === "" || (!diff.startsWith("..") && !diff.includes(`..${pathApi.sep}`));
}

async function resolveStaticFile(
  staticRoot: string,
  pathname: string,
  spaFallback: boolean,
): Promise<string | null> {
  const root = resolve(staticRoot);
  const normalizedPathname = pathname === "/" ? "/index.html" : pathname;
  const relativePath = decodeURIComponent(normalizedPathname).replace(/^\/+/, "");
  // 盘符路径必须在 resolve 之前拦截（含 %3A 解码后的形式），否则 Windows 上会解析到
  // 静态根所在盘之外的路径；直接 404，也不进入 SPA fallback。
  if (isPathDriveQualified(relativePath)) {
    return null;
  }
  let candidate = resolve(root, relativePath);
  if (!isInsideDirectory(root, candidate)) {
    return null;
  }

  try {
    const candidateStat = await stat(candidate);
    if (candidateStat.isDirectory()) {
      candidate = resolve(candidate, "index.html");
      if (!isInsideDirectory(root, candidate)) {
        return null;
      }
      const indexStat = await stat(candidate);
      return indexStat.isFile() ? candidate : null;
    }
    if (candidateStat.isFile()) {
      return candidate;
    }
  } catch {
    // 静态资源未命中时再进入 SPA fallback，保留真实文件错误的 404 语义。
  }

  if (!spaFallback || !isStaticFallbackAllowed(pathname)) {
    return null;
  }
  const indexFile = resolve(root, "index.html");
  try {
    const indexStat = await stat(indexFile);
    return indexStat.isFile() ? indexFile : null;
  } catch {
    return null;
  }
}

function staticContentType(filePath: string): string {
  return staticMimeTypes[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

export function createHttpServer(
  services: ServiceCollection,
  port = 3030,
  options: HttpServerOptions = {},
) {
  const app = new Hono();
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
  const hostCapabilities = createHostCapabilityStore();
  const sessionAuth = options.sessionAuth === true;
  const identityUrl = options.identityUrl?.trim() || resolveIdentityBaseUrl();
  const sessionStore = sessionAuth ? createWebSessionStore() : null;
  const workerRegistry: WebWorkerRegistry | null = sessionAuth
    ? createWebWorkerRegistry({ identityUrl })
    : null;
  const loginRateLimiter = sessionAuth ? createLoginRateLimiter() : null;
  const authLog = (...args: unknown[]) =>
    console.log(formatLogPrefix("zcode-server:web-auth", process.pid), ...args);

  const authToken = sessionAuth ? undefined : options.authToken?.trim();
  if (sessionAuth) {
    app.use("*", async (c, next) => {
      const pathname = new URL(c.req.url).pathname;
      if (!isSessionProtectedPath(pathname)) {
        await next();
        return;
      }
      if (isCrossSiteMutation(c)) {
        return c.json({ error: "Forbidden" }, 403);
      }
      const session = sessionStore?.get(readWebSessionCookie(c));
      if (!session) {
        return c.json({ error: "Unauthorized" }, 401);
      }
      setWebAuthSession(c, session);
      await next();
    });
  } else if (authToken) {
    app.use("*", async (c, next) => {
      const pathname = new URL(c.req.url).pathname;
      const validToken = hasValidLiteToken(c, authToken);
      if (!isTokenProtectedPath(pathname) || validToken) {
        await next();
        return;
      }
      return c.json({ error: "Unauthorized" }, 401);
    });
  }

  if (sessionAuth) {
    app.post("/api/auth/login", async (c) => {
      if (!identityUrl) {
        return c.json({ error: "服务端未配置身份服务" }, 503);
      }
      if (isCrossSiteMutation(c)) {
        return c.json({ error: "Forbidden" }, 403);
      }
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return c.json({ error: "请求体必须是 JSON" }, 400);
      }
      const body =
        typeof raw === "object" && raw !== null
          ? (raw as { username?: unknown; password?: unknown })
          : {};
      const username = typeof body.username === "string" ? body.username.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!username || !password) {
        return c.json({ error: "请输入账号和密码" }, 400);
      }
      const ip = readClientIp(c) || "unknown";
      const rateKey = `${ip}:${username.toLowerCase()}`;
      if (loginRateLimiter?.isBlocked(rateKey)) {
        return c.json({ error: "登录失败次数过多，请稍后再试" }, 429);
      }
      try {
        const identity = await loginWithIdentity(identityUrl, username, password);
        const uid = identity.user.uid;
        const status = await workerRegistry!.login(uid, username, password);
        if (!status.loggedIn || status.user?.uid !== uid) {
          if (status.loggedIn) {
            await workerRegistry!.logout(uid).catch(() => undefined);
          }
          throw new IdentityLoginError(502, "企业登录身份与 Web worker 会话不一致");
        }
        loginRateLimiter?.reset(rateKey);
        const session = sessionStore!.create({
          uid,
          username,
          userAgent: c.req.header("user-agent"),
          ip,
        });
        setWebSessionCookie(c, session.sid, resolveWebSessionTtlSeconds());
        authLog("登录成功", { uid, username });
        return c.json({
          user: { uid, username },
          mustChangePassword: status.user?.mustChangePassword ?? false,
        });
      } catch (error) {
        loginRateLimiter?.recordFailure(rateKey);
        const status = error instanceof IdentityLoginError ? error.status : 502;
        authLog("登录失败", {
          uid: null,
          username,
          error: error instanceof Error ? error.message : String(error),
        });
        return c.json(
          { error: error instanceof Error ? error.message : "登录失败" },
          status === 401 || status === 403 ? status : 502,
        );
      }
    });

    app.get("/api/auth/session", async (c) => {
      const session = sessionStore?.get(readWebSessionCookie(c));
      if (!session) return c.json({ error: "Unauthorized" }, 401);
      try {
        const identity = await workerRegistry!.status(session.uid);
        if (!identity.loggedIn || identity.uid !== session.uid) {
          sessionStore?.revoke(session.sid);
          clearWebSessionCookie(c);
          return c.json({ error: "Unauthorized" }, 401);
        }
      } catch {
        return c.json({ error: "Session unavailable" }, 503);
      }
      return c.json({ user: { uid: session.uid, username: session.username } });
    });

    app.post("/api/auth/logout", async (c) => {
      const session: WebSession | null = getWebAuthSession(c);
      if (!session) return c.json({ error: "Unauthorized" }, 401);
      sessionStore?.revoke(session.sid);
      clearWebSessionCookie(c);
      if ((sessionStore?.countActiveForUid(session.uid) ?? 0) === 0) {
        await workerRegistry?.logout(session.uid).catch(() => undefined);
        await workerRegistry?.stop(session.uid);
      }
      return c.body(null, 204);
    });
  }

  app.get("/api/server-info", (c) => {
    const session = sessionAuth ? sessionStore?.get(readWebSessionCookie(c)) : null;
    return c.json({
      ...createServerInfo(options, session?.uid ?? null),
      ...(identityUrl ? { identityUrl } : {}),
    });
  });
  app.post("/api/rpc-host-capability", (c) =>
    sessionAuth ? c.json({ error: "disabled" }, 403) : c.json(hostCapabilities.issue()),
  );

  if (options.webWorker) {
    const reactorServer = services.getOptional(IReactorServerService);
    app.post("/api/internal/reactor-login", async (c) => {
      if (!reactorServer) return c.json({ error: "企业服务未装配" }, 503);
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return c.json({ error: "请求体必须是 JSON" }, 400);
      }
      const body =
        typeof raw === "object" && raw !== null
          ? (raw as { username?: unknown; password?: unknown; serverUrl?: unknown })
          : {};
      const username = typeof body.username === "string" ? body.username.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const serverUrl =
        (typeof body.serverUrl === "string" && body.serverUrl.trim()) ||
        readTrimmedEnv("REACTOR_IDENTITY_URL");
      if (!username || !password || !serverUrl) {
        return c.json({ error: "缺少登录参数" }, 400);
      }
      const webLogin = (
        reactorServer as IReactorServerService & {
          loginWithPassword?: (input: {
            serverUrl: string;
            username: string;
            password: string;
          }) => Promise<unknown>;
        }
      ).loginWithPassword;
      if (!webLogin) {
        return c.json({ error: "当前服务端不支持密码登录" }, 501);
      }
      try {
        return c.json(await webLogin.call(reactorServer, { serverUrl, username, password }));
      } catch (error) {
        return c.json(
          { error: error instanceof Error ? error.message : String(error) },
          502,
        );
      }
    });
    app.get("/api/internal/reactor-identity", async (c) => {
      if (!reactorServer) return c.json({ error: "企业服务未装配" }, 503);
      try {
        const user = await reactorServer.getSessionIdentity();
        return c.json({ loggedIn: Boolean(user), user });
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
      }
    });
    app.post("/api/internal/reactor-logout", async (c) => {
      if (!reactorServer) return c.json({ error: "企业服务未装配" }, 503);
      try {
        await reactorServer.logout();
        return c.json({ ok: true });
      } catch (error) {
        return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
      }
    });
  }

  if (sessionAuth) {
    app.use("/ws", async (c, next) => {
      if (new URL(c.req.url).pathname !== "/ws") {
        await next();
        return;
      }
      const session = getWebAuthSession(c);
      if (!session) return c.json({ error: "Unauthorized" }, 401);
      try {
        await workerRegistry!.ensure(session.uid);
        const status = await workerRegistry!.status(session.uid);
        if (!status.loggedIn || status.uid !== session.uid) {
          sessionStore?.revoke(session.sid);
          clearWebSessionCookie(c);
          return c.json({ error: "Unauthorized" }, 401);
        }
      } catch {
        return c.json({ error: "worker unavailable" }, 503);
      }
      await next();
    });
    app.get(
      "/ws",
      upgradeWebSocket((c) => {
        const session = getWebAuthSession(c);
        const worker = session ? workerRegistry!.get(session.uid) : undefined;
        if (!session || !worker) {
          return {
            onOpen(_event, ws) {
              ws.close(1011, "worker unavailable");
            },
          };
        }
        let bridge: WorkerWsBridge | null = null;
        let released = false;
        const release = (): void => {
          if (released) return;
          released = true;
          bridge?.close();
          workerRegistry!.markConnectionClosed(session.uid);
        };
        return {
          onOpen(_event, ws) {
            workerRegistry!.markConnectionOpened(session.uid);
            bridge = createWorkerWsBridge(ws, worker);
          },
          onMessage(event) {
            bridge?.send(event.data as string | ArrayBuffer | Uint8Array);
          },
          onClose() {
            release();
          },
          onError() {
            release();
          },
        };
      }),
    );
  } else {
    // 普通 `/ws` 永远是 terminal-client；浏览器/任意客户端设置旧 mode header
    // 都不能再把自己提升为 trusted host。
    app.get(
      "/ws",
      upgradeWebSocket(() => ({
        onOpen(_event, ws) {
          setupChannelServer(
            ws.raw as WebSocket,
            services,
            "web-remote-replayable",
            options.workspaceIdentityMapper,
          );
        },
      })),
    );
  }

  if (!sessionAuth) {
    installLoginUidRecorder(services);
  }
  registerUserWorkspaceRoutes(app);
  app.route("/api/space", createUserSpaceRoutes());

  const upgradeTrustedHostWebSocket = upgradeWebSocket(() => ({
    onOpen(_event, ws) {
      setupChannelServer(
        ws.raw as WebSocket,
        services,
        "desktop-continuous",
        options.workspaceIdentityMapper,
        options.topicResourcePeers,
      );
    },
  }));
  if (sessionAuth) {
    app.all("/ws/host", (c) => c.json({ error: "disabled" }, 403));
  } else {
    app.use("/ws/host", async (c, next) => {
      const capability = c.req.header(ZCODE_RPC_HOST_CAPABILITY_HEADER);
      if (!hostCapabilities.consume(capability)) {
        return c.json({ error: "Invalid or expired host capability" }, 401);
      }
      await next();
    });
    app.get("/ws/host", upgradeTrustedHostWebSocket);
  }

  const handleBotCallback = async (c: Context) => {
    const provider = c.req.param("provider") as BotProvider;
    if (!botProviders.includes(provider)) {
      return c.json({ error: `Unsupported provider: ${provider}` }, 400);
    }
    if (provider !== "webhook") {
      return c.json({ error: `Provider ${provider} does not support HTTP callbacks.` }, 400);
    }
    const botsService = services.getOptional(IBotsService);
    if (!botsService) {
      return c.json({ error: "Bots service is not available." }, 503);
    }
    const rawBodyText = await c.req.text().catch(() => "");
    let rawBody: unknown = {};
    if (rawBodyText) {
      try {
        rawBody = JSON.parse(rawBodyText) as unknown;
      } catch {
        rawBody = { payload: rawBodyText };
      }
    }
    const webhookSecret = c.req.header("x-zcode-bot-secret");
    const botId = c.req.param("botId");
    const result = await botsService.handleProviderCallbackResponse(provider, {
      ...(typeof rawBody === "object" && rawBody !== null ? rawBody : { payload: rawBody }),
      rawBody: rawBodyText,
      ...(botId ? { botId } : {}),
      ...(webhookSecret ? { webhookSecret } : {}),
    });
    const responseBody = result.responseBody ?? { ok: result.ok, replies: result.replies };
    if (result.status === 400) {
      return c.json(responseBody, 400);
    }
    if (result.status === 401) {
      return c.json(responseBody, 401);
    }
    if (result.status === 503) {
      // Bugfix：Bot 业务失败必须把可重试状态透传给 HTTP provider；返回 200 会让
      // webhook/网关误以为消息已消费，效果与提前提交 Telegram offset 相同。
      return c.json(responseBody, 503);
    }
    return c.json(responseBody, 200);
  };

  app.post("/api/bots/:provider", handleBotCallback);
  app.post("/api/bots/:provider/:botId", handleBotCallback);

  // 知识库网关：把 EvoFlow 的 `/api/knowledge/owned/*` 契约落到 Python sidecar。
  // 契约来源见 packages/server/src/knowledge/routes.ts 头部说明 —— EvoFlow 前端
  // 原生走 gatewayProxy，Web 模式即普通 HTTP，所以不必为 59 个方法写 shim。
  const knowledgeDataRoot = options.knowledgeDataRoot?.trim();
  if (knowledgeDataRoot) {
    registerKnowledgeRoutes(app, { dataRoot: knowledgeDataRoot });
  }

  // Bug 原因：旧 `/api/connect-remote` + `/ws/remote/:id` 会在 Server 内另起临时 stdio
  // runtime，绕过 R3 的 Window Host → Source Server attachment 主链；两个入口必须一起不可达。

  if (options.staticRoot?.trim()) {
    const staticRoot = options.staticRoot.trim();
    // 为什么必须压缩：Web 首屏主包是 ~7.4MB 未压缩 JS，手机端光传输 + 解析就要几十秒，
    // 表现就是「一直转圈」。文本类资源按 Accept-Encoding 走 br/gzip，实测主包降到 ~1.9MB。
    // index.html 不压缩（体积极小且必须每请求新鲜）；已压缩格式（png/woff2 等）跳过。
    const COMPRESSIBLE = new Set([".js", ".mjs", ".css", ".json", ".map", ".svg", ".txt", ".md"]);
    const compressCache = new Map<string, { br?: Buffer; gzip?: Buffer }>();
    const gzipAsync = promisify(gzip);
    const brotliAsync = promisify(brotliCompress);
    app.get("*", async (c) => {
      const pathname = new URL(c.req.url).pathname;
      const filePath = await resolveStaticFile(staticRoot, pathname, options.spaFallback ?? true);
      if (!filePath) {
        return c.notFound();
      }
      const body = await readFile(filePath);
      const ext = extname(filePath).toLowerCase();
      const headers: Record<string, string> = {
        "Cache-Control": filePath.endsWith("index.html")
          ? "no-cache"
          : "public, max-age=31536000, immutable",
        "Content-Type": staticContentType(filePath),
      };

      if (COMPRESSIBLE.has(ext) && body.byteLength > 1024) {
        const accept = c.req.header("accept-encoding") ?? "";
        const cacheKey = filePath;
        const useBr = accept.includes("br");
        const useGzip = !useBr && accept.includes("gzip");
        if (useBr || useGzip) {
          let entry = compressCache.get(cacheKey);
          if (!entry) {
            entry = {};
            compressCache.set(cacheKey, entry);
            if (compressCache.size > 512) {
              // 产物很多（数千 chunk），只缓存最近访问的，避免常驻内存过大。
              const oldest = compressCache.keys().next().value;
              if (oldest !== undefined) compressCache.delete(oldest);
            }
          }
          let payload = useBr ? entry.br : entry.gzip;
          if (!payload) {
            payload = useBr
              ? await brotliAsync(body, {
                  params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
                })
              : await gzipAsync(body, { level: 6 });
            if (useBr) entry.br = payload;
            else entry.gzip = payload;
          }
          return c.body(new Uint8Array(payload), 200, {
            ...headers,
            "Content-Encoding": useBr ? "br" : "gzip",
            Vary: "Accept-Encoding",
          });
        }
      }

      return c.body(new Uint8Array(body), 200, headers);
    });
  }

  const server = serve({ fetch: app.fetch, hostname: options.host, port }, () => {
    const address = server.address();
    const listenPort = typeof address === "object" && address ? address.port : port;
    const listenHost = options.host?.trim() || "localhost";
    log(`http://${listenHost}:${listenPort}`);
  });

  injectWebSocket(server);
  server.on("close", () => {
    sessionStore?.close();
    void workerRegistry?.stopAll();
  });

  return server;
}

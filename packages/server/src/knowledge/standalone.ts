/**
 * 知识库网关（独立模式）—— 给桌面端用的极简 HTTP server。
 *
 * ## 为什么桌面端需要这个
 *
 * Web 端的链路是 `renderer → fetch(/api/knowledge/owned/*) → Hono → sidecar`，
 * 那条 Hono 由 `entry-http.ts` 启动。**桌面端不启动 HTTP server**：它走
 * `renderer → IPC → main → stdio → agent`，根本没有 HTTP 层。
 *
 * 于是前端那 11,000 行知识库 UI（`packages/ui/src/knowledge/`）里的
 * `fetch("/api/knowledge/owned/...")` 在桌面端没有落点。
 *
 * ## 为什么不改成 IPC
 *
 * 46 个方法逐个写 IPC 通道要改前端 + preload + main 三处，且以后每加一个
 * 后端方法都要动三处。而知识库 UI 本来就按 HTTP 契约写（EvoFlow 的 Web 模式），
 * 起一个只服务知识库的本地 HTTP server 是最小改动面 —— **前端一行不改**，
 * 只把 BASE 从相对路径换成注入的绝对地址。
 *
 * ## 绑定策略
 *
 * 只监听 `127.0.0.1`，端口用 0（让操作系统分配）。这样：
 * - 不占固定端口，不与 Web 端的 3030 冲突；
 * - 不暴露到局域网（知识库是用户私有数据）；
 * - 端口随进程生命周期结束自动释放。
 *
 * 实际端口在 `listening` 回调里拿到，再注入 renderer。
 */
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";

import {
  LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER,
  type KnowledgeRuntimeModelConfig,
} from "@zcode/shared";

import { registerKnowledgeRoutes } from "./routes.js";

export interface KnowledgeGatewayHandle {
  /** 形如 `http://127.0.0.1:54321`，直接拼到前端 BASE 前。 */
  readonly baseUrl: string;
  readonly port: number;
  /** 每次启动随机生成，渲染进程与 Agent 工具必须带在请求头里。 */
  readonly token: string;
  /** 关停。幂等；进程退出时必须调用，否则 sidecar 常驻进程会残留。 */
  close(): Promise<void>;
}

export interface StartKnowledgeGatewayOptions {
  /** 知识库数据根目录（sidecar 的 --data-root）。 */
  dataRoot: string;
  /** 指定端口；默认 0 = 系统分配。测试时可传固定端口。 */
  port?: number;
  /** 指定 token；测试用。缺省随机生成。 */
  token?: string;
  /** Host 模型投影；缺席时 sidecar 仅使用环境变量。 */
  getModelConfig?: () => Promise<KnowledgeRuntimeModelConfig | null>;
}

/**
 * 启动知识库网关。只挂 `/api/knowledge/owned/*`，没有静态资源、
 * 没有 Agent 管理、没有 WebSocket —— 与 entry-http 的完整 server 完全独立。
 */
export function startKnowledgeGateway(
  options: StartKnowledgeGatewayOptions,
): Promise<KnowledgeGatewayHandle> {
  const app = new Hono();
  const token = options.token?.trim() || randomUUID();

  /**
   * CORS：渲染进程（vite dev server 或打包后的页面）与网关不同源。
   *
   * 只监听 127.0.0.1 并不能挡住浏览器：用户访问的任意网页都能向本机端口
   * 发请求。因此这里同时要求 token —— 开 CORS 是为了让本应用能读响应，
   * token 才是真正的访问边界。
   */
  app.use(
    "*",
    cors({
      origin: (origin) => origin ?? "*",
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER],
      maxAge: 600,
    }),
  );

  // 健康检查不需要 token：设置页要能在没有凭据时判断「引擎是否启动」。
  app.get("/healthz", (c) => c.json({ ok: true }));

  app.use("/api/knowledge/*", async (c, next) => {
    const provided = c.req.header(LOCAL_KNOWLEDGE_GATEWAY_TOKEN_HEADER)?.trim();
    if (provided !== token) {
      return c.json({ error: "Unauthorized: missing or invalid knowledge token", code: "UNAUTHORIZED" }, 401);
    }
    await next();
  });

  // 桌面端是单用户本地进程，不做用户鉴权：监听地址已限制在 127.0.0.1，
  // 访问边界由上面的 per-process token 保证。
  registerKnowledgeRoutes(app, {
    dataRoot: options.dataRoot,
    ...(options.getModelConfig ? { getModelConfig: options.getModelConfig } : {}),
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    const server: Server = serve(
      {
        fetch: app.fetch,
        hostname: "127.0.0.1",
        port: options.port ?? 0,
      },
      (info: AddressInfo) => {
        settled = true;
        resolve({
          baseUrl: `http://127.0.0.1:${info.port}`,
          port: info.port,
          token,
          close: () =>
            new Promise<void>((done) => {
              // 已关闭时 close() 会回调 error；统一按完成处理，保证幂等。
              server.close(() => done());
            }),
        });
      },
    ) as unknown as Server;

    // 端口被占用等启动失败会走 error 事件，必须转成 reject，
    // 否则调用方会一直等一个永远不来的回调。
    server.once("error", (error: Error) => {
      if (!settled) reject(error);
    });
  });
}

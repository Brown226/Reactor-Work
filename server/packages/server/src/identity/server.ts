/**
 * Identity 服务装配（第 1 批）：PG(schema+seed) + Hono 路由 + 监听。
 * 入口见 ../identity-entry.ts（与 gateway 各自独立入口，互不干扰）。
 */

import { serve } from "@hono/node-server";
import type { ServerType } from "@hono/node-server";
import type { Hono } from "hono";
import type { TokenClaims } from "./auth.js";
import { loadSecretKey } from "../common/secrets-crypto.js";
import { ensureAuditSchema } from "../audit/schema.js";
import { resolveAdminDist } from "./admin-static.js";
import { ensureAdminSchema } from "../gateway/admin-schema.js";
import { createAdminRoutes, readKbRetrievalConfig } from "../gateway/admin-routes.js";
import { ensureAgentsSchema } from "../agents/repo.js";
import { createAgentsRoutes } from "../agents/routes.js";
import { ensureMeteringSchema, ensureQuotaSchema } from "../metering/index.js";
import { createQuotaRoutes } from "../metering/quota-routes.js";
import { ensureDatasetsSchema } from "../datasets/repo.js";
import { createDatasetsRoutes, createServerEmbedder, type KbRoutesDeps } from "../datasets/routes.js";
import { ensureSkillsSchema } from "../skills/repo.js";
import { createSkillsRoutes } from "../skills/routes.js";
import { ensureInterfaceModeSchema } from "../interface-mode/repo.js";
import { createInterfaceModeRoutes } from "../interface-mode/routes.js";
import { createUpdatesRoutes } from "../updates/routes.js";
import { ensureUpdatesSchema } from "../updates/schema.js";
import { createFeedbackAdminRoutes } from "../feedback/routes.js";
import { ensureFeedbackSchema } from "../feedback/schema.js";
import { createStandardsAdminRoutes, createStandardsQueryRoutes } from "../standards/routes.js";
import { ensureStandardsSchema } from "../standards/schema.js";
import {
  createRuleLibraryAdminRoutes,
  createRuleLibraryQueryRoutes,
} from "../rule-libraries/routes.js";
import { ensureRuleLibrariesSchema } from "../rule-libraries/schema.js";
import {
  createTerminologyAdminRoutes,
  createTerminologyQueryRoutes,
} from "../terminology/routes.js";
import { ensureTerminologySchema } from "../terminology/schema.js";
import type { IdentityConfig } from "./config.js";
import { closeIdentityDb, createIdentityDb, ensureSchema, type IdentityDb } from "./db.js";
import { ensurePermissionsSchema } from "./permissions.js";
import { createPermissionsRoutes } from "./permissions-routes.js";
import { ensureBuiltinLocalAccounts } from "./seed.js";
import { createIdentityApp, type IdentityAppOptions } from "./routes.js";
// 托管 MCP（治理平面 P0）：注册表/relay/下发，spec 见 docs/未完成/未完成-MCP治理平面-spec-v1.md
import { createMcpRelayRoutes, createMcpRoutes, ensureMcpSchema } from "../mcp/index.js";
// 平台运营指标（双平台看板）：建表与 /admin/metrics/platform/* 路由
import { ensurePlatformMetricsSchema } from "../metrics/schema.js";
import { createPlatformMetricsRoutes } from "../metrics/routes.js";

/** 与各路由模块保持一致：claims 由 authed 中间件写入 Hono 上下文变量。 */
type AppEnv = { Variables: { claims: TokenClaims } };

export interface IdentityRuntime {
  /**
   * 监听的 server 列表（1 或 2 个）。
   *
   * 端口分离启用时是 `[用户面, 管理面]` 两个；`REACTOR_IDENTITY_ADMIN_PORT` 与
   * `REACTOR_IDENTITY_PORT` 相等时只有 1 个（保持单端口旧行为，供本地调试与既有脚本使用）。
   */
  servers: ServerType[];
  db: IdentityDb;
  cfg: IdentityConfig;
}

/**
 * 知识库向量化器的装配（KB-⑥）。
 *
 * 经**网关** `/v1/embeddings`（KB-⑤ 已落地）而不是直连上游：模型调用在本仓只有一个出口，
 * 密钥解密与审计都在网关侧，绕过去等于开第二个出口。
 *
 * 未配置 `REACTOR_GATEWAY_TOKEN` 时**不造 embedder** —— 路由会据此把向量路降级为词法，
 * 并在 `/v1/kb/health` 与检索回执的 `meta` 里如实标注（不假装已启用向量）。
 */
/**
 * 装配向量化器。`model` 由调用方传入（**库配置优先、env 兜底**的解析结果），
 * 这样「哪个模型生效」只有一处判断，不会出现「日志说 A、装配用 B」。
 */
function kbEmbedderDeps(
  model: string | undefined,
  source: "admin" | "env" | null,
): Pick<KbRoutesDeps, "embedder" | "embeddingModel" | "embeddingModelSource"> {
  /**
   * 令牌取两个名字（都要认）：
   *  - `REACTOR_GATEWAY_TOKEN` 是**调用方**约定（launch.mjs 给 sidecar 设的就是它）；
   *  - `REACTOR_DEV_TOKEN` 是**网关侧**约定（`gateway/config.ts` 用它做 dev token 校验）。
   * 本服务（identity）既是被调用方也是调用方，且容器只挂 `.env`（里面是后者）——
   * 只认前者会导致「明明配了令牌却永远降级为词法」。实测踩到过。
   */
  const token = (process.env["REACTOR_GATEWAY_TOKEN"] ?? process.env["REACTOR_DEV_TOKEN"])?.trim();
  if (token === undefined || token.length === 0) {
    // 没有网关令牌 ⇒ 造不出 embedder（向量路会如实降级为词法），但仍回报模型名与来源
    return model === undefined || model.length === 0
      ? {}
      : { embeddingModel: model, ...(source !== null ? { embeddingModelSource: source } : {}) };
  }
  /**
   * 网关地址：容器内**必须用 compose 服务名**（`gateway`），用 127.0.0.1 会打到自己身上。
   * compose 的 identity 服务已注入 `REACTOR_GATEWAY_HOST: gateway`；宿主进程场景缺省仍是回环。
   */
  const host = process.env["REACTOR_GATEWAY_HOST"]?.trim() || "127.0.0.1";
  const port = process.env["REACTOR_GATEWAY_PORT"]?.trim() || "8790";
  const effective = model === undefined || model.length === 0 ? "bge-m3" : model;
  return {
    embeddingModel: effective,
    // 兜底成 bge-m3 时来源按 env 口径（部署默认），不是管理台选的
    embeddingModelSource: model === undefined || model.length === 0 ? "env" : source ?? "env",
    embedder: createServerEmbedder({
      baseUrl: `http://${host}:${port}`,
      token,
      ...(model === undefined || model.length === 0 ? {} : { model }),
    }),
  };
}

export async function startIdentityServer(cfg: IdentityConfig): Promise<IdentityRuntime> {
  const db = createIdentityDb(cfg.dbUrl);
  // 密钥落盘主密钥（未配置则降级明文，见 secrets-crypto.ts）
  const secretKey = loadSecretKey();
  if (!secretKey) {
    console.warn("[identity] ⚠ REACTOR_SECRET_KEY 未配置：管理台密钥将以明文落库（生产必须配置 32 字节主密钥）");
  }
  await ensureSchema(db);
  await ensureAdminSchema(db, { secretKey }); // 管理台数据域（T3-1/T3-4），与 identity schema 同批初始化
  await ensureSkillsSchema(db); // Skills 技能库（S-1）
  await ensureAgentsSchema(db); // Agent 数字人（A-1）
  await ensurePermissionsSchema(db); // 权限点（U-2）
  await ensureAuditSchema(db); // 审计与用量数据域（G0）
  // 界面模式权限（编程模式受众；随 /desktop/policy 一并下发）—— 必须先于 audit 路由生效，
  // 否则 /desktop/policy 的 allowedInterfaceModes 计算会打在未建表上。
  await ensureInterfaceModeSchema(db);
  // 计量账本（额度分配 P1）：唯一写入者是 gateway 进程，建表归本启动批 ——
  // gateway 遵「不建表不迁移」纪律，冷启窗口内它的写库失败按 fail-open 降级（见方案 §6）。
  await ensureMeteringSchema(db);
  // 额度规则与告警（额度分配 P2）：含老库的 quota_alert 唯一约束迁移，见 quota-schema.ts
  await ensureQuotaSchema(db);  await ensureUpdatesSchema(db); // 软件更新产物登记（UPD）
  await ensureFeedbackSchema(db); // 反馈 / 需求工单（FBK）
  await ensureStandardsSchema(db); // 标准规范清单（STD，文件审查板块的知识依据）
  // 知识板块另外两个子域：术语白名单（TRM，建表时幂等 seed 112 条内置词条）与规范库（RUL）。
  await ensureTerminologySchema(db);
  await ensureRuleLibrariesSchema(db);
  // 平台运营指标（双平台看板）：登录时写入的 client_login 表。历史不可回溯，
  // 越早建表越早开始积累数据（口径见 metrics/schema.ts 头注）。
  await ensurePlatformMetricsSchema(db);
  // 托管 MCP 注册表（治理平面 P0）：必须先于 audit 路由生效 —— /desktop/policy 的
  // managedMcp 字段从本表组装，表缺失会让下发打在未建表上。
  await ensureMcpSchema(db);
  // 公共知识库（KB-⑥）：建表会顺带探测 pgvector 可用性 —— 不可用不阻断启动，
  // 由路由把它如实透出到 /v1/kb/health（与端上「未配置即纯词法」同口径）。
  const kbSchema = await ensureDatasetsSchema(db);
  if (!kbSchema.vectorReady) {
    console.warn("[kb] ⚠ pgvector 不可用：向量检索将降级为词法 + Node 内余弦（/v1/kb/health 会如实标注）");
  }
  await ensureBuiltinLocalAccounts(db, cfg);
  /**
   * 知识库检索配置（2026-09-19）：**库配置优先，env 兜底**。
   *
   * 为什么要有这个顺序：在此之前向量化模型只认 env（REACTOR_KB_EMBED_MODEL），
   * 管理台上配了向量模型也不生效 —— 界面成了假旋钮。现在库里选了模型就用库里的，
   * 没选才回落到 env（保持既有部署行为不被打破）。
   *
   * ⚠ 装配发生在**启动时**（embedder 是构造出来的闭包），所以改配置后需要重启 identity。
   *   管理台接口会如实返回 requiresRestart，不假装热生效。
   */
  const kbCfg = await readKbRetrievalConfig(db);
  const envEmbedModel = process.env["REACTOR_KB_EMBED_MODEL"]?.trim();
  const effectiveEmbedModel = kbCfg.embeddingEnabled && kbCfg.embeddingModel ? kbCfg.embeddingModel : envEmbedModel;
  if (kbCfg.embeddingEnabled && kbCfg.embeddingModel) {
    console.log(`[kb] 向量化模型来自管理台配置：${kbCfg.embeddingModel}`);
  } else if (envEmbedModel) {
    console.log(`[kb] 向量化模型来自环境变量（管理台未启用）：${envEmbedModel}`);
  }
  const embedSource: "admin" | "env" | null =
    kbCfg.embeddingEnabled && kbCfg.embeddingModel ? "admin" : envEmbedModel ? "env" : null;

  /**
   * 业务路由挂载。抽成独立函数是为了让「用户面 / 管理面」两个 app
   * 共用**完全相同的一份路由表**——只差入口处的 `adminSurface` 拦截。
   *
   * ⚠ 不能让用户面少挂 /admin/* 来实现隔离：`permissions.ts` 的 `syncPermissions`
   *   以实际挂载后的路由表为准清理已不存在的权限码，少挂会把 admin:* 权限点全删掉。
   */
  const mountRoutes = (app: Hono<AppEnv>) => {
    // 管理台 API（T3-1/T3-4）：挂在 authed 组之后，鉴权复用 authed 的 Bearer 中间件，
    // 路由内部仅再校验 claims.role=platform_admin。
    app.route("/", createAdminRoutes(db, { secretKey }));
    // 额度规则与告警（额度分配 P2）：新口径挂在自己的路由文件里；
    // admin-routes.ts 里旧的 /admin/quota-alerts 已移除（避免同路径双注册 —— Hono 取先注册的那条）。
    app.route("/", createQuotaRoutes(db));
    // 平台运营指标（双平台看板）：/admin/metrics/platform/*，仅 platform_admin 可见
    app.route("/", createPlatformMetricsRoutes(db));
    // Skills（S-1 管理面 /admin/skills + S-2 下发面 /me/skills）
    app.route("/", createSkillsRoutes(db));
    // Agents（A-1 管理面 /admin/agents + A-2 下发面 /me/agents）
    app.route("/", createAgentsRoutes(db));
    // 界面模式权限（/admin/interface-mode-policy；下发字段随 audit 的 /desktop/policy 走）
    app.route("/", createInterfaceModeRoutes(db));
    // 软件更新（UPD）：管理面 /admin/updates/*在这里挂（复用 authed 的 Bearer）；
    // 客户端下发面 /api/v1/releases/electron/* 由 createIdentityApp 的公开段挂（不能进 authed）。
    app.route("/", createUpdatesRoutes(db));
    // 反馈 / 需求受理（FBK）：管理面 /admin/feedback/* 挂鉴权段后复用 Bearer；
    // 客户端提交面 /api/v1/feedback/* 必须留在公开段（Reactor 用户没有官方令牌），见 feedback/routes.ts 头注。
    app.route("/", createFeedbackAdminRoutes(db));
    // 标准规范清单（STD）：管理面 /admin/standards/* + 消费面 /v1/standards/index。
    // 消费面是桌面端审查同步标准库的只读入口，只要 Bearer、不带 role 门槛（见 §4.4.3）。
    app.route("/", createStandardsAdminRoutes(db));
    app.route("/", createStandardsQueryRoutes(db));
    // 术语白名单（TRM）：管理面 /admin/terminology/* + 消费面 /v1/terminology/index。
    // 端侧把全量术语拉成内存 Set，用于**过滤**校对误报（命中即丢弃），不是检索。
    app.route("/", createTerminologyAdminRoutes(db));
    app.route("/", createTerminologyQueryRoutes(db));
    // 规范库（RUL）：管理面 /admin/rule-libraries/* + 消费面 /v1/rule-libraries/*（仅 published 库）。
    app.route("/", createRuleLibraryAdminRoutes(db));
    app.route("/", createRuleLibraryQueryRoutes(db));
    // 公共知识库（KB-⑥）：/v1/kb/* —— 鉴权与 skills/agents 同一套 claims；
    // 向量化器经网关 /v1/embeddings（KB-⑤），未配置则向量路降级为词法。
    app.route("/", createDatasetsRoutes(db, { schema: kbSchema, ...kbEmbedderDeps(effectiveEmbedModel, embedSource) }));
    // 托管 MCP（治理平面 P0）：管理面 /admin/mcp/servers* + 用户面 /desktop/mcp/*。
    // relay 凭据解密沿用启动批的 secretKey；JWT 与 access/gateway 同源（aud 隔离）。
    app.route("/", createMcpRoutes(db, { secretKey, jwtSecret: cfg.jwtSecret }));
    // 权限点（U-2）：挂载在最后 —— 扫描时读的就是「已挂载完整路由表」
    app.route(
      "/",
      createPermissionsRoutes(db, () => app.routes.map((route) => ({ method: route.method, path: route.path }))),
    );
  };

  /** 构造一个完整 app（两种面仅差 `adminSurface`，路由表完全相同）。 */
  const buildApp = (opts: IdentityAppOptions) => {
    const app = createIdentityApp(cfg, db, {
      ...opts,
      // relay 数据面挂公开段（自带 relay JWT 鉴权）：两个面都要可达（桌面端连用户面，
      // 管理端冒烟/调试连管理面），且路由表完全相同的纪律对它同样成立。
      publicRoutes: createMcpRelayRoutes(db, { secretKey, jwtSecret: cfg.jwtSecret }),
    });
    mountRoutes(app);
    return app;
  };

  const adminDist = resolveAdminDist();
  /**
   * 端口分离开关：管理端口与用户端口相同 ⇒ 退回单端口旧行为。
   *
   * 为什么要这个退路：既有本地调试、`p4-acceptance.mjs`、管理台 vite 反代都硬编码 8791，
   * 让它们全部改端口属于无收益的连带改动。部署时只要 `.env` 里把两者设成不同端口即生效。
   */
  const separated = cfg.adminPort !== cfg.port;

  const servers: ServerType[] = [];
  const userApp = buildApp({ adminSurface: !separated, ...(separated ? {} : { adminDist }) });
  servers.push(
    serve({ fetch: userApp.fetch, port: cfg.port, hostname: cfg.host }, (info) => {
      console.log(`[identity] listening on http://${cfg.host}:${info.port} (authMode=${cfg.authMode})`);
      console.log(`[identity] pg=${cfg.dbUrl}`);
      console.log(`[identity] ldap=${cfg.ldap.url} base=${cfg.ldap.baseDn} loginAttr=${cfg.ldap.loginAttr}`);
      if (separated) console.log(`[identity] 用户面：管理台与管理 API 均返回 404（管理面见 ${cfg.adminPort}）`);
    }),
  );
  if (separated) {
    // 管理面：同一进程、同一连接池、同一套 JWT；只多一个监听端口与管理台静态托管。
    const adminApp = buildApp({ adminSurface: true, adminDist });
    servers.push(
      serve({ fetch: adminApp.fetch, port: cfg.adminPort, hostname: cfg.host }, (info) => {
        console.log(`[identity] admin listening on http://${cfg.host}:${info.port}`);
        console.log(`[identity] 管理面：管理台在 /console/，GET / 会 302 过去`);
      }),
    );
  }
  return { servers, db, cfg };
}

export async function stopIdentityServer(rt: IdentityRuntime): Promise<void> {
  await closeIdentityDb(rt.db);
  await Promise.all(
    rt.servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
}

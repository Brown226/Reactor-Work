/**
 * Identity HTTP 路由（Hono，第 1 批）。
 * 结构：公开组(/auth/login|refresh|logout) + 鉴权组（Bearer access JWT，其余全部）。
 * 数据范围：platform_admin=全公司 / dept_head=本部门及子部门 / user=本人。
 */

import { Hono } from "hono";
import type { Context } from "hono";
import { decodeJwt } from "jose";
import { ADMIN_MOUNT_PREFIX, mountAdminSpa } from "./admin-static.js";
import { createAuditRoutes } from "../audit/routes.js";
import { adminAuditMiddleware } from "../audit/adminAudit.js";
import type { IdentityConfig } from "./config.js";
import type { IdentityDb } from "./db.js";
import { buildDeptTree, createDept, deleteDept, loadAllDepts, subtreeIds, updateDept } from "./depts.js";
import {
  AuthError,
  login,
  refreshTokens,
  signAccessToken,
  signGatewayTokenFor,
  verifyAccess,
  type TokenClaims,
} from "./auth.js";
import { hashPassword, validatePasswordStrength, verifyPassword } from "./passwords.js";
import { revokeAll } from "./token-service.js";
import { listSyncLogs, previewSync, runSync } from "./sync.js";
import { createReleasesPageRoutes, createUpdatesPublicRoutes } from "../updates/routes.js";
import { createFeedbackPublicRoutes } from "../feedback/routes.js";
import {
  createLocalUser,
  findUserById,
  findUserByUid,
  listUsers,
  toPublicUser,
  updateUser,
  type Role,
} from "./users.js";
// 平台指标：登录是唯一能确定「客户端类型」的采集点，双平台看板依赖这条记录
import { detectClientPlatform, recordClientLogin } from "../metrics/repo.js";

type AppEnv = { Variables: { claims: TokenClaims } };
type Ctx = Context<AppEnv>;
type RouteHandler = (c: Ctx) => Promise<Response> | Response;

const err = (c: Ctx, status: 400 | 401 | 403 | 404 | 409 | 500, message: string): Response =>
  c.json({ error: { code: String(status), message } }, status);

async function subtree(db: IdentityDb, deptId: number | null): Promise<Set<number>> {
  if (deptId === null) return new Set<number>();
  return subtreeIds(await loadAllDepts(db), deptId);
}

export interface IdentityAppOptions {
  /** 管理台 SPA 产物目录（配置则挂到 /console）；见 admin-static.ts */
  adminDist?: string;
  /**
   * 公开段额外路由（治理平面 P0 的 relay 数据面用）：挂在 authed 组**之前**，
   * 自带鉴权（relay JWT）。为什么走公开段：authed 组会把 relay 短期令牌当 access 验
   * （audience 不同）→ 一律 401；见 docs/未完成/未完成-MCP治理平面-spec-v1.md。
   */
  publicRoutes?: Hono<AppEnv>;
  /**
   * 是否作为**管理面**运行（默认 `true`，保持既有单端口行为）。
   *
   * `false` = 用户面（桌面客户端连的端口）：不挂管理台 SPA、`GET /` 不再 302 到管理台，
   * 且 `/admin/*`、`/console*` 一律 404。目的是不让普通用户从登录端口摸到管理台与管理 API。
   *
   * ⚠ 这只是**入口隔离**：两个端口共用同一个进程、同一套 JWT 密钥与鉴权。真正的防护
   *   来自部署侧把管理端口只对管理员网段开放（见 docs/已完成/已完成-管理台与用户面端口分离-spec-v1.md）。
   */
  adminSurface?: boolean;
}

export function createIdentityApp(cfg: IdentityConfig, db: IdentityDb, opts: IdentityAppOptions = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const adminSurface = opts.adminSurface !== false;

  /**
   * CORS：Web 客户端由浏览器直连身份接口（页面 3030、接口 8791），属跨源请求。
   *
   * ⚠ 必须注册在 authed 之前：浏览器先发 OPTIONS 预检，预检本身不带 Authorization；
   *   若被 `use("*")` 的 401 拦下，浏览器直接判跨域失败，登录接口永远到不了
   *   （现象就是登录页报 `fetch failed`）。桌面客户端走主进程 HTTP，不受影响。
   *
   * ⚠ 只回显白名单内的 Origin（REACTOR_ALLOWED_ORIGINS）；留空则一律不发 CORS 头，
   *   避免任意网页借用户浏览器调用身份接口。
   */
  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    if (origin && cfg.allowedOrigins.includes(origin)) {
      c.header("Access-Control-Allow-Origin", origin);
      // 浏览器登录态走 Authorization 头，不是 cookie；保留 credentials 兼容分片 cookie 场景
      c.header("Access-Control-Allow-Credentials", "true");
      c.header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      c.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
      c.header("Access-Control-Max-Age", "600");
      c.header("Vary", "Origin");
    }
    // 预检在鉴权前短路：真请求仍会带 Bearer 走 authed
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    await next();
  });

  /**
   * 用户面：管理入口一律 404，不做任何「这里有个管理台」的暗示。
   *
   * ⚠ 必须注册在**一切业务路由之前**，且命中即 `notFound()`（不能 `next()`）——
   *   否则会继续落到后面注册的 `/admin/*` 处理器上，等于没挡。
   *
   * ⚠ 不能改用「不挂 /admin/* 路由」来实现隔离：`permissions.ts` 的 `syncPermissions`
   *   以**实际挂载后的路由表**为准清理已不存在的权限码。用户面若少挂 /admin/*，
   *   管理员在管理台点一次「扫描权限点」就会把全部 `admin:*` 码删掉（实测机制见该文件注释）。
   *   故两个 app 的路由表必须完全相同，隔离只发生在请求入口。
   */
  if (!adminSurface) {
    app.use("*", async (c, next) => {
      const path = c.req.path;
      const isManagementEntry =
        path === "/" ||
        path === "/admin" ||
        path.startsWith("/admin/") ||
        path === ADMIN_MOUNT_PREFIX ||
        path.startsWith(`${ADMIN_MOUNT_PREFIX}/`);
      if (isManagementEntry) return c.notFound();
      await next();
    });
  }

  // ⚠ 必须在 authed 组之前挂载：authed 用 use("*") 挂在根上（"未登录即 401"），
  //    注册顺序在它之后的路由会被它拦掉（含静态资源）。
  const consoleMounted = adminSurface && opts.adminDist ? mountAdminSpa(app, opts.adminDist) : false;

  // 根路径：浏览器直接打开 http://<host>:<port>/ 应看到管理台，而不是 API 的 401 JSON。
  // ⚠ 用 302 跳转而不是在 `/` 就地返回 index.html：SPA 产物是**相对基址**（vite `base: "./"`），
  //    它的 assets 只在 /console/ 前缀下才能解析；就地返回 index.html 会让页面去请求 /assets/*（404）。
  // ⚠ 仅当管理台真的挂上了才跳；没挂（缺 dist）时保持原 API 语义，不把人送到 404。
  // 注：只拦 GET —— POST / 等仍落到 authed 组（401），不影响 API 客户端。
  if (consoleMounted) app.get("/", (c) => c.redirect(`${ADMIN_MOUNT_PREFIX}/`, 302));

  app.onError((e, c) => {
    if (e instanceof AuthError) return c.json({ error: { code: String(e.status), message: e.message } }, e.status);
    console.error("[identity] unhandled:", e);
    return c.json({ error: { code: "internal", message: "服务异常" } }, 500);
  });

  // ===== 公开 =====
  app.post("/auth/login", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { username?: string; password?: string } | null;
    if (!body?.username || !body.password) throw new AuthError(400, "请输入账号与密码");
    const result = await login(cfg, db, body.username, body.password);
    // 双平台看板的唯一数据来源：登录成功即落一条平台记录。
    // 判定顺序与降级规则见 metrics/repo.detectClientPlatform；这里只负责取请求上下文。
    // 记录失败绝不能让登录失败——指标是旁路观测，不是登录的前置条件。
    const userAgent = c.req.header("user-agent") ?? null;
    const detected = detectClientPlatform({
      clientHeader: c.req.header("x-reactor-client"),
      userAgent: userAgent ?? undefined,
    });
    void recordClientLogin(db, {
      uid: result.user.uid,
      deptId: result.user.dept?.id ?? null,
      deptPath: result.user.dept?.path ?? null,
      platform: detected.platform,
      clientVersion: detected.clientVersion,
      userAgent,
      ip: c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || null,
    }).catch((error: unknown) => {
      console.warn("[identity] 记录登录平台指标失败（不影响登录）:", error);
    });
    return c.json(result);
  });

  app.post("/auth/refresh", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { refreshToken?: string } | null;
    if (!body?.refreshToken) throw new AuthError(400, "缺少 refreshToken");
    return c.json(await refreshTokens(cfg, db, body.refreshToken));
  });

  // 软件更新下发面（UPD）：桌面客户端取 manifest 时**不带 Authorization**，
  // 因此必须挂在 authed 组之前 —— 挂到它之后会被 use("*") 拦成 401（详见 updates/routes.ts 头注）。
  app.route("/", createUpdatesPublicRoutes(db));

  // 用户下载面（UPD）：`GET /download` 下载页 + `GET /api/v1/releases/published` 版本列表。
  // 面向**还没装客户端**的普通用户，同样必须公开（目标用户没有账号）。详见 updates/routes.ts。
  app.route("/", createReleasesPageRoutes(db));

  // 反馈 / 需求提交面（FBK）：桌面端「问题上报」「给产品提需求」落库。
  // 不进鉴权组 —— Reactor 用户只有企业账号，客户端打出去的是官方 zcodejwttoken，强制校验会 401。
  // 但**能验过**的令牌仍然用来填报告人展示名，所以这里把 verifyAccess 作为可选依赖传进去。
  app.route(
    "/",
    createFeedbackPublicRoutes(db, { verifyOptionalToken: (token) => verifyAccess(cfg, token) }),
  );

  // 托管 MCP relay 数据面（治理平面 P0）：挂公开段 + 自带 aud=mcp-relay 短期令牌鉴权。
  // 不能进 authed 组：authed 会把 relay 令牌当 access 验 → 一律 401（装配序与 updates/feedback 同理）。
  if (opts.publicRoutes) app.route("/", opts.publicRoutes);

  // ===== 鉴权组 =====
  const authed = new Hono<AppEnv>();
  authed.use("*", async (c, next) => {
    const header = c.req.header("authorization");
    const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
    if (!token) return c.json({ error: { code: "unauthorized", message: "未登录" } }, 401);
    const claims = await verifyAccess(cfg, token);
    if (!claims) return c.json({ error: { code: "unauthorized", message: "令牌无效或已过期" } }, 401);
    c.set("claims", claims);
    // 滑动续签（T3-2）：access 剩余有效期 < 5 分钟 → 同 claims 签发新 token 放入 x-new-token。
    let renewed: string | null = null;
    try {
      const payload = decodeJwt(token);
      const exp = typeof payload.exp === "number" ? payload.exp : 0;
      if (exp - Math.floor(Date.now() / 1000) < 5 * 60) renewed = await signAccessToken(cfg, claims);
    } catch {
      renewed = null;
    }
    await next();
    if (renewed) c.res.headers.set("x-new-token", renewed);
  });

  // 管理操作审计兜底（洞①）：紧随 Bearer（claims 已就绪）、先于一切被挂路由注册。
  // 经 app.route("/", authed) 复制到根后，同样覆盖 identity/server.ts 里后挂的 /admin/*、
  // /v1/kb/* 等管理面——与 Bearer 覆盖管理面是同一套注册序机制。范围与去重见 audit/adminAudit.ts。
  authed.use("*", adminAuditMiddleware(db));

  // 登出（鉴权）：服务端吊销该用户全部 refresh token。
  authed.post("/auth/logout", async (c) => {
    await revokeAll(db, c.get("claims").sub);
    return c.json({ ok: true });
  });

  /**
   * B2：以 access 令牌换取**网关令牌**（aud=gateway）。
   * 桌面端/sidecar 拿它去调模型网关，网关据此识别调用者（审计/计量归属）。
   * 不做服务端存储：短生命周期、与 access 同 claims，过期即失效。
   */
  authed.post("/auth/gateway-token", async (c) => {
    const claims = c.get("claims");
    const token = await signGatewayTokenFor(cfg, claims);
    return c.json({
      token,
      audience: "gateway",
      expiresIn: cfg.gatewayTokenTtlSeconds,
      subject: { sub: claims.sub, name: claims.name, role: claims.role, deptId: claims.deptId },
    });
  });

  authed.get("/me", async (c) => {
    const me = await findUserByUid(db, c.get("claims").sub);
    if (!me) return err(c, 404, "用户不存在");
    const scope =
      me.role === "platform_admin"
        ? { kind: "all" as const }
        : me.role === "dept_head"
          ? { kind: "dept" as const, path: me.deptPath }
          : { kind: "self" as const };
    return c.json({ user: toPublicUser(me), scope });
  });

  /**
   * 自助修改密码（桌面端强制改密弹窗与「设置 → 账号」共用）。
   *
   * 三条边界，缺一条就是漏洞：
   *  - 必须校验原密码：否则持有一个有效 access token 就能改掉该账号密码（令牌泄露/CSRF 面）；
   *  - source=ad 的域账号密码归域控，平台无权也不应改 → 明确拒绝并指路，不静默成功；
   *  - 新密码过强度关后才清 must_change_password：否则"改了个 123 也算完成强制改密"，
   *    下一次登录又被要求改，用户会以为功能坏了。
   */
  authed.post("/auth/change-password", async (c) => {
    const me = await findUserByUid(db, c.get("claims").sub);
    if (!me) return err(c, 404, "用户不存在");
    if (me.source !== "local" || !me.passwordHash) {
      return err(c, 403, "域账号密码由域控管理，请联系 IT 修改");
    }
    const body = (await c.req.json().catch(() => null)) as {
      oldPassword?: string;
      newPassword?: string;
    } | null;
    if (!body?.oldPassword || !body?.newPassword) throw new AuthError(400, "请填写原密码与新密码");
    if (!verifyPassword(body.oldPassword, me.passwordHash)) throw new AuthError(401, "原密码不正确");
    if (body.newPassword === body.oldPassword) throw new AuthError(400, "新密码不能与原密码相同");
    const weak = validatePasswordStrength(body.newPassword);
    if (weak) throw new AuthError(400, weak);
    const updated = await updateUser(db, me.id, {
      passwordHash: hashPassword(body.newPassword),
      mustChangePassword: false,
    });
    return c.json({ user: updated ? toPublicUser(updated) : null });
  });

  authed.get("/me/nav", (c) => {
    // 管理台菜单授权（迁移清单 T1-3）：服务端下发当前角色可见的导航 key，
    // 前端 menu.tsx 仅据此过滤渲染（标题/图标/分组仍归前端）。
    const role = c.get("claims").role;
    // D1（合并页）：用户管理（表）与组织管理（树）已并为一页，导航 key 两行合一。
    // ⚠ 本段会被 t187 按**源码字面量**扫描（不看注释），所以这里刻意不写旧的 key 字面量。
    // 页面内再按 `blocksFor(role)` 分左右两块渲染（看用户 ≠ 能改组织）。
    const keys =
      role === "platform_admin"
        ? [
            // 2026-09-19：模型供应商与模型管理合并为一页「模型与供应商」（/providers），
            // 因此这里只剩一个模型相关 key。
            // ⚠ 本段被 t187 按**源码字面量**扫描（它读的是原始文件、**不剥注释**），
            //   所以注释里绝对不能出现已删除的 key 字面量（写了就会被判成多发了一个 key）。
            // 2026-09-19：密钥管理页已下线（不要再下发它的 key —— 前端已无菜单项，
            // 多发一个 key 会被 t187 的「没有多余 key」断言抓住）。
            "overview", "org-users", "roles", "providers", "usage",
            // 双平台运营看板（/platform）：与 menu.tsx 的 "platform-ops" 逐项对齐，
            // 指标接口仅 platform_admin 可见，故不下发给 dept_head。
            "platform-ops",
            // 导航 key 必须与 packages/admin/src/menu.tsx 逐项对齐：此处漏一个 key，
            // 对应页面即使写好了也**永远不会出现在菜单里**（t186 会断言这条）。
            // 注：界面模式权限页（编程模式受众）的键名为 "interface-mode"（连字符，与 menu.tsx 一致）。
            // 2026-11-21：统一工具目录规划页已移除（工具治理归 MCP 服务页），同步去掉其 key。
            "interface-mode",
            "kb", "terms", "rule-libraries", "standards", "skills", "skill-bundles", "agents", "mcp", "apps", "synclogs", "updates", "feedback", "audit", "account",
          ]
        : role === "dept_head"
          ? ["overview", "org-users", "roles", "audit", "account"]
          : ["account"];
    return c.json({ keys });
  });

  authed.get("/depts/tree", async (c) => {
    const claims = c.get("claims");
    if (claims.role === "user") return err(c, 403, "无权查看组织");
    const all = await loadAllDepts(db);
    if (claims.role === "dept_head") return c.json({ tree: buildDeptTree(all, claims.deptId ?? undefined) });
    return c.json({ tree: buildDeptTree(all) });
  });

  authed.get("/users", async (c) => {
    const claims = c.get("claims");
    if (claims.role === "user") {
      const me = await findUserByUid(db, claims.sub);
      return c.json({ users: me ? [toPublicUser(me)] : [], total: me ? 1 : 0 });
    }
    const q = c.req.query("q")?.trim() || undefined;
    // 部门筛选（合并页「组织与用户」用：左树选节点 → 右表只列该部门的人）。
    // 「含下级成员」由**前端**用已加载的树算出子树 id 列表传进来，服务端不重复查树。
    const deptRaw = c.req.query("deptIds");
    // ⚠ 三态，别把 `deptIds=`（空值）当成「没传筛选」：显式传了筛选就必须 fail-closed，
    //   否则「子树为空」会被悄悄放大成全公司 —— 那就是越权展示。空字符串 ⇒ `[""]` ⇒ 剔干净 ⇒ 空集。
    const requested = deptRaw !== undefined
      ? deptRaw
          .split(",")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0)
      : undefined;
    // 注：`listUsers` 的 deptIds 是 **Set<number>** 而不是数组 —— 第一版按数组写，服务端 tsc 当场报了。
    let deptIds: Set<number> | undefined;
    if (claims.role === "dept_head") {
      // 幂级不放大：请求的部门必须落在**自己**的范围内才生效（求交）；越界则交集为空 ⇒ 返回空，不报错也不放行。
      const allowed = await subtree(db, claims.deptId);
      deptIds = requested !== undefined ? new Set([...allowed].filter((id) => requested.includes(id))) : allowed;
    } else {
      deptIds = requested !== undefined ? new Set(requested) : undefined;
    }
    const roleRaw = c.req.query("role");
    const role: Role | undefined = roleRaw === "platform_admin" || roleRaw === "dept_head" || roleRaw === "user" ? roleRaw : undefined;
    const statusRaw = c.req.query("status");
    const status = statusRaw === "active" || statusRaw === "disabled" ? statusRaw : undefined;
    const rows = await listUsers(db, { deptIds, role, status, q });
    return c.json({ users: rows.map(toPublicUser), total: rows.length });
  });

  const createUser: RouteHandler = async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      uid?: string;
      name?: string;
      email?: string;
      password?: string;
      role?: Role;
      departmentId?: number | null;
    } | null;
    if (!body?.uid || !body.name || !body.password) throw new AuthError(400, "uid/name/password 必填");
    if (!/^[a-zA-Z0-9._-]{2,64}$/.test(body.uid)) throw new AuthError(400, "uid 仅允许字母数字._-（2-64）");
    // 新建用户同样走强度关（原来是只查长度 ≥8），并强制首次登录改密：
    // 否则管理员随手设的弱口令会长期留存，且用户永远不会被要求改。
    const weakNew = validatePasswordStrength(body.password);
    if (weakNew) throw new AuthError(400, weakNew);
    const role: Role = body.role ?? "user";
    if (role !== "user" && role !== "dept_head" && role !== "platform_admin") throw new AuthError(400, "role 非法");

    // 角色门槛（与 patchUser 同一套规则）：普通用户不得建号；部门负责人只能在本部门及以下
    // 建**普通用户**，且部门必须落在自己子树内。
    // ⚠ 反例：不判 role 时任何登录用户都能 POST /users 建一个 platform_admin 提权（2026-10-08 实测 201）。
    const claims = c.get("claims");
    const departmentId = body.departmentId ?? null;
    if (claims.role === "user") return err(c, 403, "无权创建用户");
    if (claims.role === "dept_head") {
      if (role !== "user") return err(c, 403, "部门负责人只能创建普通用户");
      // departmentId 为空视为建在自己部门下；显式指定的必须落在子树内，否则是跨部门建号。
      const target = departmentId ?? claims.deptId ?? null;
      const allowed = await subtree(db, claims.deptId);
      if (target === null || !allowed.has(target)) return err(c, 403, "只能在本部门及以下创建用户");
    }
    try {
      const u = await createLocalUser(db, {
        uid: body.uid,
        name: body.name,
        email: body.email ?? null,
        role,
        departmentId,
        passwordHash: hashPassword(body.password),
        mustChangePassword: true,
      });
      return c.json({ user: toPublicUser(u) }, 201);
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw new AuthError(409, "登录账号已存在");
      throw e;
    }
  };

  const patchUser: RouteHandler = async (c) => {
    const id = Number(c.req.param("id"));
    const target = Number.isInteger(id) ? await findUserById(db, id) : null;
    if (!target) return err(c, 404, "用户不存在");
    const claims = c.get("claims");
    const body = (await c.req.json().catch(() => null)) as {
      role?: Role;
      status?: "active" | "disabled";
      departmentId?: number | null;
      name?: string;
      email?: string | null;
      password?: string;
    } | null;
    if (!body) throw new AuthError(400, "请求体非法");

    if (claims.role === "user") return err(c, 403, "无权修改用户");
    if (claims.role === "dept_head") {
      const ids = await subtree(db, claims.deptId);
      if (!ids.has(target.id)) return err(c, 403, "只能管理本部门及以下用户");
      if (target.role === "platform_admin" || body.role || body.departmentId !== undefined || body.password) {
        return err(c, 403, "部门负责人不能改角色/部门/密码或处理管理员");
      }
    }
    // PATCH 带 password 是既有能力（管理台可能仍在用），但同样要过强度关并强制下次改密，
    // 否则会出现"管理员设了个弱口令却不用改"的长期留存账号。
    if (body.password) {
      const weak = validatePasswordStrength(body.password);
      if (weak) throw new AuthError(400, weak);
    }
    const updated = await updateUser(db, target.id, {
      role: body.role,
      status: body.status,
      departmentId: body.departmentId,
      name: body.name,
      email: body.email,
      passwordHash: body.password ? hashPassword(body.password) : undefined,
      mustChangePassword: body.password ? true : undefined,
    });
    return c.json({ user: updated ? toPublicUser(updated) : null });
  };

  const disableUser: RouteHandler = async (c) => {
    const id = Number(c.req.param("id"));
    const target = Number.isInteger(id) ? await findUserById(db, id) : null;
    if (!target) return err(c, 404, "用户不存在");
    const claims = c.get("claims");
    if (claims.role === "user") return err(c, 403, "无权停用用户");
    if (claims.role === "dept_head") {
      const ids = await subtree(db, claims.deptId);
      if (!ids.has(target.id) || target.role === "platform_admin") return err(c, 403, "无权停用该用户");
    }
    const updated = await updateUser(db, target.id, { status: "disabled" });
    return c.json({ user: updated ? toPublicUser(updated) : null });
  };

  const sync: RouteHandler = async (c) => {
    if (c.get("claims").role !== "platform_admin") return err(c, 403, "仅平台管理员可触发同步");
    if (c.req.query("preview") === "1") return c.json({ diff: await previewSync(db, cfg) });
    return c.json({ result: await runSync(db, cfg) });
  };

  const syncLogs: RouteHandler = async (c) => {
    if (c.get("claims").role !== "platform_admin") return err(c, 403, "仅平台管理员可查看");
    return c.json({ logs: await listSyncLogs(db) });
  };

  // ---- U-1 部门 CRUD（仅平台管理员；结构变更不写回 AD） ----
  /** 仓储层抛的是可读业务错误 → 统一转 400，便于前端直接展示 */
  const deptOp = async (c: Ctx, fn: () => Promise<unknown>): Promise<Response> => {
    if (c.get("claims").role !== "platform_admin") return err(c, 403, "仅平台管理员可调整组织");
    try {
      return c.json((await fn()) as Record<string, unknown>);
    } catch (e) {
      if (e instanceof AuthError) throw e;
      throw new AuthError(400, e instanceof Error ? e.message : String(e));
    }
  };

  authed.post("/depts", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { parentId?: number | null; name?: string } | null;
    if (!body || typeof body.name !== "string") throw new AuthError(400, "name 必填");
    const parentId = body.parentId === undefined || body.parentId === null ? null : Number(body.parentId);
    if (parentId !== null && !Number.isInteger(parentId)) throw new AuthError(400, "parentId 非法");
    return deptOp(c, async () => ({ dept: await createDept(db, { parentId, name: body.name! }) }));
  });

  authed.patch("/depts/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) throw new AuthError(400, "id 非法");
    const body = (await c.req.json().catch(() => null)) as { name?: string; parentId?: number | null } | null;
    if (!body) throw new AuthError(400, "请求体非法");
    const patch: { name?: string; parentId?: number | null } = {};
    if (body.name !== undefined) {
      if (typeof body.name !== "string") throw new AuthError(400, "name 非法");
      patch.name = body.name;
    }
    if (body.parentId !== undefined) {
      if (body.parentId !== null && !Number.isInteger(Number(body.parentId))) throw new AuthError(400, "parentId 非法");
      patch.parentId = body.parentId === null ? null : Number(body.parentId);
    }
    return deptOp(c, async () => ({ dept: await updateDept(db, id, patch) }));
  });

  authed.delete("/depts/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) throw new AuthError(400, "id 非法");
    return deptOp(c, async () => {
      await deleteDept(db, id);
      return { ok: true };
    });
  });

  authed.post("/users", createUser);
  authed.patch("/users/:id", patchUser);
  /**
   * 管理员重置密码：规则**固定**为 `<uid>@123`，服务端自行计算，不接受前端传密码。
   *
   * 为什么不复用 PATCH 的 password 字段：那条路允许传任意口令，而"重置"的语义是
   * 「回到可预期的初始值 + 强制下次登录改密」。单独一个路由让规则只存在于服务端一处，
   * 前端没有覆盖它的能力，也不会出现"重置成了另一个弱口令"。
   *
   * 返回 initialPassword 仅供管理台提示"已重置为 xxx@123"——这是公开规则，不是机密。
   */
  authed.post("/users/:id/reset-password", async (c) => {
    const id = Number(c.req.param("id"));
    const target = Number.isInteger(id) ? await findUserById(db, id) : null;
    if (!target) return err(c, 404, "用户不存在");
    const claims = c.get("claims");
    if (claims.role === "user") return err(c, 403, "无权重置密码");
    if (claims.role === "dept_head") {
      const ids = await subtree(db, claims.deptId);
      if (!ids.has(target.id) || target.role === "platform_admin") return err(c, 403, "无权重置该用户密码");
    }
    // 域账号的密码在 LDAP 里，平台改写不了；给可操作的下一步，而不是笼统的"失败"。
    if (target.source !== "local") {
      return err(c, 409, "该账号为域账号，密码由域控管理；如需平台代管请先转为本地账号");
    }
    const initial = `${target.uid}@123`;
    const updated = await updateUser(db, target.id, {
      passwordHash: hashPassword(initial),
      mustChangePassword: true,
    });
    return c.json({ user: updated ? toPublicUser(updated) : null, initialPassword: initial });
  });
  authed.post("/users/:id/disable", disableUser);
  authed.post("/auth/sync", sync);
  authed.get("/auth/sync/logs", syncLogs);

  // G0 数据面（审计上报/查询、用量聚合、策略下发）：挂进 authed 组，
  // 复用其 Bearer 中间件，因此 audit 路由内部不再自带 use("*")（避免拦掉后续挂载的路由）。
  authed.route("/", createAuditRoutes(db));

  app.route("/", authed);
  return app;
}

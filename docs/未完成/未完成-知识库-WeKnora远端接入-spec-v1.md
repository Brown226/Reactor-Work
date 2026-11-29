# 知识库 · WeKnora 远端接入与无感登录 Spec

> 状态：P0 已实现并联调通过（2026-11-27 复核；原写「设计定稿，待实现」已过期）。P1 旧链路退役未做（`knowledge-sidecar`、`packages/server/src/knowledge`、`packages/ui/src/knowledge` 仍在），部门映射未做。

状态：设计定稿，待实现｜适用范围：桌面端知识库展示与 Agent 检索｜维护者：待定

上游服务：`psar-smart-review`（WeKnora v0.9.0 二次开发，Go + Vue），部署在企业服务器。
本仓角色：**只做连接器与展示外壳**，不承载知识库引擎。

> **与旧方案的关系**：本文档取代 `未完成-知识库-sidecar-与检索链路-spec-v1.md` 的
> 「本地 Python sidecar 引擎」路线。旧路线把解析/分块/索引/检索全部做在客户端本地，
> 与「知识库部署在服务器、多用户共享」的产品定位冲突，且引入了 EvoFlow 派生代码的
> 许可风险。新路线改为：引擎留在服务器（WeKnora），客户端只做认证桥接与展示。

---

## 1. 背景与约束

### 1.1 产品背景

- Reactor 打包为**桌面端分发**（Electron），用户安装在自己机器上。
- WeKnora 部署在**企业服务器**，是知识库的唯一 owner。
- 用户**不应感知**知识库是另一个系统：不要二次登录、不要跳浏览器。

### 1.2 已核实的上游事实（psar-smart-review v0.9.0）

| 事实 | 证据 |
| --- | --- |
| 建号接口 `POST /api/v1/system/admin/users/create`，**幂等**（邮箱已存在返回既有用户） | `internal/handler/system.go:1744`、`:1768-1781` |
| 建号需 **SystemAdmin** 身份，且 **API key 一律被拒**（只认 JWT） | `internal/router/routes_auth_tenant.go:296-311` |
| 登录 `POST /api/v1/auth/login`，需 email + password，返回 `token` + `refresh_token` | `internal/handler/auth.go:259-301` |
| 刷新 `POST /api/v1/auth/refresh`；校验 `GET /api/v1/auth/validate` | `internal/router/routes_auth_tenant.go:232-233` |
| 前端凭据存 `localStorage.weknora_token` / `weknora_refresh_token`，401 自动 refresh | `frontend/src/utils/request.ts:74-95`、`router/index.ts:289-302` |
| 前端可子路径部署（`import.meta.env.BASE_URL` 已支持反代） | `frontend/src/utils/api-base.ts` |
| 多租户：JWT 内含 tenant，请求带 `X-Tenant-ID` 切换激活空间 | `frontend/src/utils/request.ts:97-107` |
| MCP server 自带，支持 stdio/SSE/HTTP，只需 `WEKNORA_BASE_URL` + `WEKNORA_API_KEY` | `mcp-server/weknora_mcp_server.py:31-32,1135-1185` |
| API Key **不绑用户**（无 UserID 字段），只绑 tenant + KB 白名单 | `internal/types/tenant_api_key.go:18-38` |

### 1.3 关键约束

1. **按用户/部门隔离是硬需求** → 不能共用一个 API Key，必须让每个 Reactor 用户
   在 WeKnora 侧是独立用户。
2. **建号需要 SystemAdmin JWT** → 桌面端必须持有一个管理员凭据，且该凭据不能进前端代码。
3. **用户不能二次登录** → 主进程代为完成「建号 → 登录 → 取 token → 注入 WebView」。

---

## 2. 目标与非目标

### 2.1 目标

1. 用户首次打开知识库，**零输入**即进入已登录的 WeKnora 界面。
2. 每个 Reactor 用户映射为独立 WeKnora 用户（邮箱为映射键），支持按人/部门隔离。
3. Agent 通过 MCP 检索知识库，引用可落回原文。
4. 凭据只存在于主进程与 OS 安全存储，渲染进程与前端代码不可见。

### 2.2 非目标

- 不在客户端实现解析/分块/索引/检索（那是 WeKnora 的职责）。
- 不改 WeKnora 源码（纯外部接入；若确需改动另行立项）。
- 不做 WeKnora 的用户/租户管理界面（用 WeKnora 自带管理页）。

---

## 3. 分层与状态所有权

```text
┌─────────────────────────────────────────────────────────────┐
│ Renderer（React）                                            │
│  · 知识库入口：只发「打开知识库」意图 + 展示 WebContentsView   │
│  · 不接触任何 WeKnora 凭据                                    │
└──────────────────────────┬──────────────────────────────────┘
                           │ IPC（无凭据，只有意图）
┌──────────────────────────▼──────────────────────────────────┐
│ Main 进程                                                    │
│  · WeKnoraAuthService —— 唯一 owner：管理员凭据、用户 token   │
│  · KnowledgeViewController —— WebContentsView 生命周期       │
│  · 注入：did-finish-load 时写 localStorage token             │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTPS
┌──────────────────────────▼──────────────────────────────────┐
│ WeKnora（服务器）                                             │
│  · 唯一 owner：知识库、文档、分块、向量、用户、租户、权限       │
└─────────────────────────────────────────────────────────────┘
```

**状态所有权铁律**：

| 状态 | 唯一 owner | 说明 |
| --- | --- | --- |
| 管理员凭据（SystemAdmin） | Main 进程 + OS 安全存储 | 绝不进 renderer，绝不落日志 |
| 用户 token / refresh token | Main 进程内存 + 加密持久化 | 按 Reactor userId 索引 |
| WeKnora 用户身份映射 | Main 进程（邮箱为键） | `reactorUserId → weknoraEmail` |
| 知识库内容与权限 | WeKnora | 客户端不缓存、不复制 |
| WebView 展示状态 | Renderer（仅 UI 局部） | 不承载业务事实 |

---

## 4. 认证桥接设计

### 4.0 用户身份来源（已定：复用现有企业登录）

**桌面端本来就有企业登录**：`packages/ui/src/EnterpriseLoginScreen.tsx` 是产品唯一登录入口，
登录态由 `IReactorServerService` 在 host 侧独占持有，UI 通过 `useReactorServer()`
读 `status.user`。临时关闭的只是 `Root.tsx` 里「登录态失效强制回登录页」那段
（注释标着「本地免登录改造」），登录能力本身完好。

因此不需要新增登录流程，直接复用：

| 字段 | 来源 | 用途 |
| --- | --- | --- |
| `uid` | `ReactorServerStatus.user.uid` | 建号映射键（唯一、稳定） |
| `deptId` | `user.deptId` | 部门 id，用于将来在 WeKnora 侧建组织 |
| `deptPath` | `user.deptPath`（如 `集团/技术中心/平台组`） | 同上，可读形式 |

`ReactorServerUserInfo` 定义见 `packages/services/src/reactor-server/reactorServer.ts:25-36`。

WeKnora 建号的映射规则：

```text
weknoraUsername = "reactor_" + uid           // 超长时截断 + 稳定哈希后缀（≤50 字符）
weknoraEmail    = uid + "@reactor.local"     // WeKnora 只校验格式，不做投递
weknoraPassword = 主进程生成的随机强密码，safeStorage 加密持久化
```

**为什么仍需要构造邮箱**：WeKnora 的 `AdminCreateUserRequest` 只有
`username` / `email` / `password` 三个字段，email 是必填的唯一键；企业服务端不提供
email（`ReactorServerUserInfo` 只有 uid/name/role/dept*），所以用保留域名
`@reactor.local` 构造，明确表达「非真实邮箱」。

**部门信息的落点**：WeKnora 建号接口不接受部门字段，所以 `deptId`/`deptPath`
只写进本地状态记录（用于诊断与将来在 WeKnora 侧建组织/知识库授权）。
**当前「按部门隔离」通过 WeKnora 自己的知识库授权实现，不依赖本端建号。**

**同 uid 跨设备**：同一企业账号在多台机器登录会映射到同一个 WeKnora 用户，
符合「按人隔离」语义。

### 4.1 前置：管理员凭据

企业部署时在 Reactor 配置中提供一份 WeKnora **SystemAdmin 账号**（邮箱+密码），
存放于 OS 安全存储（Windows DPAPI / macOS Keychain / Linux Secret Service），
通过 `IPlatformService` 的凭据接口读写，不写配置文件明文。

### 4.2 首次登录流程

```text
用户点「知识库」
  │
  ├─ Main: 查本地是否有该用户的有效 token？
  │    ├─ 有且未过期 → 直接注入，加载页面
  │    └─ 无/过期 → 继续
  │
  ├─ Main: 用管理员凭据 POST /auth/login → adminToken
  │
  ├─ Main: POST /system/admin/users/create
  │        { username: <derived>, email: <reactorUserEmail>, password: <random> }
  │    ├─ 201 → 新用户，记住生成的密码（加密存）
  │    └─ 200 且 idempotent → 用户已存在（说明之前建过）
  │
  ├─ Main: POST /auth/login { email, password }
  │    ├─ 成功 → accessToken + refreshToken
  │    └─ 失败（密码不符，如管理员重置过）
  │         → 用管理员凭据 POST /system/admin/users/reset-password
  │         → 重试一次登录
  │
  ├─ Main: 缓存 token（内存 + 加密持久化，按 reactorUserId 索引）
  │
  └─ Main: 创建/复用 WebContentsView，加载 WeKnora 前端
           → did-finish-load 后 executeJavaScript 注入：
             localStorage.setItem('weknora_token', <token>)
             localStorage.setItem('weknora_refresh_token', <refresh>)
             localStorage.setItem('weknora_selected_tenant_id', <tenant>)
           → reload 使前端路由守卫读到新 token
```

### 4.3 token 续期

WeKnora 前端自身会在 401 时调 `/auth/refresh`，但它的 refresh 结果只写自己的
localStorage。为了让主进程与页面状态一致：

- 主进程监听 `did-finish-load` 与周期性校验（`GET /auth/validate`）；
- token 临近过期时，主进程用 refreshToken 换新并重新注入；
- refresh 也失效时，重走 4.2 的登录流程（不需要用户输入，因为密码在主进程加密存储）。

### 4.4 失败语义（不静默降级）

| 情况 | 行为 |
| --- | --- |
| 管理员凭据缺失/失效 | 展示明确错误「知识库管理员凭据未配置或已失效」，并给配置入口 |
| WeKnora 不可达 | 展示「知识库服务不可用」，不阻塞对话主流程 |
| 建号被拒（权限不足） | 展示原始错误码与原因，不吞异常 |
| 注入后仍跳登录页 | 视为失败，展示诊断信息（token 是否写入、租户是否正确） |

---

## 5. 展示层设计

### 5.1 为什么用 WebContentsView 而不是 iframe

- 桌面端主进程对 view 有完全控制权，可 `executeJavaScript` 注入 localStorage；
- iframe 跨源无法写入目标站的 localStorage，方案不成立；
- 复用本仓已有的 `WebContentsView` 基础设施（`browserView/`）。

### 5.2 视图生命周期

- 懒创建：首次打开知识库时才建 view；
- 独立 session partition（`persist:weknora`），与浏览器标签页隔离；
- 切换离开时**不销毁**（保留登录态与滚动位置），空闲超时后回收；
- 应用退出时统一销毁。

### 5.3 与主界面的关系

知识库作为一个**主区域视图**（类似现有浏览器面板），不是弹窗、不是新窗口：

- 侧栏有入口；
- 打开后占据主内容区；
- 顶部提供「刷新 / 在浏览器打开 / 重登」三个动作。

---

## 6. Agent 检索（MCP）

### 6.1 接入方式

Reactor 作为 MCP client 启动 `weknora_mcp_server.py`：

- 传输：stdio（本地子进程）优先；服务器侧也可用 HTTP；
- 配置：`WEKNORA_BASE_URL`、`WEKNORA_API_KEY`。

### 6.2 权限一致性（待决）

MCP server 只支持单一 API Key，**不绑用户**。这意味着：

- 方案 A：全局一个 Key（简单，但 Agent 检索无法按人隔离）；
- 方案 B：按当前用户动态注入不同 Key（需要 WeKnora 侧按人发 Key，成本高）；
- 方案 C：Agent 检索走 WeKnora 的 `assertion`/JWT 透传（需确认 WeKnora 是否支持）。

**当前决策**：先按方案 A 跑通，把「Agent 检索按人隔离」列为已知限制，
在 `docs` 与 UI 上如实说明；后续若业务要求再升级到 B/C。

---

## 7. 验收场景

| 编号 | 场景 | 期望 |
| --- | --- | --- |
| A1 | 首次打开知识库 | 无任何输入，3 秒内进入已登录的 WeKnora 界面 |
| A2 | 同一用户第二次打开 | 直接进入，不重复建号/登录 |
| A3 | 换一个 Reactor 用户 | 在 WeKnora 中是另一个用户，看到各自授权的库 |
| A4 | token 过期 | 自动续期，用户无感 |
| A5 | 管理员密码被改 | 自动重置该用户密码并重登，用户无感 |
| A6 | WeKnora 宕机 | 明确提示不可用，对话功能不受影响 |
| A7 | Agent 检索 | 能列出知识库、命中片段、引用可定位 |
| A8 | 检查凭据泄漏 | renderer、日志、崩溃报告中均无 token/密码 |

---

## 8. 实施阶段

| 阶段 | 内容 | 依赖 |
| --- | --- | --- |
| P0-1 | Main 进程 `WeKnoraAuthService`（建号/登录/续期/加密存储） | 管理员凭据配置 |
| P0-2 | `KnowledgeViewController`（WebContentsView + token 注入） | P0-1 |
| P0-3 | Renderer 入口与视图挂载 | P0-2 |
| P0-4 | MCP server 配置接入 | 无 |
| P1 | 旧 sidecar 路线退役（删除 `knowledge-sidecar`、`packages/server/src/knowledge`、`packages/ui/src/knowledge`） | P0-3 验证通过 |

> **P1 同时解决许可风险**：现有 `builtin_knowledge_vaults/user-guide` 下 64 篇文档
> 与 EvoFlow `docs/user/` 逐字相同（仅替换品牌名），而 EvoFlow 为 PolyForm
> Noncommercial。sidecar 退役后该目录一并删除，风险消除。

---

## 9. 实施记录（2026-11-26）

### 已落地

| 文件 | 内容 |
| --- | --- |
| `packages/desktop/src/main/weknoraAuthService.ts` | 建号（幂等）+ 登录 + token 缓存 + safeStorage 加密持久化 + 密码自动重置重试 |
| `packages/desktop/src/main/knowledgeViewController.ts` | 注入 localStorage 脚本、登录页回落检测、单次重试防死循环 |
| `packages/desktop/src/main/knowledgeIpc.ts` | 三个 IPC 处理器（prepare / reauth / configStatus），含 uid 白名单校验 |
| `packages/desktop/src/main/knowledgeIntegration.ts` | 装配入口 + `resolveWeKnoraConfig`（webUrl 由 api 根推导） |
| `packages/desktop/src/main/index.ts` | `app.whenReady` 里调用 `installKnowledgeIntegration()`，与旧网关并存 |
| `packages/ui/src/knowledge/KnowledgeView.tsx` | `<webview>` 视图：先空白页 → 拿凭据 → 导航 → 失败重试 |
| `packages/shared/src/channels.ts` | 3 个通道 + 请求/响应类型 |
| `packages/shared/src/platform.ts` | 平台服务接口（可选方法，Web 端可缺省） |
| `packages/shared/src/protocol.ts` + `validationAppSettings.ts` | `knowledgeBaseUrl` / `knowledgeWebUrl` 设置字段 |
| `packages/desktop/src/preload/index.ts` | 3 个 preload 方法 |
| `packages/desktop/test/knowledgeWeKnoraAuth.test.ts` | 18 个用例：uid 映射、密码生成、注入脚本转义、登录页识别、配置推导 |
| `docs/知识库-WeKnora接入配置.md` | 部署与排查手册 |

### 验证结果

- `tsc -b packages/shared packages/desktop/tsconfig.main.json`：新增文件 0 错误
  （仓库既有的 `app-control-navigation` 产物缺失错误与本次改动无关，已通过
  移除新文件对照确认）
- `oxlint` 新增/修改文件：0 警告 0 错误
- `vitest --project engineering`：18/18 通过

### 联调实测（2026-11-27，本地环境）

WeKnora 本地实例（`psar-smart-review`，容器 `WeKnora-*`）已跑通核心链路验证：

| 步骤 | 结果 |
| --- | --- |
| 注册/登录管理员 | ✅ `POST /api/v1/auth/register` + `/auth/login` 返回 token |
| 提权为 SystemAdmin | ✅ `UPDATE users SET is_system_admin = true` |
| **建号（主进程逻辑）** | ✅ `POST /system/admin/users/create` → 创建 `testuser@reactor.local`，tenant 10005 |
| **幂等性** | ✅ 重复建号返回**同一 user id**（`cd07edc1-…`），不报错、不重复创建 |
| **新用户登录** | ✅ `POST /auth/login` 用生成的密码成功拿到 token |
| 错误码语义 | ✅ 无 token 时返回 `Unauthorized: missing authentication` |

**已验证的关键假设**：

1. 建号接口对「邮箱已存在」返回既有用户而非 409 —— 这是主进程幂等逻辑的基础。
2. 用 `@reactor.local` 保留域名作为邮箱可被 WeKnora 接受（它只校验格式）。
3. 新用户默认落在独立 tenant，天然按人隔离。

**实测发现并已修正的缺陷**：

| 发现 | 影响 | 修正 |
| --- | --- | --- |
| 登录响应**不含 `expires_in`** | 原代码按 2h 估算，而 JWT 实际 24h → 每小时白重登一次 | 改为优先解 JWT 的 `exp`（`parseJwtClaims`），响应字段仅作兜底 |
| 响应无 `tenant` 顶层字段，租户在 `user.tenant_id` 与 JWT `tenant_id` | 原代码已兼容，但 JWT 更权威 | 优先取 JWT `tenant_id` |
| 本地初始无 system_admin | 建号 403，无法测试 | 测试环境需手工提权（见下） |

实测的 JWT payload 结构（`type: "access"`，24h）：

```json
{
  "email": "reactoradmin@example.com",
  "exp": 1795838593,
  "iat": 1795752193,
  "tenant_id": <n>,
  "type": "access",
  "user_id": "<uuid>"
}
```

**尚未验证**（需要跑桌面端应用本体）：

- 端到端：`useReactorServer` 取 uid → IPC → 主进程建号 → 注入 → `<webview>` 已登录。
  链路各环节已单独验证（见下），但 UI 串起来需要启动桌面应用。

### 端到端链路实测（2026-11-27）

identity 与 WeKnora 两个服务都起来后，按主进程的真实逻辑逐段验证：

| 环节 | 实测结果 |
| --- | --- |
| identity 登录 | ✅ `POST <identity>/auth/login` `{username:"<uid>",password}` → `accessToken` |
| identity 返回结构 | ✅ `user.uid="<uid>"`、`dept={id:<n>, path:"<公司>/<部门>"}`、**`email: null`** |
| uid 映射 | ✅ `reactor_<uid>` / `<uid>@reactor.local` |
| 管理员登录 WeKnora | ✅ 拿到 token（285 字符） |
| 建号 | ✅ 创建 `<uid>@reactor.local`，tenant `<n>` |
| 新用户登录 | ✅ `success=true`，拿到 token（约 280 字符），tenant `<n>` |
| **token 有效性** | ✅ `GET /auth/me` 返回 memberships（`role: owner`） |
| **知识库接口权限** | ✅ `GET /knowledge-bases` 返回 `{data:[],success:true}`（新用户无授权库，符合预期） |

**关键印证**：identity 确实**不返回 email**（实测 `email: null`），所以用
`@reactor.local` 构造邮箱是必要的，不是设计冗余。

### 环境准备步骤（复现用）

```bash
# 1. 启动 Docker Desktop，等 WeKnora 容器 healthy
docker ps | grep WeKnora

# 2. 构建并启动 identity（gateway 缺模型密钥会重启，与知识库无关可停掉）
cd server/packages/server/docker
docker compose -p reactor-desktop up -d identity
docker compose -p reactor-desktop stop gateway

# 3. WeKnora 需要 SystemAdmin 账号才能建号（本地初始没有）
curl -X POST http://localhost:8080/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"username":"reactoradmin","email":"reactoradmin@example.com","password":"<pw>"}'
docker exec WeKnora-postgres psql -U postgres -d WeKnora \
  -c "UPDATE users SET is_system_admin=true WHERE email='reactoradmin@example.com';"

# 4. identity 本地账号密码未知时，写一个已知 bcrypt 哈希
cd server && node -e "console.log(require('./node_modules/.pnpm/bcryptjs@3.0.3/node_modules/bcryptjs').hashSync('<pw>',10))"
docker exec reactor-desktop-pg psql -U reactor -d reactor \
  -c "UPDATE users SET password_hash='<hash>' WHERE uid='<uid>';"

# 5. 启动应用，设置页填 http://localhost:8080/api/v1，
#    环境变量给管理员凭据后点侧栏「知识库」
```

### 展示范围收窄：只开放知识库界面（已完成）

需求：桌面端只让用户看知识库，WeKnora 的「新对话 / 审查记录 / 产物 / 智能体 /
自动化 / 工具箱」等入口不开放。

实现（`knowledgeViewController.buildKnowledgeRestrictionScript`）：

1. **CSS 隐藏**：WeKnora 侧栏每项带 `:data-guide="nav-<path>"`
   （`frontend/src/components/menu.vue:90-96`，path 取值见 `:496` 的
   `TOP_MENU_PATHS`），据此隐藏除 `nav-knowledge-bases` 外的所有项及其
   `.menu_box` 容器，并隐藏历史会话列表 `.submenu`。
2. **导航看守**：每 500ms 检查 `location.pathname`，偏离
   `/platform/knowledge-bases` 就整页拉回。不拦 `/login`（会死循环）。
   Vue Router 用 pushState，`will-navigate` 不触发，所以用整页跳转最可靠。
3. **落地页**：注入后直接导航到 `<webUrl>/platform/knowledge-bases`，
   不停留在站点首页（首页是「新对话」）。

为什么用注入而不改 WeKnora 源码：上游是独立部署的服务，「只开放知识库」是
宿主侧的展示约束；解耦后 WeKnora 升级不需要重新打补丁。代价是选择器依赖
上游 DOM，升级后需要复核（已用 `data-guide` 这类语义属性，而非易变的类名）。

### 地址配置的两处修正（已完成）

| 问题 | 修正 |
| --- | --- |
| 前端地址「留空自动推导」会推导出 API 端口，页面里只显示一段 JSON 错误 | **取消推导**，改为必填；空值时保存按钮禁用并提示 |
| 用户填错端口后无从判断 | 设置页加「测试连接」：经 `ProbeKnowledgeWebUrl` 在 main 侧请求，按 Content-Type 与正文区分「页面 / API / 连不上」，直接指出填错在哪 |

### 未做（下一步）

1. **旧链路退役**（P1）：`knowledge-sidecar`、`packages/server/src/knowledge`、
   `packages/ui/src/knowledge`（除新文件）尚未删除。
2. **部门映射到 WeKnora 组织**：当前部门只记录在本地，未在 WeKnora 侧建组织。
   需要时用管理员权限调 WeKnora 的租户/组织接口补建。

### 设置页（已完成）

`packages/ui/src/settings/KnowledgeSettingsSection.tsx` 从旧的 sidecar 引擎参数
（向量模型 / 对话模型 / 摘要开关）改为**连接配置**：

| 控件 | 写入字段 | 说明 |
| --- | --- | --- |
| 服务地址 | `knowledgeBaseUrl` | WeKnora 的 `/api/v1` 地址 |
| 前端地址 | `knowledgeWebUrl` | 留空时由服务地址推导 |
| 保存 | — | 有改动才可点；校验 http(s) |
| 连接状态 | — | 显示是否已配置 + 当前账号映射成 `reactor_<uid>` |
| 管理员凭据 | — | 只显示 `env` 提示，不收集密码 |

配套改动：

- `validationAppSettings.ts` 的两个字段从 `nonEmptyStringSchema` 改为
  `z.string().trim().max(2048)` —— 否则用户**无法清空**已填地址（`min(1)` 拒绝空串）。
- 主进程 `knowledgeIpc.ts` 增加 `refreshSettings`：每次处理 IPC 前重读设置，
  用户在设置页改完地址后**无需重启应用**即可生效。
- `KnowledgeView` 的「未配置」态提供「重新检查」按钮，填完设置回来可直接重试。

### 入口接线（已完成）

侧栏一级入口沿用了仓库既有的 `knowledge` 主视图通道，链路为：

```text
ProjectSidebarNavigation（BookOpen 图标 + 「知识库」）
  → onOpenKnowledge
  → App: setWorkspaceMainView("knowledge")
  → WorkspaceShellLayout: workspaceMainView === "knowledge"
  → <KnowledgeView />
```

- 桌面端 `knowledgeEnabled` 本来就是 `true`（`desktop/src/renderer/src/main.tsx`），
  Web 端同样是 `true`（`packages/web/src/main.tsx`），因此**无需新增开关**。
- 只把渲染从旧的 `<KnowledgePage />` 换成 `<KnowledgeView />`
  （`WorkspaceShellLayout.tsx`），文案与图标复用 `workspaceHeader.knowledge`。

## 10. 待决问题

1. **管理员凭据从哪来**：随安装包预置？由企业部署时在 Reactor 设置页填写？
   → 建议后者（部署方填写，存 OS 安全存储）。
2. **Reactor 用户邮箱从哪来**：本地账号体系是否有稳定邮箱？没有的话用什么做映射键？
3. **MCP 检索的权限隔离**（见 6.2）——当前接受方案 A 的限制。
4. **WeKnora 前端版本跟随**：WeKnora 升级可能改变 localStorage 键名或登录流程，
   需要版本探测与降级提示。

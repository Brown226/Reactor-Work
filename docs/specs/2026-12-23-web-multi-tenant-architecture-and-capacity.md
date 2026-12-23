# 网页端多用户隔离、空间分配与承载能力：Reactor vs MOVO 架构对比及路线选型

**日期**：2026-12-23　**状态**：分析定稿（决策依据文档，尚未包含路线 B 实施代码）

---

## 1. 背景与核心问题

Reactor 已在公司内部推广（桌面端为主），正在评估网页端的推广价值。对照产品为 **MOVO 社区版**（基于 DSH 的企业智能体平台）。前期已通过源码对比指出：

- 纯界面层面，MOVO 网页端“简单直接”（登录即对话、无项目树、交付物在线预览下载）；
- **但网页端能否在公司全员推广，真正的核心不在 UI 减法，而在于服务端“每个用户登录后如何隔离、如何分配空间和进程”**。

本 Spec 记录两套系统在该核心机制上的源码级事实对比，并给出下一步路线选择建议。

---

## 2. Reactor 网页端的多用户隔离机制（源码实证）

> 依据文件：
> - `packages/server/src/http.ts`（网关登录与 Cookie 会话、请求转发）
> - `packages/server/src/web/workerRegistry.ts`（每用户 worker 进程调度与回收）
> - `packages/services/src/zcode-agent/webUserSandbox.ts`（每用户 Linux UID 与目录权限沙箱）
> - `packages/server/src/user-workspace.ts`（目录配额统计）

### 2.1 架构模型：「单容器网关（root） + 每活跃用户一个降权 Linux 进程（worker）」

所有用户共享同一个 Docker 容器与同一个持久卷 `/data`。隔离**不依赖数据库查询过滤**，而是依赖 **Unix UID + 文件系统权限**。

### 2.2 一个员工登录后的完整生命周期

1. **网关校验企业身份**
   - 容器主进程以 root 运行（监听 3030），接收 `/api/auth/login`；
   - 向企业身份服务（`identityUrl` / Server-V2）验证账号密码，获得企业 `uid`；
   - 签发 HttpOnly Cookie `zcode_web_session`（默认有效期 7 天，与 `REACTOR_REFRESH_TTL_SECONDS` 对齐），Cookie 与 `uid` 绑定。
2. **映射独立 Linux 数字 UID 与专属目录（`webUserSandbox.ts`）**
   - 通过 `/data/.reactor/web-user-uid-map.json` 为企业 `uid` 分配递增数字 UID：范围 **20000–49999**（约 3 万个号池）；
   - 创建两块目录：
     - 工作区：`/data/users/<数字uid>`，权限 `0700`，属主为该数字 uid，并打 ACL（`setfacl`）；
     - 主目录：`/data/homes/<数字uid>`（`HOME`、`ZCODE_DATA_BASE_DIR`、`TMPDIR` 均指向这里），权限 `0700`，内含独立的 `.reactor` 凭据/会话 SQLite/缓存；
   - 边界权限：`/data/users` 为 `0711`（可穿过不可列），`/data/.reactor` 为 `0700`（root 专属，用户不可读网关凭据）。
3. **启动专属降权 worker 进程（`workerRegistry.spawnWorker`）**
   - 使用 `setpriv --reuid <uid> --regid <uid> --clear-groups -- node entry-http.js` 启动独立 Node 进程；
   - 注入专属环境：
     - 随机空闲端口（仅监听 `127.0.0.1`，外部不可直连）；
     - 随机 32 字节 `ZCODE_SERVER_AUTH_TOKEN`（仅网关持有）；
     - `ZCODE_SERVER_WORKSPACE=/data/users/<数字uid>`；
     - `REACTOR_WEB_SESSION_AUTH=0`（worker 内部不再做 Cookie 鉴权，完全信任持有 token 的网关）。
   - 每个用户的 Agent（ZCode CLI）、终端 PTY、MCP、Git、Bash 脚本都是该 worker 的子进程，**全部继承该用户的 Linux 数字 UID**。
4. **网关路由**
   - 浏览器后续 `/ws` 与 `/api/*` 请求凭 Cookie 解析出 `uid`，经网关代理到该 `uid` 对应的 worker（携带专属 token）。
5. **闲置回收与冷启动**
   - 默认 **30 分钟**无活跃连接（`activeConnections === 0`）触发回收：`SIGTERM` → 5 秒未退则 `SIGKILL`；
   - 磁盘文件、会话历史、凭据**持久化保留**在 `/data`；
   - 用户再次操作时，`ensure(uid)` 重新拉起 worker 进程（`WORKER_READY_TIMEOUT_MS = 45_000`，上限 **45 秒**），期间用户首条消息需等待。

### 2.3 文件配额逻辑（重要限制）

- 默认值：每用户 **1 GB**（`REACTOR_WEB_USER_QUOTA_BYTES`），总容量 **20 GB**（`REACTOR_WEB_TOTAL_QUOTA_BYTES`）。
- **属于软限制**（源码注释明确写明）：仅扫描目录统计 `usedBytes` 用于界面展示与提示；Agent 工具/Bash 脚本直接写盘**完全绕过该检查，不做硬阻断**。
- 只有走「我的空间」网页上传接口（`spaceClient`）时才会真正受该配额校验。

### 2.4 隔离边界总结

- **优点（强隔离）**：即便模型生成的 Shell 脚本执行了恶意或错误命令（如尝试 `cat /data/users/<别人>/文件`），内核返回 `EACCES`，用户之间**读不到彼此的私有文件和凭据**。
- **代价（重资源）**：每个活跃用户占用一个常驻 Node worker（100~200MB+）+ Agent CLI 子进程（200~500MB+）+ 可能拉起的 MCP 子进程，单活跃用户内存消耗保守在 **300MB~800MB+**。

---

## 3. MOVO 网页端的多用户隔离机制（源码实证）

> 依据文件（`C:\Work\自建工作\movo`）：
> - `services/chat-api/app/api/endpoints/auth.py`、`app/core/end_user_auth.py`（HMAC Token 会话，默认 TTL 7 天）
> - `services/chat-api/app/execution_isolation/personal_space.py`（个人哈希空间目录与 2GB 配额）
> - `services/chat-api/app/dsh_runtime/turn_output_directory.py`、`personal_output_delivery.py`（交付物目录与对象存储归档）
> - `services/chat-api/dsh/runtime-host/src/runtime-manager.mjs`、`docker-compose.yml`（沙箱容器调度）

### 3.1 架构模型：「共享少量服务进程 + 数据库行级（租户/用户）作用域 + 按需一次性沙箱容器」

MOVO 是典型的 SaaS 多租户模式。用户登录**不会**在服务器上创建任何专属进程。

### 3.2 一个员工登录后的完整生命周期

1. **登录只签发签名 Token**
   - 校验 MongoDB `end_users` 后生成 `u.<token_id>.<hmac>`（默认有效期 7 天），后端解析出 `user_id` 和 `main_id`（组织 ID）。
   - 所有用户共用 `chat-api`（FastAPI 协程池）、`dsh-runtime-host`（共享 Node 进程）等公共容器。
2. **数据隔离靠“查询必带 `main_id` / `user_id`”**
   - 会话、消息、知识库记录都在同一个 MongoDB 集合中，通过统一租户封装（`add_main_scope`）强制附加 `main_id` 条件过滤；
   - 这是**应用代码级隔离**：效率极高，但隔离强度依赖后端所有查询路径不漏过滤条件。
3. **个人文件空间：哈希目录 + 硬限制 2 GB**
   - 个人目录名不可猜测：`personal_key = SHA256(tenant_id + "\0" + user_id)`；
   - 路径结构：
     - 个人根目录：`/workspaces/personal/<personal_key>/`；
     - 会话目录：`.../conversations/<SHA256(conversation_id)>/`；
     - 单轮交付目录：`.../deliverables/<task_key(message_id)>`。
   - 配额：**硬限制（对个人空间写入路径）**，`MOVO_PERSONAL_SPACE_MAX_BYTES` 默认 **2 GB**（`2147483648` 字节），写入前调用 `ensure_personal_capacity` 累计文件大小，超限直接抛 `ValueError` 拒绝。
   - 注意：容器后端未开启时目录权限为 `0777`（靠路径哈希隔离和 API 层鉴权），开启沙箱后通过挂载隔离。
4. **产物交付：从工作目录归档到对象存储**
   - 会话目录仅作“生产车间”。Agent 调用 `present` 工具交付时，`personal_output_delivery.py` 将选中文件上传到对象存储（`AliyunOSSUploader`）；
   - 限制：单轮最多 **50 个文件**、单文件 **≤50 MB**、总计 **≤256 MB**；
   - 前端拿到的不是服务器文件路径，而是数据库中的交付记录和**签名下载/预览 URL**。这完全解耦了“文件存放位置”与“容器进程生命周期”。
5. **执行隔离：脚本/依赖按需进一次性容器，闲置自动回收**
   - 普通对话在共享进程完成（`+0` 常驻进程）；
   - 执行脚本或带依赖 Skill 时（启用 `COMPOSE_PROFILES=sandbox`），由 `sandbox-manager` 拉起**一次性任务容器**：
     - 只挂载该任务绑定的个人空间目录（通过挂载点外 `personal-space-key` 标记文件校验绑定关系，防串空间）；
     - Skill 包只读挂载于 `/job/skills`；
     - 出网流量强制经过 `sandbox-egress` 代理（拒绝内网/本地地址）；
     - 执行完即销毁；
   - 插件 Runtime 按 `isolationKey`（租户 + profile 维度，而非每用户一个常驻内核）分配运行时存储，默认闲置 **15 分钟**（`900s`）回收，下次使用再重建。

---

## 4. 核心对比汇总表

| 维度 | Reactor 网页端 | MOVO 网页端 |
| --- | --- | --- |
| **隔离机制** | **OS 内核级**（独立 Linux 数字 UID 20000–49999 + 文件权限 0700） | **应用代码级**（MongoDB 强制 `main_id`/`user_id` 查询过滤） |
| **每活跃用户常驻进程** | **1 个降权 Node worker + Agent CLI 子进程**（通常 ≥2 个进程） | **0 个**（复用共享 FastAPI/Node 协程池） |
| **个人目录** | `/data/users/<数字uid>` | `/workspaces/personal/<sha256(tenant+user)>` |
| **HOME / 凭据** | `/data/homes/<数字uid>`（0700，内核强制隔离） | 加密存 MongoDB / 对象存储，API 层按 `user_id` 鉴权 |
| **跑 Bash / 脚本的越权风险** | 低（内核级 EACCES 防越权读别人目录） | 未开沙箱时依赖目录约定；**开沙箱后一次性容器隔离且禁内网出网，安全性最高** |
| **个人配额** | 默认 1 GB（**软限制**，只提示，脚本写盘不受控） | 默认 2 GB（`ensure_personal_capacity` 对写入做硬限制） |
| **交付物交付方式** | 留在用户目录，走「我的空间」或预览接口 | 上传**对象存储**生成签名 URL，与目录/进程解耦 |
| **闲置回收** | 30 分钟无连接杀 worker 进程（重资源回收） | 共享进程不回收；沙箱任务容器用完即毁；插件 Runtime 15 分钟回收 |
| **再次使用冷启动** | **需重新拉起进程**（上限 45 秒，实测数秒~十几秒等待） | 无进程冷启动（沙箱/插件容器重建仅影响该次工具调用） |
| **承载能力瓶颈** | **物理内存 ÷ 单用户进程内存**，极容易触顶 | **CPU 并发与模型调用吞吐**，天然适合百人级以上并发在线 |

---

## 5. 关键洞察：为什么 UI 减法不能解决根本问题

1. **Reactor 选“每用户降权 worker”是由桌面 Agent 内核决定的**
   ZCode CLI 按“单人拥有整台电脑（整个 `HOME`、单一 SQLite 会话库、个人凭据、终端与 Git）”设计。要让多人安全共用一台服务器，Reactor 的最小代价方案就是“给每人一个 Linux 小号 + 独立房间（home）”。它的隔离扎实，但本质是给每个活跃员工在服务器上开了一台远程开发桌面，而不是运行一个在线聊天页面。
2. **MOVO 的“轻”来自架构而非仅来自界面**
   它没有每用户常驻进程，聊天只是共享服务里的一次模型调用与工具调用，因此几十上百人同时在线内存压力依然可控。
3. **对全员推广的现实风险（若沿用 Reactor 现状）**
   - 30 人同时在线：仅 worker + CLI 就需 **10 GB+ 内存**（还未算 MCP/浏览器/Office 进程）；
   - 当前 workerRegistry **没有全局最大并发 worker 数限制**——第 100 个用户登录照样拉第 100 个 worker，直到容器被 OOM Kill；
   - 30 分钟闲置回收会让“午休后回来继续问一句”的员工频繁遭遇进程重拉等待；
   - 1GB 软配额挡不住 Agent 脚本写满磁盘，可能拖垮同卷上的所有用户数据。

---

## 6. 两条演进路线（供后续立项决策）

### 路线 A：保留「每用户 worker」架构，定位“网页版代码/审查工作站”（适合小范围高权限用户）

适合：有代码、终端、Git、工作区需求的内部用户，同时在线人数控制在 **10–30 人以内**（服务器建议 32GB+ 内存）。

**必做的工程补丁（不改架构，控制容量风险）**：
1. **全局并发 worker 上限与排队/拒绝机制**：
   在 `workerRegistry.ts` 增加全局活跃 worker 计数（如环境变量 `REACTOR_WEB_MAX_ACTIVE_WORKERS=20`）。达到上限时：优先回收最久未活跃的 worker；若全部在活跃中，明确返回友好错误（如“当前在线人数已满，请稍后重试”），而不是无限制 spawn 至 OOM。
2. **硬配额或磁盘兜底保护**：
   - 优先方案：在支持的项目卷上启用 Linux 文件系统配额（如 XFS project quota / ext4 quota，按 Linux UID 限额）；
   - 兜底方案：后台定时巡检目录，超配额时暂停非只读上传并在 UI 强提醒；同时在容器编排层监控磁盘使用率。
3. **延长闲置回收时间并优化冷启动体验**：
   将 `REACTOR_WEB_IDLE_STOP_MS`（当前硬编码逻辑 30 分钟）改为可配置并建议默认 2 小时；worker 启动期间前端展示明确的进度状态而非假死。
4. **UI 侧减法的配套修正（针对已提交的 `52eb1f78`）**：
   当前轻办公改造把「我的空间」和「技能市场」一并隐藏，在“文件留在用户个人目录”的架构下**会导致员工找不到已上传/生成的文件**。
   修正方向：
   - 保留或重命名「我的空间」为「我的文件」；
   - 保留一个合并后的「技能/市场」入口（员工自助安装办公技能）；
   - 只隐藏「插件市场（重复商店）」「Agents 集群（Bot）」等明显偏工程的入口。

### 路线 B：普通员工网页端走「共享执行池 + 对象存储交付」（面向全员办公推广，对标 MOVO）

适合：让数百名员工在浏览器进行对话、知识库问答、深度研究、PPT/文档生成，不要求每人有持久 Linux Shell。

核心改造方向：
1. **去常驻 worker 化**：为普通办公请求提供无状态/短生命周期的会话执行通道（复用共享运行时或短期调度 Agent 任务，跑完即释放资源，不长期占用进程）。
2. **产物走对象存储 + 数据库交付**：接入现有 Server-V2 的 RustFS/S3（`rustfs` 已在线上运行），生成文件统一入对象存储并签发下载 URL，不依赖持久用户目录；配额在数据库/对象存储层做强管控。
3. **高风险/代码操作按需隔离执行**：仅当任务需要执行不可信脚本时，像 MOVO 一样通过 `sandbox-manager` 拉起一次性隔离容器（可设内网出网黑名单），用完销毁。
4. **工作区分工收敛**：
   - **浏览器网页** → 全员轻办公模式（对话 + 知识库 + 文件交付）；
   - **桌面 App** → 研发/工程人员的完整工作区（代码、终端、Git、本机 CAD/CAE 连接器）。
5. 实施代价：属于独立后端架构项目，工作量显著高于 UI 开关。

---

## 7. 建议的下一步行动（按顺序）

1. **先摸清线上/测试环境实际参数**（只读检查，不改线上）：
   - `reactor-web` 部署服务器的物理内存、CPU 核数；
   - 当前容器配置的 cgroup 内存限制与 `REACTOR_WEB_*` 环境变量；
   - 当前高峰期活跃 worker 数量与单 worker RSS 内存实测值。
2. **做一次小规模并发压测**（例如模拟 10 / 20 / 30 个账号同时登录并发对话）：
   - 观测 `docker stats` 内存曲线、worker 启动耗时 P50/P95、闲置回收后再次发消息的首字延迟。
3. **用压测数据决定走 A 还是 B**：
   - 若 20 人同时在线已经逼近服务器内存上限，且业务目标是全员推广 → 立即规划路线 B，或限制网页端只给少量试点角色开放（路线 A 定位）；
   - 若服务器内存充裕且目标用户确实需要网页跑代码/审查 → 落实路线 A 的 4 项补丁 + UI 修正。

---

## 8. 相关分支与回退信息

- 网页端第一轮 UI 减法独立提交：
  - 本地 `main`：`fb25907f`
  - 远端分支 `feat/web-office-focus`：`52eb1f782940e5b4287c73550ece09461b7f8674`（仅含网页端 12 文件，基于 `origin/main` `a3e8663`，不含本地 V1.5.7 提交）
- 回退网页端改造：`git revert <web-office-commit>` 即可干净还原，不影响数据层改动。

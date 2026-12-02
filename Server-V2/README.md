# Reactor Server V2

本目录是 Reactor 的新服务端源码基线，来源于 MonkeyAI（MonkeyCode 仓库的 `monkeyai/` 子项目）。
当前状态：**源码基线已导入，Reactor 适配已完成 51 项补丁（成员写入、LDAP、模型网关 UA/密钥加密、
embeddings/rerank/跨协议转换/fallback、治理模块、软件更新、桌面策略与审计、技能市场、反馈兼容、
知识库协作、MCP 凭据加密与工具策略、服务端托管插件市场、品牌自定义与能力位、工程软件连接器
服务端下发等），迁移执行到 `version=101`；桌面端 P5
核心链路已默认装配 `serverV2Service`（OAuth + API Key，显式 `legacy` 才回退）**，收口项见
`docs/未完成/未完成-Server-V2桌面端P5迁移-方案-v1.md` §9。

## 1. 来源与许可证

| 项 | 值 |
| --- | --- |
| 上游仓库 | <https://github.com/chaitin/MonkeyCode> |
| 上游路径 | `monkeyai/backend`、`monkeyai/web`、`monkeyai/design` |
| 导入日期 | 2026-11-27 |
| 导入方式 | 逐字节复制；`backend`、`web`、`docs/design` 已用 `diff -rq` 与上游核对一致 |
| 许可证 | GNU AGPL-3.0，见 [LICENSE](LICENSE) |
| 书面许可 | 由项目负责人另行归档；不得把许可正文、凭据或真实用户数据写入本目录 |

上游版权归 Chaitin（长亭科技）及 MonkeyCode 贡献者所有。对本目录的修改仍需遵守
[LICENSE](LICENSE)；如书面许可对 AGPL 义务另有约定，以书面许可为准。

## 2. 目录结构

```text
Server-V2/
├── backend/              # Go 服务端（控制面 + 模型代理 + 管理端 API）
│   ├── cmd/server/       # 唯一进程入口
│   ├── internal/         # 业务模块（identity/group/model/proxy/skill/...）
│   ├── migrations/       # PostgreSQL 迁移（只追加，不改已发布版本）
│   ├── extension/        # 宿主扩展接口（Module / Bindings / Services）
│   ├── member/           # 成员写入接口（UserWriter / GroupWriter）
│   ├── server/           # 可复用的 server.Run 入口
│   ├── api/              # OpenAPI 契约（admin.yaml / agent.yaml / host.yaml）
│   └── docs/             # 后端运行与日志说明
├── web/                  # 管理台 SPA（React 19 + Vite）
├── docs/design/          # 上游设计文档（远程执行协议、计费、KB、MCP 等）
├── docker-compose.yml    # 上游一体化编排（PostgreSQL + RustFS + backend + proxy + admin + nginx）
├── .env.example          # 上游环境变量模板
├── UPSTREAM-README.md    # 上游 MonkeyAI README 原文
├── REACTOR-PATCHES.md    # 对上游核心文件的补丁登记（必须维护）
└── AGENTS.md             # 本目录的开发约束
```

## 3. 技术栈与运行前提

| 领域 | 选型 |
| --- | --- |
| 语言 | Go 1.27 |
| HTTP | `net/http` + `chi/v5` |
| 数据库 | PostgreSQL 18 + pgvector（迁移由 `golang-migrate` 执行） |
| 对象存储 | S3 兼容（上游默认 RustFS） |
| 管理台 | React 19 + Vite + TypeScript |
| 进程角色 | `control`（管理/身份/资源）与 `proxy`（模型网关）分进程部署 |

上游 `docker-compose.yml` 使用 `chaitin-registry.cn-hangzhou.cr.aliyuncs.com` 的私有基础镜像，
内网/离线构建前需要替换为可获取的公共镜像或本地镜像仓库（见 `REACTOR-PATCHES.md`）。

## 4. 本地启动（上游方式）

```bash
cd Server-V2
cp .env.example .env
# 至少修改 POSTGRES_PASSWORD、RUSTFS_ACCESS_KEY、RUSTFS_SECRET_KEY、
# MONKEYAI_INITIAL_ADMIN_EMAIL、MONKEYAI_INITIAL_ADMIN_PASSWORD
docker compose up -d --build
```

也可以直接编译后端：

```bash
cd Server-V2/backend
go build ./cmd/server
go test ./...
```

管理台：

```bash
cd Server-V2/web
pnpm install
pnpm dev
```

> `cmd/server` 已通过 `app.NewWithMembers` 注入 `reactor/member` 的本地实现，
> 空库可以创建初始管理员并完成成员/分组写入；相关补丁见 `REACTOR-PATCHES.md` #1。

## 5. Reactor 适配进度

按优先级排列，每项都在 `REACTOR-PATCHES.md` 有对应条目：

1. **成员写入**：已补 `backend/reactor/member`，`cmd/server` 通过 `app.NewWithMembers` 注入；
   初始管理员、创建用户、创建分组、分组增删成员已在 Windows 本地验证。
2. **LDAP/AD**：已补 `backend/reactor/ldap`，支持 LDAP bind 登录、按 OU 同步分组、同步日志与
   管理 API（`/api/admin/v1/ldap/*`）；本地 OpenLDAP 已做登录与同步验证。
3. **模型网关客户端门禁**：已改为 `MONKEYAI_GATEWAY_USER_AGENTS` 允许列表，默认接受
   `ohmyagent/Reactor/ZCode/zcode`。
4. **模型密钥落库**：已补 `internal/secret`，模型 `api_key` 以 AES-256-GCM 落库并在启动时迁移
   旧明文；MCP 客户端密钥、认证 Header 与 OAuth token 已接入同一层（`REACTOR-PATCHES.md` #22）。
5. **管理台**：`web` 已完成 `pnpm install`、`typecheck`、`build`，本地 Vite 代理可登录管理台；
   根路径 `/` 直接重定向 `/login`，上游产品落地页已删除。
6. **账号模式登录**：登录表单只保留「账号 + 密码」，并保留邮箱验证码找回密码（邮箱验证码
   登录与自助注册 UI 已移除）；密码登录按
   `users.login_name` 匹配（兼容邮箱串，覆盖无账号名的存量本地用户）；初始管理员内置默认
   账号 `admin`、密码 `Admin@12345`，空库首启自动创建（见 `REACTOR-PATCHES.md` #11、#37）。
7. **软件更新下发**：已补 `backend/reactor/updates`（发布/产物/Range 下载/manifest）与公开
   `/download` 页（见 #15、#23）。
8. **桌面端契约重写（P5）**：核心链路已接入生产装配——`serverV2Service` 默认启用
   OAuth 2.1 + PKCE 回环 + `model:invoke` API Key，托管 MCP 走 `/mcp/connectors/{id}`；
   待收口项（agent.yaml 契约、浏览器外 E2E 等）见 P5 方案 §9。
9. **Reactor 独有管理面**：标准清单、术语白名单、规范库、界面模式权限、软件更新、桌面策略、
   桌面审计、技能套件、反馈工单消息、额度预警、角色权限矩阵（含运行时执法）、双平台运营看板、
   模型批量导入与显式 fallback 均已作为扩展模块或补丁落地（#12–#36）。

## 6. 本地启动与验证（2026-11-27）

- PostgreSQL 16 + pgvector（`127.0.0.1:15433`）、RustFS（`127.0.0.1:19000`）、
  control `:8800`、proxy `:8801`、管理台开发服 `:5175`；迁移到 `version=63` 通过。
- `/healthz`、`/readyz` 均返回 200；初始管理员由 `MONKEYAI_INITIAL_ADMIN_*` 创建。
- 管理台 API 验证通过：管理员登录、普通用户登录、创建用户、创建分组、设置/清空分组成员。
- LDAP 验证通过：`ldaptest` 登录创建 `auth_source=ldap` 用户；同步创建 `people` 分组并写入成员；
  `/api/admin/v1/ldap/{config,status,logs,sync}` 可用。
- 账号形式登录验证通过：密码登录按邮箱或账号名匹配；本地管理员账号名与 AD uid 两种账号登录、
  错误密码 401、无头浏览器表单实测均通过（真实凭据记录在本地 `.env.local`，不入库不提交）。
- 加密验证通过：管理台创建模型后，库内 `api_key` 为 `enc:v1:` 前缀，接口仍可正常读取配置。
- 管理台 `pnpm typecheck` / `pnpm build` 通过（Vite 8，存在大 chunk 警告）。
- 2026-11-28：第一批治理模块（标准清单、术语白名单、规范库、界面模式权限）、
  软件更新、桌面策略、桌面审计与 LDAP 同步日志页完成验证：`go build ./...`、
  `go vet ./...`、`go test ./reactor/... ./migrations`、`pnpm typecheck`、`pnpm build`
  通过；迁移 000064–000070 在本机 PostgreSQL 实际执行；标准/术语/规范库 CRUD、
  界面模式、同步日志、软件更新草稿 CRUD、桌面策略/审计页完成浏览器验收。
  软件更新安装包上传/Range 下载/manifest 由后端的临时 PostgreSQL 生命周期测试覆盖，
  尚未做浏览器上传和反向代理验收。
- 2026-11-28：批次 3 完成技能/专家用户态、技能套件、反馈消息线程、额度预警规则/事件与
  后台评估；标准清单新增 Excel 模板/导入/导出。迁移 000064–000073 在本机 PostgreSQL
  实际执行；技能套件 CRUD、管理员反馈回复、额度规则 CRUD 完成浏览器验收；Excel
  模板/导出/导入由 Go 单元测试覆盖。角色权限矩阵、`/v1/models` 与 rerank 已补齐；
  双平台运营看板和桌面端 P5 仍未完成。
- 2026-11-28：补齐 `POST /v1/embeddings` 执行链路：复用 `model:invoke`、UA、
  模型可见性、协议校验、网络策略与计费，支持 OpenAI 常见批量输入并把
  `/v1/embeddings` 分流到 proxy；设计见 `docs/design/embeddings-gateway.md`。
- 2026-11-28：补齐真实 `POST /v1/rerank`：新增 `kind=rerank`/`protocol=cohere_rerank`
  与迁移 000086，管理台可创建/探测/启停/授权；执行面转发到 `{base_url}/rerank`，
  无输出 token 的计费按 query/documents 输入上界预留并按 usage 或估算结算；
  设计见 `docs/design/rerank-gateway.md`，协议转换/failover/直连字段边界见
  `docs/design/model-gateway-p1-gaps.md`。
- 2026-11-28：账号模式登录与内置默认管理员：一次性测试库（迁移到 000095）空库首启自动创建
  `admin` 并以默认密码登录通过；管理台登录表单只剩「账号 + 密码」（本机开发服现为 `:5176`，
  `:5175` 已被另一套后端的前端占用），无头浏览器验收通过；现存库管理员密码按内置默认重置。
- 2026-11-28：侧边栏按领域重划为 9 组（总览直达；监控与用量；记录与分析；AI 资源；治理；
  权限与审计；桌面管理；计费；系统），全部页面的 section 归组与页头面包屑同步更新
  （见 `REACTOR-PATCHES.md` #38）；原「系统设置」11 项、资源管理混入云主机等问题已消除。
- 2026-11-28：桌面适配缺口收口（#39）：新增 `/api/v1/desktop/usage/summary`（对齐旧桌面
  契约的月度 token 聚合）、迁移 000096 技能安装时刻（`hasUpdate` 徽标 + 重装归位）；
  对照旧服务端 226 条路由全面盘点，确认桌面端其余差异为有意替代（直连字段/部门树/MCP
  relay）或旧端未接线（反馈三件套、use 计数——不构成回归）。详见 P5 方案 §9.1.1。
- 2026-11-28：直连模式恢复（#40，迁移 000097）、成员 Excel 导入（#42）、云主机/规则库
  下线与侧边栏 7 组合并（#41）；客户端分析并入平台运营明细 Tab（#43），旧地址重定向。
- 2026-11-28：添加模型与供应商融合（#44）：对话框可选供应商（连接自动继承，
  密钥留空由服务端继承）+「从供应商拉取模型」批量创建；实测供应商创建→批量导入
  →模型继承 base_url 全链路通过。**注意**：web 的 `pnpm typecheck`（根 tsconfig
  solution 模式）是空跑，真实检查须 `npx tsc --noEmit -p tsconfig.app.json`。
- 2026-11-29：技能与技能套件合并（#45，迁移 000098）：技能支持 `pack` 包形态
  （一个 ZIP 含多个子技能目录），客户端解包后**平铺**落盘（CLI 技能扫描只认一层子目录）；
  套件表与全部套件路由/页面/桌面「套件」分段删除。实测双子技能 pack 上传 200、
  库内 `package_kind=pack` 且包内清单正确。
- 2026-11-29：服务端托管插件市场（#47，迁移 000099）：管理台上传插件 ZIP（`.zcode-plugin/plugin.json`
  或 claude/codex 同名清单）→ 免登录对外提供 `marketplace.json` 与插件包下载，客户端在
  「设置 → 插件市场 → 添加」填入 `{MONKEYAI_PUBLIC_URL}/api/v1/plugin-marketplace/marketplace.json`
  即可浏览安装。插件图标同样是上传文件（PNG/JPEG/WebP/SVG ≤1 MiB），由服务端托管并下发本服务地址，
  不上传时客户端显示名称首字母。**部署要求**：客户端只接受 HTTPS 或 loopback HTTP 的 zip 源，内网须给
  反向代理配 TLS，并让客户端以 `ZCODE_AGENT_CA_CERT` 信任内部 CA；管理台插件页会显示当前市场地址与
  协议告警。入口在「资源管理 → 插件市场」（仅管理员可见）。`scripts/verify-functions.sh` 扩到
  84 项断言全通过。
- 已知：control 启动时有一次周分区锁竞争（自动重试成功）；Windows 目录 fsync 由
  `internal/kb/importkey.go` 补丁跳过（见 `REACTOR-PATCHES.md` #9）。

## 7. 修改约定

- 优先使用上游提供的扩展缝：`extension.Module`、`server.Run`、`MemberWriters`、`AdminRegistrar`。
- Reactor 专属逻辑放在 `backend/reactor/`（新建包）或 `backend/internal/app` 的显式组装处；
  不得把业务规则塞进 `internal/identity`、`internal/proxy` 等核心包。
- 必须修改核心文件时，在 `REACTOR-PATCHES.md` 登记文件名、原因、回归测试与上游同步风险。
- 迁移只追加新版本，禁止改写已发布的 `migrations/*.up.sql` / `*.down.sql`。
- 不在本目录写入真实凭据、内网地址、员工数据；`.env` 已被 gitignore。

## 8. 上游文档

- [UPSTREAM-README.md](UPSTREAM-README.md)：上游 MonkeyAI README（部署、计费、远程执行等）。
- [backend/README.md](backend/README.md)：后端模块、技术栈、本地启动与运维。
- [backend/api/](backend/api/)：管理端 / Agent / Host 三份 OpenAPI 契约。
- [docs/design/](docs/design/)：远程执行协议、知识库、MCP、计费、云环境等设计文档。

## 9. 从旧服务端迁移数据（2026-11-30）

旧 `server/`（TS）的数据可以用 `backend/cmd/migrate-legacy` 迁到本服务端。完整口径见
[docs/specs/2026-11-30-legacy-reactor-data-migration.md](docs/specs/2026-11-30-legacy-reactor-data-migration.md)，
补丁登记见 `REACTOR-PATCHES.md` #52、#53。

```bash
cd backend
export LEGACY_DATABASE_URL='postgres://reactor:reactor@127.0.0.1:15432/reactor'
export REACTOR_SECRET_KEY='<旧服务端 32 字节密钥>'
export LEGACY_UPDATE_FILE_DIR=/path/to/old/updates      # 旧安装包目录副本
export LEGACY_FEEDBACK_FILE_DIR=/path/to/old/feedback   # 旧反馈附件目录副本
go run ./cmd/migrate-legacy --dry-run                   # 先看统计
go run ./cmd/migrate-legacy                             # 正式执行（可重复）
go run ./cmd/migrate-legacy --only users,groups         # 分步执行
go run ./cmd/migrate-legacy --rollback                  # 按映射删除业务行
```

要点：

- 口令保留：旧 bcrypt 摘要原样迁移，登录成功后自动升级为 PBKDF2（`REACTOR-PATCHES` #52）。
- 主键映射：`uuidv5(固定命名空间 + 类型前缀键)`，映射表 `reactor_legacy_*` 支撑幂等重跑。
- 密钥：旧 `enc:v1:iv:tag:ct` 在内存解密后用 `MONKEYAI_SECRET_KEY` 重新加密，明文不落库。
- 技能：旧 `skills.content`(SKILL.md) + `skill_files` 重新打 ZIP，过新库校验后入对象存储。
- 归档：旧 `usage_ledger` / `client_login` 只进 `reactor_legacy_*` 归档表，不伪造新事实表。
- 迁移后重启 control/proxy，旧账号即可用原密码登录。

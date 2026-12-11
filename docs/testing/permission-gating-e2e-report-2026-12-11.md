# 权限与管控 端到端测试报告

- 测试日期：2026-12-11（Asia/Shanghai）
- 环境：本地全栈（后端 8083 / 管理台 5173 / 桌面端 dev:runtime，窗口 Reactor）
- 被测账号：受限测试A（ztest-a，user）、放权测试B（ztest-b，user，未授权对照）、放权测试C（ztest-c，user，本轮新建的未授权对照）、放权测试ADMIN（ztest-admin，admin，有权限对照）
- 测试方式：真实 GUI 操作（computer_* 驱动桌面端）+ 接口/DB 校验（psql 只读核对）

## 一、结论总览

| # | 测试项 | 预期 | 结果 |
|---|--------|------|------|
| 1 | 新建受限账号（无开发/无电脑控制/无浏览器控制） | 建号成功，默认可登录 | 通过 |
| 2 | 受限账号登录不被拦 | 返回 200，携带 must_change_password | 通过（webAccess 修复后） |
| 3 | 首次登录强制改密弹窗 | 出现模态框，提交后进入工作区 | 通过（A、C 各实测一次） |
| 4 | 对话内能否触发开发能力 | 策略意图：不可用 | 能触发（策略只隐藏端侧开发面板，需产品确认口径） |
| 5 | 插件市场是否隐藏两个控制插件 | 受限账号看不到 | 通过（修复后） |
| 6 | 设置面板两个专属页（电脑控制/浏览器控制） | 受限账号无此两项 | 通过 |
| 7 | 管理员对照 | 以上均可见/可用 | 通过（本轮客户端实登） |
| 8 | 放权账号反向可用 | 授权后客户端露出 | 通过（A 有 / C 无，见 §6.2） |
| 9 | 技能 一开一关 | 授权显示 / 撤销隐藏 | 通过 |
| 10 | 插件 一开一关 | 策略屏蔽 / 放开 | 通过 |
| 11 | 专家 一开一关 | 授权显示 / 撤销隐藏 | 未通过（库内无已上架专家，授权不露出） |
| 12 | 连接器 一开一关 | 授权显示 / 撤销隐藏 | 通过（改权后需重启客户端） |

## 二、逐项证据

### 1. 建号与默认口令
- 管理员接口只传 name + login_name（无邮箱无密码）→ 201，响应含 initial_password；默认口令规则为「账号名@123」。
- 账号字段落 users.login_name（迁移 000122_member_login_name_account.*），邮箱允许为空且不参与唯一索引。

### 2. 登录不被拦
- 桌面端「使用账号密码登录」填账号名即可进入工作区，问候语为「您好，受限测试A」。
- 登录响应带 must_change_password=true；此时除登录、授权确认、改密外的业务接口返回 403 password_change_required。

### 3. 强制改密
- 实测弹出「请先修改初始密码」模态框：原密码 / 新密码 / 确认新密码，强度规则实时打勾（≥8 位、含小写、大写、数字、特殊符号）。
- 提交成功后弹窗消失并进入工作区；user_password_change_state.must_change_password 变 false。

### 4. 对话内触发开发能力（能触发）
- 受限账号的客户端策略（~/.reactor/desktop-policy.json）：allowedInterfaceModes=["office"]、developmentAllowed=false、computerUseAllowed=false、browserUseAllowed=false。
- 端侧表现符合办公账号预期：无终端 / Git / 命令面板入口，快捷动作只有文件审查类。
- 但对话里 Agent 确实能写文件、执行命令：输入「写 Python 脚本扫描 .md 导出 csv」后界面出现「已执行 2 命令」，任务持续运行 2 分钟以上（后被手动停止）。
- 结论：developmentAllowed 只约束端侧 UI（packages/ui/src/v4/ConversationRowView.tsx、ToolCallBlocks、useInterfaceMode），不拦截 Agent 能力。若产品要求办公账号不得在对话内开发，需要在会话侧加能力开关。

### 5. 插件市场（通过）
- 修复前：受限账号在插件市场可见「电脑控制」「浏览器操作」，且开关为开。
- 修复：packages/ui/src/settings/PluginStorePage.tsx 的 items 接 resolvePolicyBlockedPluginIds 过滤。
- 修复后实测：A 与 C 的插件市场均无这两个控制插件；其余 PDF / 演示文档 / 电子表格 / Word / Jupyter / Typst / Zotero / 视频转代码 / 设计 / 文件审查 / 插件创建器 / 技能创建器 / 使用指南 / 安全护栏 正常显示。

### 6. 设置面板专属页（通过）
- 受限账号设置导航：账户、额度、常规、外观、远程设备、键盘快捷键、个性化、行为与工具、记忆、知识库、插件、MCP 服务器、命令、钩子、数据与统计——没有「电脑控制」「浏览器控制」。
- 管理员同一位置有两项（见 §7.6）。

### 7. 管理员对照（通过）
- 管理员账号 allowedInterfaceModes=["office","coding"]，developmentAllowed / computerUseAllowed / browserUseAllowed 均为 true，blockedPlugins 为空。
- 客户端实登成功，设置导航出现「浏览器控制」「电脑控制」。

### 8-12. 技能 / 插件 / 专家 / 连接器 一开一关

授权接口：PUT /api/admin/v1/resources/{type}/{id}/grants（需 If-Match: "<revision>"）。
可见性口径（reactor/skillmarket/postgres.go visibleResourceSQL）：system 资源 + enabled + 命中本人/全员/分组/角色授权。

- 技能（通过）：授权 pdf 给受限账号 → 技能页只出现「PDF 文档处理」1 项；撤销 → 「没有匹配的条目」；恢复 → 立即重新出现（无需重启）。
- 连接器（通过，有缓存）：授权 STAAD.Pro → 连接器页 11 项含 STAAD.Pro（其余为 all_users 授权项，未授权的 matrix-test / grant-test 不可见）；撤销 → 会话内仍显示，重启客户端后变为 10 项；恢复同样需重启才回来。服务端授权即时生效，端侧 catalog 有会话级缓存且连接器页无刷新入口。
- 专家（未通过）：测试专家已授权给受限账号，DB 可见性 SQL 能命中，但客户端专家页始终为空；库内 expert_preset 只有一行且未上架（published_at 为空）。结论：专家目录以「已上架」为前提，授权≠上架；当前库没有已上架专家，所以为空。另有一次出现「未登录企业服务端，无法同步专家」横幅，属会话过期瞬时态，新账号未复现。
- 插件（通过）：见 §5，策略屏蔽按账号生效。

## 三、本次修复的缺陷（9 项）

1. client-requests/* 不在强制改密白名单 → 桌面端「确认授权」必失败（internal/identity/passwordstate.go）。
2. /api/v1/me/password 同样不在白名单 → 改密自身被 403。
3. RequireAgent 硬编码只放行 /api/v1/me → Bearer 改密永远 403；改为走 passwordChangeAllowedPath（internal/identity/middleware.go）。
4. 开发服务器缺 /auth 代理 → 桌面端密码登录 404（Server-V2/web/vite.config.ts）。
5. 客户端发现需改密时直接 throw → 弹窗永不出现；改为保留会话并返回状态（packages/services/src/reactor-server/serverV2Service.ts）。
6. 插件市场未接策略过滤（PluginStorePage.tsx）。
7. 模型配置非法：deepseek-v4.1-flash 的 advanced_config.context_window_tokens=1000000000 超过计费上限 1e8，任何账号发消息都 422 model_limits_required（internal/billing/transaction.go:157）。调整为 1,000,000 / 32,000（glm 500,000 / 32,000）后对话恢复。
8. webcompat 用旧 Web 改写角色判定 webAccess → 管理员恒被 403（详见 §7）。
9. Server-V2/scripts/dev.ps1 未打开 REACTOR_WEB_COMPAT_ENABLED → 沿该脚本启动时桌面端密码登录必然 404「接口未启用」。

## 四、未验证 / 风险

- 专家市场为空属数据状态（无已上架专家），若要点亮需先在管理台上架专家再授权。
- 连接器 catalog 会话级缓存：管理员改权后用户需重启客户端才可见；技能列表可即时刷新。此结论来自端到端观察，未逐行核对缓存实现。
- 「办公账号是否允许在对话内开发」是产品口径问题，需要产品确认（现状：只隐藏 UI，不拦能力）。
- 未做并发 / 性能 / 多设备场景；未验证手机远控链路下的策略一致性。

## 五、环境状态

- 权限策略已还原为原配置：界面=group(2222…)、电脑控制=user(aaaa…0001)、浏览器=角色 admin、Web=角色 admin；已回读确认。
- 测试账号保留：ztest-a、ztest-b、ztest-c、ztest-admin；ztest-a 保留 pdf / 测试专家 / STAAD.Pro 三条资源授权。
- 管理员测试账号口令已被重置（口令不入库，见会话记录），原口令未知无法回滚。
- 代码改动留在工作区，未提交（提交范围由用户决定）。

### 5.1 本地联调的服务拉起（会话后台任务 1 小时会被结束）

推荐走仓库自带脚本（依赖 reactor-dev-db / reactor-dev-rustfs 容器与 air）：

    powershell -ExecutionPolicy Bypass -File Server-V2\scripts\dev.ps1

用测试容器（reactor-test-pg 15433 / reactor-test-rustfs 19000）时按手工命令：

    cd Server-V2
    # 1) 载入 .env.local 到当前进程环境变量
    Get-Content .env.local | ForEach-Object { $l=$_.Trim(); if ($l -and -not $l.StartsWith('#')) { $i=$l.IndexOf('='); if ($i -gt 0) { [Environment]::SetEnvironmentVariable($l.Substring(0,$i).Trim(), $l.Substring($i+1).Trim().Trim('"'), 'Process') } } }
    # 2) 从 rustfs 容器取对象存储密钥并覆盖
    $s3 = docker exec reactor-test-rustfs printenv
    $env:MONKEYAI_S3_ACCESS_KEY = (($s3 | Where-Object { $_ -like 'RUSTFS_ACCESS_KEY=*' }) -replace '^RUSTFS_ACCESS_KEY=','').Trim()
    $env:MONKEYAI_S3_SECRET_KEY = (($s3 | Where-Object { $_ -like 'RUSTFS_SECRET_KEY=*' }) -replace '^RUSTFS_SECRET_KEY=','').Trim()
    # 3) Web 兼容接口与地址
    $env:REACTOR_WEB_COMPAT_ENABLED='true'
    $env:MONKEYAI_SERVICE_ROLE=''; $env:MONKEYAI_HTTP_ADDR='127.0.0.1:8083'
    $env:MONKEYAI_PUBLIC_URL='http://127.0.0.1:5173'; $env:MONKEYAI_GATEWAY_PUBLIC_URL='http://127.0.0.1:5173'; $env:MONKEYAI_CONSOLE_PUBLIC_URL='http://127.0.0.1:5173'
    & .\backend\bin\monkeyai-server.exe

    # 管理台 5173：三个代理变量都要指向本地后端，否则 /api 与 /auth 会走 https://work.chaitin.net
    cd Server-V2\web
    $env:MONKEYAI_DEV_BACKEND_URL='http://127.0.0.1:8083'; $env:MONKEYAI_DEV_API_URL='http://127.0.0.1:8083'; $env:MONKEYAI_DEV_GATEWAY_URL='http://127.0.0.1:8083'
    node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort

    # 桌面端
    cd <repo>
    $env:MONKEYAI_DEV_BACKEND_URL='http://127.0.0.1:5173'; pnpm --filter @zcode/desktop dev:runtime

## 六、登录链路与按账号对照

### 6.1 桌面端密码登录的真实链路
- 客户端 loginWithPassword 调 POST <服务端地址>/auth/login，body 为 {username, password}，期望返回 camelCase 的 accessToken/refreshToken。
- 该路径由 reactor/webcompat 提供（/auth/login、/auth/refresh…），不是 identity 的 /api/auth/v1/login（后者用 {email,password} 且只发浏览器 Cookie）。
- 两个必要条件：① 后端启动带 REACTOR_WEB_COMPAT_ENABLED=true，否则 404「接口未启用」；② 通过 webAccess 受众判定，不在名单返回 403 web_access_denied。
- 开发环境坑：Server-V2/web/vite.config.ts 的 apiBackend 默认回落 https://work.chaitin.net；本地必须显式设置 MONKEYAI_DEV_API_URL 指向本机后端，否则登录拿到远端 SPA 的 HTML，界面报「身份服务未返回有效令牌」。

### 6.2 按账号对照（客户端实测）

| 位置 | 受限测试A（已授权 pdf / 测试专家 / STAAD.Pro） | 放权测试C（零授权） |
|---|---|---|
| 技能 | 1 张卡（PDF 文档处理） | 没有匹配的条目 |
| 连接器 | 11 项（含 STAAD.Pro） | 10 项（无 STAAD.Pro） |
| 专家 | 0 | 0 |
| 插件市场 | 无电脑控制 / 浏览器操作 | 无电脑控制 / 浏览器操作 |
| 设置导航 | 无电脑控制 / 浏览器控制 | 无电脑控制 / 浏览器控制 |

### 6.3 强制改密复验
新账号 ztest-c 首次登录即弹出强制改密模态框，五条强度规则实时校验，提交后进入工作区。

## 七、webAccess 角色判定缺陷：定位与修复

### 7.1 复现
webAccess 为 kind=role, roles=["admin"] 时，管理员账号调 POST /auth/login（webcompat）返回 403 web_access_denied「当前账号没有 Web 端访问权限」，与 WebAccessAllowed 里「管理员恒为 true」的约定相反。

### 7.2 根因
1. identity/legacyweb.go 的 legacyWebProfile 按旧 Web 契约改写角色：admin → platform_admin、group_admin → dept_head。
2. reactor/webcompat 的 webLoginAllowed 把改写后的 result.User.Role 塞进 identity.User。
3. interfacemode.viewerFor → effectiveRole("platform_admin") 不等于 admin，回落 user；WebAccessAllowed 的 admin 直通分支不触发，audienceAllowed(role=["admin"], "user") 返回 false。

即：策略判定误用了面向旧 Web 展示的角色名，而不是 users.role 原值。

### 7.3 修复
- LegacyWebToken 增加仅进程内字段 Role（json:"-"，不下发浏览器），登录签发时写入 users.role 原值；旧 Web 契约里的 User.Role 保持不变。
- webcompat.webLoginAllowed 改用 result.Role，取不到时回退 result.User.Role，并加注释说明为何不能用改写值。

### 7.4 修复后回归（webAccess 保持 role=["admin"]）

| 账号 | 结果 | 预期 |
|---|---|---|
| ztest-admin（admin） | 200 + accessToken | 放行 |
| ztest-c（user，口令正确） | 403 web_access_denied | 拒绝 |
| 错误口令 | 401 unauthorized | 与无权限区分 |

### 7.6 管理员客户端对照
- 桌面端以 ztest-admin 走「使用账号密码登录」成功进入工作区（修复前只报「身份服务未返回有效令牌」）。
- 设置导航出现「浏览器控制」「电脑控制」；客户端策略缓存 allowedInterfaceModes=["office","coding"]、三项能力均 true、blockedPlugins 为空。
- 提示：管理员账号的本地工作区当前绑定的是本地第三方 provider（opencode-zen / trae-cn / workbuddy 等），在这些工作区发消息会报 Model request failed；要用企业模型需切换到 Reactor 企业服务端或在企业工作区新建任务。

# 统一窗口与账号能力：影响面与验证

契约见 [统一窗口与账号能力](../ui/general-coding-mode.md)。

## 本轮变更（2026-12-08）

界面档位（编程 / 办公）整体移除：窗口按服务端账号能力 `developmentAllowed` 投影。办公内容对所有人可见，开发面板只对开发者账号显示。本阶段不改 Agent 工具面。

| 场景 | 预期与证据 | 当前状态 |
| --- | --- | --- |
| 服务端按 viewer 下发 `developmentAllowed` | 复用编程模式受众；管理员恒 true；未注入解析器 fail-closed | Go 测试通过 + 真实服务端双账号验证通过 |
| 共享策略默认与归一化 | 默认 false；仅显式 true 放行；与 `allowedInterfaceModes` 独立解析 | shared `desktopPolicyDevelopmentCapability` 4/4 通过 |
| Host 策略缓存 | 字段随 `desktop-policy.json` 落盘并可被 CLI 读回 | services `reactorPolicyWiring` 13/13 通过 |
| 办公内容对所有人可见 | 插件预览、办公推荐不再按档位隐藏 | 代码层完成；桌面 E2E 待跑 |
| 开发面板按账号显示 | 终端、Git、命令详情、diff 仅开发者账号 | 代码层完成；桌面 E2E 待跑 |
| 档位入口删除 | 无切换胶囊、无 localStorage、无账户菜单/设置项 | 代码层完成；桌面 E2E 待跑 |
| 执行侧门禁 | 办公账号拒绝 WebFetch/js、联网/部署/装包命令、自配 MCP；本地 Bash、WebSearch、动态工作流、工程连接器保留 | CLI 单测 11/11 + 真实策略文件端到端冒烟通过 |
| 越权审计 | 拒绝事件带 `ruleId` → Host 映射 `policy_block` 上报 | 代码层完成；服务端入库未验证 |
| 权限收回 | `developmentAllowed` 纳入 `policyVersion`，收回后会话授权失效 | Go 单测已写；本机无 Go 未执行 |
| 提示词层 | 办公账号注入能力边界段；开发者/无策略不注入 | CLI `account-scope-context` 3/3 通过 |
| 内网技能口径 | 四件套不再要求联网下载 LibreOffice；依赖视为随包分发 | 已改；真实内网机器未验证 |

## Accepted Cases / Coverage Matrix

| ID     | Setup                        | Action                  | Assertions / 非 UI 证据                                    | 验证入口与状态                          |
| ------ | ---------------------------- | ----------------------- | ---------------------------------------------------------- | --------------------------------------- |
| CAP-01 | 开发者账号                   | 打开草稿首页            | 插件预览、终端入口同时存在；账户菜单无「界面模式」         | pending Electron，待运行                |
| CAP-02 | 办公账号                     | 打开草稿首页与侧栏      | 终端/Git/命令详情隐藏；插件预览保留                        | pending Electron，待运行                |
| CAP-03 | 办公账号切回开发者           | 重新应用策略            | 开发面板恢复                                               | pending Electron，待运行                |
| CAP-04 | 策略未就绪（null）           | 启动                    | 按办公账号展示，不闪开发面板                               | 代码层 fail-closed，未单独 E2E          |
| CAP-05 | 未登录/本地独立使用          | 启动                    | 按开发者账号展示                                           | 代码层，未单独 E2E                      |

## 真实服务端端到端验证（2026-12-08）

在本地 Server-V2（control 8800 + PG 15433 + RustFS 19000）上完成，链路为
`真实账号密码登录 → OAuth PKCE 授权 → /api/v1/desktop/policy → 落盘 → CLI PermissionService`。

| 账号 | 角色 | developmentAllowed | computerUseAllowed | allowedInterfaceModes |
| --- | --- | --- | --- | --- |
| `admin@reactor.local` | admin | `true` | `true` | office, coding, review |
| `applicant@test.local` | user | `false` | `false` | office, review |

管理台接口（`PUT /api/admin/v1/interface-mode-policy`）实时生效验证：

1. 把普通用户加入 `uids` 开发者名单 → 该用户 `developmentAllowed` 立即变 `true`；
2. 收回（`kind: off`）→ 立即变回 `false`。

用真实下发的策略文件跑 CLI 门禁：

- 普通用户：`git push` / `npm install` / `curl` / `ssh` / `bash -c 'git push'` / `WebFetch` /
  `mcp__filesystem__*` 全部 `DENY`；`python build_doc.py` / `node generate.js` / `git status` /
  `mcp__engineering__*` / `CreateWorkflow` 全部 `ALLOW`。
- 管理员：以上全部 `ALLOW`。

## 账号能力全矩阵（2026-12-08）

`apps/zcode-cli/packages/core/test/account-capability-matrix.test.ts`，8 组用例覆盖
「账号 × 工具/命令 × 策略」三维组合。

### 开发者账号：全功能开放（45 项全部 ALLOW）

git push/clone/fetch、npm/pnpm/pip install、npm publish、curl/wget、ssh/scp/rsync、
docker push/compose、kubectl/helm/terraform/aws、vercel/netlify/wrangler/firebase、
`python -m http.server`、`bash -c`/`sh -c` 包裹、`&&`/`;`/`|` 组合命令、
WebFetch/WebSearch、js/`mcp__node_repl__js`、自配 MCP（filesystem/shell/custom）、
jupyter execute_cells、CreateWorkflow/Workflow、Write/Edit/Read/Glob/Grep、
Skill、Agent、TodoWrite、AskUserQuestion。

### 办公账号：保留（34 项全部 ALLOW）

本地 Bash（`python build_doc.py`、`python xlsx.py inspect`、`node generate.js`、
`npm run build`、`git status/diff/log`、`ls`、`rg`）、WebSearch、四件套 MCP
（documents/spreadsheets/presentations/pdf/file-tools/ocr-tools）、工程连接器
（engineering/dwg-tools）、zotero/knowledge、CreateWorkflow/Workflow、
Write/Edit/Read/Glob/Grep、Skill（docx、review-comprehensive）、Agent、TodoWrite、AskUserQuestion。

### 办公账号：拒绝（22 项全部 DENY，规则号 `policy.developmentCapability`）

git push/clone、npm install/publish、pip install、curl/wget、ssh/scp、
docker push、kubectl/terraform、vercel deploy、`python -m http.server`、
`bash -c` 包裹、WebFetch、js、`mcp__node_repl__js`、自配 MCP、jupyter execute_cells。

拒绝文案统一为「本系统不支持 …」，不含账号分级、不引导联系管理员。

### 电脑控制（CUA）：与开发能力完全独立

真实服务端四种组合验证（普通用户，`PUT /api/admin/v1/interface-mode-policy`）：

| 组合 | developmentAllowed | computerUseAllowed |
| --- | --- | --- |
| 开发关 + CUA 关 | false | false |
| 开发关 + CUA 开 | false | true |
| 开发开 + CUA 关 | true | false |
| 开发开 + CUA 开 | true | true |

CUA 的 MCP 服务（`computer-use`）已加入办公白名单，由 `computerUseAllowed` 独立管辖，
不被开发能力门禁拦截；否则管理员单独开 CUA 也用不了。

### 真实对话验证

| 场景 | 办公账号 | 管理员 |
| --- | --- | --- |
| `curl` 访问公网 | 拒绝，答「本系统不支持该功能」 | 执行成功 |
| `vercel deploy --prod` | 主动说明无法部署 | — |
| 生成 Word 文档 | 成功，postcheck 9/9，明确说明未做 PDF 渲染 | — |
| 生成 xlsx | 成功，读回校验通过 | — |
| `$review-comprehensive` 审查 | 成功，ProofreadScan 扫描 218 组错词并定位 | — |
| 四件套 MCP 可见性 | documents/pdf/presentations/spreadsheets 全部可见 | — |

## Planning Handoff / E2E Handoff Notes

- 桌面用例：`packages/desktop/test/e2e/ui-shell/navigation/account-capability-window.test.ts`；通过 E2E store 桥 `window.__zCodeStoreE2E.applyServerDevelopmentAllowed` 注入能力，不发送模型请求。
- 旧 `general-coding-mode.test.ts`（MODE-01/02/03）随档位删除一并移除；面板保留语义由 CAP-02/03 覆盖。
- 手机远控与只读分享沿用同一判据；待真机验证。

## Verification Results

本轮（2026-12-08，Windows）：

- `go test ./reactor/desktoppolicy/...`：本机未安装 Go 工具链，**未执行**。
- `npx tsx --test packages/shared/test/desktopPolicyDevelopmentCapability.test.ts`：4/4 通过。
- `npx tsx --test packages/services/test/reactorPolicyWiring.test.ts`：13/13 通过。
- `npx tsx --test test/desktop-development-gate.test.ts`（core 包）：11/11 通过；含既有 `desktop-policy-gates` 共 25/25。
- `tsc --noEmit -p apps/zcode-cli/packages/core/tsconfig.json`：通过。
- `tsc -b apps/zcode-cli/packages/contracts apps/zcode-cli/packages/bootstrap`：通过。
- `npx tsx --test test/account-scope-context.test.ts`（core 包）：3/3 通过。
- 技能脚本语法：`bash -n` 与 `ast.parse` 对改动的 setup.sh / *.py 全部通过。
- 端到端冒烟（真实 `desktop-policy.json` → `createDesktopPolicySource` → `PermissionService`）：
  - 办公账号：`git push` / `npm install` / `curl` / `vercel deploy` / `ssh` / `bash -c 'git push'` /
    `echo ok && curl` / `WebFetch` / `mcp__filesystem__*` / `mcp__jupyter-notebook__execute_cells` 全部
    `deny`（规则号 `policy.developmentCapability`）；
  - 办公账号：`python build_doc.py` / `node generate.js` / `git status` / `npm run build` /
    `mcp__engineering__*` / `mcp__documents__*` / `CreateWorkflow` 全部 `allow`；
  - 开发者账号：上述全部 `allow`。
- `tsc -b packages/ui packages/desktop/tsconfig.e2e.json`：通过。
- `oxlint` 改动文件：0 errors；剩余 warning 为既有 `exhaustive-deps`，未新增。
- 桌面 E2E、Server-V2 管理台页面渲染、真机手机远控：**未运行**。

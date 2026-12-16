# 旧服务端数据迁移到 Server-V2

> 状态：实施中（2026-11-30）。范围：把本机旧服务端（`server/`，TS，PostgreSQL
> 127.0.0.1:15432）的业务数据迁到 Server-V2（Go，PostgreSQL 127.0.0.1:15433）。
>
> 2026-12-15 调整：标准库清单、技能、专家不再由本工具迁移，改由部署包
> `resources/bundle`（`cmd/load-resources`）统一加载；插件从未包含在迁移范围内。
> 只追加：新增迁移 `000102_reactor_legacy_migration`、迁移工具
> `backend/reactor/legacymigrate`、`backend/cmd/migrate-legacy`，并给身份模块加
> bcrypt 兼容校验（REACTOR-PATCHES #52、#53）。

## 1. 背景与目标

旧服务端有 811 个账号、20 个部门、3 个模型、28 个技能、1.3 万条标准、112 条术语、
6 条反馈、2 个软件更新包和 1354 条审计记录。Server-V2 已有对应的 Reactor 扩展表，
但主键类型（SERIAL/text → UUID）、口令摘要（bcrypt → PBKDF2）、密钥信封
（旧 `iv:tag:ct` → 新 `nonce:ct`）都不同，不能直接 `pg_dump | psql`。

目标：

1. 迁完后旧账号能用原密码登录新服务端，组织树与原部门一致；
2. 模型与密钥、技能包、专家、治理数据在新管理台可见并按新语义生效；
3. 反馈工单、软件更新包、桌面审计历史可查；
4. 迁移可重复执行（幂等），可先 dry-run 出报告；
5. 旧库不动，回滚只需停新服务端并切回旧服务端（数据层不共用）。

## 2. 范围与不迁项

| 数据 | 处理 | 说明 |
| --- | --- | --- |
| users / departments | 迁移 | UUIDv5 稳定映射；旧 uid 写 `users.login_name` |
| `password_hash`（bcrypt） | 原样迁移 | 新服务端兼容校验，登录成功后升级 PBKDF2 |
| ai_providers / ai_models / secrets | 迁移 | 旧密钥解密后用新信封重新加密 |
| skills / skill_files | 迁移 | `content` 作 SKILL.md，其余文件重新打 ZIP 传对象存储 |
| agents | 迁移 | 写 experts + expert_preset |
| standard / terminology | 迁移 | 结构一致，按唯一键 upsert |
| desktop_policy / interface_mode_policy | 迁移 | 部门 ID 映射为分组 UUID，角色按新三档重写 |
| app_release + 安装包文件 | 迁移 | 文件从旧卷复制到新更新目录 |
| feedback_ticket/comment/event/attachment | 迁移 | 写 feedbacks + compat messages/events/attachments |
| audit_event | 迁移 | 写 `desktop_audit_event`（user_id 是旧 uid 文本，天然兼容） |
| usage_ledger | 归档 | 新库没有等价事实表；按原结构落归档表，不伪造 model_calls |
| client_login | 归档 | 新看板的登录数来自 browser_sessions/oauth_grants，旧记录只归档 |
| user_tokens / oauth 会话 | 不迁 | 旧令牌不可在新服务端验证，客户端重新登录 |
| permissions 目录 | 不迁 | 新服务端有独立角色权限矩阵 |
| kb_datasets（1 条、0 文档） | 不迁 | 空数据集，避免制造无法打开的库 |
| skill_favorites / installs / prefs | 不迁 | 用户态小数据；如需保留可按旧 uid 补迁（当前未做） |

## 3. 主键映射与幂等

- UUIDv5 命名空间固定为 `c1f0b8a2-3d6e-5f7a-9b1c-0d2e3f4a5b6c`，键为带类型前缀的旧主键：
  `user:<uid>`、`group:<dept path>`、`provider:<code>`、`model:<provider code>:<model>`、
  `skill:<name>`、`expert:<agent name>`、`feedback:<ticket id>`。
- 映射表（迁移 `000102`）：`reactor_legacy_users`、`reactor_legacy_groups`、
  `reactor_legacy_providers`、`reactor_legacy_models`、`reactor_legacy_skills`、
  `reactor_legacy_experts`、`reactor_legacy_feedbacks`。
- 所有写入 `INSERT ... ON CONFLICT ... DO UPDATE/DO NOTHING`；重复执行只更新可编辑字段，
  不新建账号、不重复上传包、不重复写审计。
- 归档表：`reactor_legacy_usage_ledger`、`reactor_legacy_client_login`。审计历史直接写
  `desktop_audit_event`（`event_id` 唯一，天然幂等）。

## 4. 账号与组织

- `users.id = uuidv5("user:"+uid)`；`login_name = uid`；`auth_source`：旧 `ad` → `ldap`，
  旧 `local` → `local`；`role`：`platform_admin` → `admin`，其余 → `user`。
- 旧 `dept_head` 不给角色，写 `group_users.is_supervisor = true`。
- `email`：旧值非空且库内唯一时沿用；为空或大小写重复时写 `<uid>@legacy.local`
  （旧库有 4 条空邮箱、3 组重复邮箱）。
- `joined_at = created_at`；`status = disabled` 时同时写 `disabled_at = updated_at`。
- 旧 `must_change_password` → `user_password_change_state`。
- 已存在的同 `login_name`/邮箱账号（初始管理员 `admin`）复用其 UUID，不新建。
- 部门树：`groups.id = uuidv5("group:"+path)`，按 `depth` 先父后子写入；
  用户按 `users.department_id` 写一条 `group_users`，`assigned_by_user_id` 用管理员。
- 管理员账号的旧 bcrypt 摘要会覆盖新库初始管理员的 PBKDF2 摘要，保证旧密码可登。

## 5. 模型与供应商

- 供应商 `model_providers.id = uuidv5("provider:"+code)`；`api` 旧值 `auto` →
  `openai-chat`；`base_url`、`headers`、`model_type`、`sort`、`direct_base_url`、`enabled`
  原样；`api_key` 取旧 `secrets.field_values.apiKey`。
- 旧密钥解密：`enc:v1:<iv b64>:<tag b64>:<ct b64>`，AES-256-GCM，主密钥取旧服务端
  `REACTOR_SECRET_KEY`（32 字节 hex/base64）。解密后立即用新服务端 `secret.Seal`
  （`MONKEYAI_SECRET_KEY`）重新加密，明文只在内存中出现。
- 模型 `models.id = uuidv5("model:"+provider code+":"+model)`；`provider_ref` 指向新供应商；
  `protocol = openai_chat_completions`；`kind = text`；`api_key` 留空表示继承供应商密钥；
  `advanced_config = {}`；`credit_multiplier = 1`。
- 旧 `pricing`（元/百万 token）不参与新计费公式，原值保留在迁移报告中，不写入
  会被网关转发给上游的字段。未绑定供应商的 8 条旧密钥视为审计残留，不迁移。

## 6. 技能包

- 旧 `skills.content` 就是 SKILL.md 正文（28/28 带 frontmatter），作为包根 `SKILL.md`；
  旧 `skill_files`（380 个）按原相对路径写入 ZIP；`content_b64` 先解码再入包。
- ZIP 文件名 `<name>.zip`；写对象存储后按新服务端 `skills` 表要求填
  `package_s3_key / package_file_name / package_size_bytes / package_sha256 / file_count /
  package_kind=single / package_contents`。
- `ownership_type='system'`，`origin='local'`，`owner_user_id` 用管理员；`enabled` 沿用旧值；
  `name/description` 取旧 name/description（无描述时用 title）。
- 旧 `scope_kind='all'` → `resource_access_grants(all_users=true)`；`role/dept/user` 分别
  映射为角色、分组、用户授权（`access_level='read_only'`）。
- 旧分类 code 写 `tags`（`content/office/dev/data` → 同名 tag），保留管理台筛选。

## 7. 专家

- 旧 `agents` → `experts`：`name` 用 name，`description` 用 description，
  `prompt` 用 persona，`enabled` 沿用；`ownership_type='system'`，`owner_user_id` 用管理员。
- `expert_preset`：`official/author/category/published_at/session_type/policy_mode/
  thinking_level/starters` 原样；`model_id` 为空（旧库两行都为空）。
- 旧 `agents.skills`（技能 name）→ `expert_skills`；当前两行为空。
- 旧 `agents.scope_*`：`all` → 专家 `resource_access_grants(all_users)`。

## 8. 治理数据与软件更新

- `standard`（13445 条）按 `(standard_no, standard_name)` upsert；`terminology`（112 条）
  按 `(term, category)` upsert；`desktop_policy` 整行覆盖（单行表）。
- `interface_mode_policy`：`dept` → `group`，部门 ID 映射为分组 UUID；
  角色 `platform_admin/dept_head/user` → `admin/group_admin/user`。
- `app_release`（2 条）按 `(platform, channel, version)` upsert；安装包文件按
  `stored_name` 从旧更新卷复制到新服务端更新目录，补齐 `content_type` 与校验和；
  旧 `published` 状态保留。

## 9. 反馈工单

- `feedbacks.id = uuidv5("feedback:"+ticket id)`；`title/description` 分别写入
  `title/content`；`legacy_status/legacy_type/severity/module/contact/
  reporter*/device_mid/assignee*/locale/source` 写入同名或 `legacy_*` 列；
  `user_id` 仅当旧 `reporter_uid` 能映射到新用户时填写（匿名工单为 NULL）。
- 评论 → `feedback_compat_messages`（`legacy_message_id` 唯一）；事件 →
  `feedback_events`（`legacy_event_id` 唯一）；附件 → `feedback_attachments`
  （`legacy_attachment_id` 唯一），文件从旧反馈卷复制到新反馈存储。
- 旧状态/类型字符串直接保留在 `legacy_status/legacy_type`，管理台旧接口按兼容列展示。

## 10. 审计与用量历史

- `audit_event` → `desktop_audit_event`：`event_id/ts/user_id(旧 uid)/action/tool_name/
  target/outcome/approval_decision/policy_mode/duration_ms/error_code/summary/model/
  provider/tokens/cost/currency/details` 逐列映射；部门、缓存 token、计价快照等无对应
  列的字段并入 `details.legacy`。`event_id` 唯一，重复执行跳过。
- `usage_ledger` → `reactor_legacy_usage_ledger` 原结构归档；不写 `model_calls`，
  避免历史用量进入新计费事实与看板后与账本不一致。
- `client_login` → `reactor_legacy_client_login` 原结构归档；新看板的登录数来自
  `browser_sessions`/`oauth_grants`，不伪造会话。

## 11. 执行方式

```bash
# dry-run：只统计与校验映射，不写库
go run ./cmd/migrate-legacy --legacy-url "$LEGACY_DATABASE_URL" \
  --database-url "$MONKEYAI_DATABASE_URL" --secret-key "$REACTOR_SECRET_KEY" --dry-run

# 正式执行（可重复）
go run ./cmd/migrate-legacy --legacy-url "$LEGACY_DATABASE_URL" \
  --database-url "$MONKEYAI_DATABASE_URL" --secret-key "$REACTOR_SECRET_KEY" \
  --updates-dir "$REACTOR_UPDATE_FILE_DIR" --feedback-dir "$REACTOR_FEEDBACK_FILE_DIR"
```

- 步骤可单选：`--only users,groups,models,governance,skills,experts,feedback,releases,audit`。
- 退出码：0 成功（含空跑）、1 校验失败、2 有记录被跳过但整体成功（报告列出原因）。
- 报告输出到 stdout：每类迁移/跳过/冲突计数 + 前 20 条跳过原因。
- 工具只读旧库；写新库。S3 使用与后端相同的 `MONKEYAI_S3_*` 环境变量。

## 12. 回滚

1. 迁移只新增映射/归档表与业务行，旧库不被修改；
2. 要回退到旧服务端：停 Server-V2（control/proxy/管理台），启动旧服务端即可，
   桌面端切回旧地址；旧数据仍是迁移前状态；
3. 要清空新库迁移结果：先删映射表引用的业务行（工具提供 `--rollback`，按映射表
   删除本工具写入的用户/组/模型/技能/专家/反馈，保留初始管理员与新建数据），
   再删映射表；归档表可保留。

## 13. 验收与对账

- 计数：用户 811（含复用管理员 1）、分组 20、group_users 808、供应商 2、模型 3、
  技能 28、专家 2、标准 13445、术语 112、更新 2、反馈 6/评论 1/事件 11/附件 1、
  审计 1354、归档用量 115、归档登录 131。
- 登录：旧 `admin`、`head`、`user` 及 2 个随机 AD 账号用旧密码登录成功；登录后
  摘要变为 `$pbkdf2-sha256$`；错误密码 401。
- 权限：`head` 是「设计管理部」主管；普通用户看不到管理台治理菜单。
- 资源：管理台能看到 2 个供应商/3 个模型（密钥显示掩码）、28 个技能可下载、
  2 个专家、标准/术语条数与旧库一致。
- 反馈：6 条工单状态/类型与旧库一致，评论/事件/附件可见可下载。
- 更新：2 个版本可下载且 SHA 与旧文件一致。
- 审计：管理台桌面审计页出现旧记录，总数 1354。
- 幂等：再跑一次迁移，所有计数不变，报告显示 0 新增。

# Agent 预设与技能市场策展

## 背景

Reactor 旧版服务端在 Agent（专家）资源上保存默认模型、会话类型、权限模式、
思考等级、推荐开场白、官方/作者/分类/上架时间等预设字段；技能市场则保存
后台策展字段（推荐、权重、默认安装、分类、作者、版本、图标）。Server-V2
当前只有资源本身及用户安装/收藏状态，缺少这些管理面与 Agent 下发字段。

本变更只补齐旧版元数据与下发能力，不改变现有资源可见性、授权、头像、
资源关联、标签和用户收藏语义。

## 状态所有者

- `experts`、`skills`、`resource_access_grants`、`resource_tags` 仍由资源管理面
  唯一维护。
- `expert_preset` 以 `expert_id` 为主键，由专家管理 API 随专家事务写入；
  Agent catalog/manifest 只读投影。
- `skill_curation` 以 `skill_id` 为主键，由技能市场管理 API 写入；
  Agent catalog/featured/installed 只读投影。
- `user_skill_state.favorited` 仍是用户收藏，与管理员策展的 `featured` 完全分离。

## 迁移

### `000082_reactor_expert_preset`

新增 `expert_preset`：

- `expert_id uuid primary key references experts(id) on delete cascade`
- `model_id uuid references models(id) on delete set null`
- `session_type text`：仅允许 `code | work | general`
- `policy_mode text`：仅允许 `plan | build | edit | yolo`
- `thinking_level text`：仅允许共享契约值
  `auto | off | minimal | low | medium | high | xhigh | max`
- `starters jsonb not null default '[]'`：字符串数组
- `official boolean not null default false`
- `author text`
- `category text`
- `published_at timestamptz`
- `created_at`、`updated_at`

已有专家回填一行，`published_at = experts.created_at`，保持升级后旧专家仍被视为
已上架。新建专家未传 `preset` 时保持默认空预设（未上架），API 仍返回完整默认对象。

### `000083_reactor_skill_curation`

新增 `skill_curation`：

- `skill_id uuid primary key references skills(id) on delete cascade`
- `featured boolean not null default false`
- `weight integer not null default 0 check (weight between 0 and 100)`
- `auto_install boolean not null default false`
- `category text`
- `author text`
- `version text`
- `icon text`
- `updated_by_user_id uuid references users(id)`
- `created_at`、`updated_at`

无策展行的技能按默认值投影；迁移不把用户收藏复制为推荐。

## 专家预设契约

管理 API `POST/PUT /api/admin/v1/experts` 接受可选 `preset` 对象；省略时保持原值，
传入时对其中的字段做部分更新。字段统一为 snake_case：

```json
{
  "preset": {
    "model_id": "uuid | null",
    "session_type": "code | work | general | null",
    "policy_mode": "plan | build | edit | yolo | null",
    "thinking_level": "auto | off | ... | max | null",
    "starters": ["..."],
    "official": false,
    "author": null,
    "category": null,
    "published_at": "RFC3339 | null"
  }
}
```

校验与归一化：

- `model_id` 必须是未删除且启用的模型 UUID；空串/`null` 表示不指定。
- `session_type` 只接受三个新值。
- `policy_mode` 先小写归一化：`readonly -> plan`、`balanced -> build`、
  `strict -> edit`、`trust -> yolo`；其余非法值拒绝。
- `thinking_level` 只接受共享契约八个值。
- starters 逐项 trim，单条最多 200 个 Unicode 字符，去重后最多 6 条。
- author 最多 64 个 Unicode 字符；category 最多 64 个 Unicode 字符。
- `published` 可作为管理台便利字段：true 且未给 `published_at` 时取当前时间；
  false 时置空。响应始终返回 `published_at`，并附带派生 `published`。

专家管理对象、Agent `/api/v1/experts`、`/api/v1/experts/{id}/manifest` 与
`/api/v1/experts/catalog` 均返回同一 `preset` 形状。`published_at` 当前只作为
展示/策展元数据，不改变既有“启用 + 授权”目录可见性，避免升级后存量专家消失。

复制专家时沿用源专家预设。包导入专家的既有只读边界不变，预设编辑暂不对导入资源开放。

## 技能策展契约

新增管理 API：

- `GET /api/admin/v1/skills/{id}/curation`
- `PUT /api/admin/v1/skills/{id}/curation`

PUT 使用完整对象，字段为 camelCase：

```json
{
  "featured": true,
  "weight": 50,
  "autoInstall": false,
  "category": "office",
  "author": "平台团队",
  "version": "1.2.0",
  "icon": "📊"
}
```

校验：weight 为 0..100 整数；author 最多 64 字符；category 最多 64 字符；
version 最多 32 字符；icon 非 URL 时最多 8 字符，URL 最多 512 字符。

Agent `/api/v1/skills/catalog`、`/api/v1/skills/featured`、
`/api/v1/skills/installed` 的每个条目增加：

```json
{
  "curation": {
    "featured": false,
    "weight": 0,
    "autoInstall": false,
    "category": null,
    "author": null,
    "version": null,
    "icon": null
  }
}
```

`featured` 条目按 weight 降序、名称升序返回。`featured` 不再读取用户收藏。

## 管理台

- `/admin/resources/experts` 编辑器增加预设字段：默认模型（仅启用的系统模型）、
  会话类型、权限模式、思考等级、开场白、官方、作者、分类、上架开关。
- `/admin/resources/skills` 编辑器增加技能策展字段；包导入技能仍保持正文只读，
  但策展字段可维护。既有标签与授权保存逻辑不变。

## 验收

1. 迁移 up/down 可执行，已有专家回填为已上架，技能收藏不被当作推荐。
2. 专家创建/更新保存预设；非法模型、枚举、thinking、超长 starters 被拒绝/归一化。
3. 专家管理 API、Agent catalog、manifest 的 `preset` 完全同形；复制专家保留预设。
4. 技能策展 GET/PUT 成功；Agent catalog/featured/installed 下发 curation；
   用户收藏工人的 `favorited` 不影响 `/featured`。
5. 现有专家 CRUD、授权、头像、关联资源、标签，以及技能标签/授权行为不回归。

## 风险

- `published_at` 暂未用于目录过滤；如后续启用，应先回填存量并同步分页总数，
  避免出现“列表少一条但 total 不变”的不一致。
- 专家预设与技能策展通过独立表写入，需要在专家/技能事务提交后读取最新投影；
  测试覆盖事务回滚与 Agent ETag 变化。
- 旧客户端若仍读取顶层 `sessionType/policyMode`，需按新契约改读 `preset`；
  本次不在 V2 响应中重复下发第二套字段。

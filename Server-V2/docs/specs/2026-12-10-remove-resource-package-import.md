# 移除「资源包导入」（resource package import）功能

## 背景与结论

管理台的「资源包」（`/admin/resources/imports`）用于把厂商发布的资源发布包 ZIP 导入为本地资源（技能/规则/连接器/专家/知识库/设计快照）。业务上不再需要该能力，且与「资源包分发」（`reactor/resourcepack`，桌面端运行资产分发）长期重名混淆，故整体移除：

- 后端删除 `internal/resourceimport` 模块、其 7 条管理面路由与 `api/admin.yaml` 描述；
- 数据库删除 `resource_imports` / `resource_import_sections` / `resource_import_bindings` / `resource_import_uploads` / `resource_import_chunks`（迁移 `000121`）；
- 连带删除依赖 bindings 的「由资源包导入，只读」机制：`resource.Imported`、`RequireEditable`、`Definition.AllowImportedEnabled`，以及 kb/connector/expert 的调用点；
- 前端删除导入页、上传对话框、分卷上传与流式打包库、来源徽标组件及其在技能/专家/规则/工具四页的渲染，以及 nginx 大体积上传 location。
- 保留但已不可达：`resources.imported*ReadOnly` 文案与其四页条件分支、批量清理的 `packageSkipped` 提示（`origin` 不再为 `package`，跳过数恒为 0）。这些属可删除的死分支，本次未动以免改动列表页与批量逻辑。

## 明确不改动

- `internal/skill` 的技能包导入（管理台「导入技能」）与 `reactor/resourcepack`（资源包分发）与其表，二者与本功能无引用关系。
- `resources.origin` 列与 `000018_resource_origin`：该列仍被专家/连接器列表的 keyset 排序使用，且 `session_turn_tools.resource_origin` 属于会话上报字段，保留不动。
- `admin_overrides` / `OverrideFields` 这类通用覆盖管道保留（无导入来源时值为 NULL，行为不变）。
- `internal/designcatalog` 模块及其表保留（设计资源页仍在用）。

## 验收

1. `go build ./...`、`go vet` 通过；sqlc 重新生成后无 diff。
2. 迁移 `000121` 后 `schema/schema.sql` 与库结构一致（`go run ./tools/sqlcschema -check`）。
3. 管理台不再出现「资源包」入口，`/api/admin/v1/resource-imports` 返回 404。
4. 技能导入、资源包分发、技能/专家/规则/连接器列表与批量启停仍可用。

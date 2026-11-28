# 管理台治理页面 Spec v1

> 范围：`Server-V2/web` 的标准清单、术语白名单、规范库、界面模式权限、AD/LDAP 同步日志页面。
> 后端契约见 `docs/未完成/未完成-Server-V2功能补齐-方案-v1.md` 第 3 节；本文件只描述前端职责与假设。

## 1. 路由与权限

| 页面 | 路由 | 菜单分组 | 可见角色 |
| --- | --- | --- | --- |
| 标准清单 | `/admin/governance/standards` | 治理 | admin |
| 术语白名单 | `/admin/governance/terminology` | 治理 | admin |
| 规范库 | `/admin/governance/rule-libraries` | 治理 | admin |
| 界面模式权限 | `/admin/governance/interface-mode` | 治理 | admin |
| 同步日志 | `/admin/system/sync-logs` | 系统设置 | admin |

- `group_admin` 不展示治理菜单，直接访问也重定向到默认管理页。
- 页面只调用 `/api/admin/v1/*`，请求使用相对路径和 `credentials: "include"`。

## 2. 状态所有权

- 列表筛选、分页、当前选中规范库、弹窗草稿属于页面局部状态。
- 标准、术语、规范库、条文和界面模式策略以服务端为唯一事实源。
- 写操作成功后重新读取当前列表；不维护跨页面缓存。
- 同步日志只读，不做本地修改或乐观更新。

## 3. 页面职责

### 标准清单

- 搜索标准编号/名称，按状态、分类筛选，服务端分页。
- 支持新增、编辑、单删、批量删除、JSON 导入、CSV 导出。
- 必填：标准编号、标准名称；日期允许为空。

### 术语白名单

- 搜索术语/别名，按分类筛选，服务端分页。
- 支持新增、编辑、单删、批量删除、JSON 导入。
- 内置术语不可被勾选批量删除，删除按钮禁用；服务端仍负责最终拒绝。

### 规范库

- 左侧库列表支持搜索、状态筛选和分页；右侧展示当前库及条文表格。
- 库支持新增、编辑、删除；条文支持新增、编辑、删除、批量删除和 JSON 导入。
- 条文表格支持搜索、启用状态筛选和分页。
- 只有 `published` 库会由 Agent 面下发，页面用状态徽标提示。

### 界面模式权限

- 单行策略，范围：`off`、`all`、`role`、`group`、`user`。
- 角色复选支持 `admin`、`user`、`group_admin`。
- 本期没有稳定的分组选择 API 接入，分组和用户均使用逗号分隔 UUID 输入，并在表单中提示。
- 空范围不能保存；管理员恒可用编程模式，页面仅提示，不提供关闭入口。

### 同步日志

- 只读展示 `/api/admin/v1/ldap/logs` 最近记录。
- 兼容后端实际字段：`{ logs: [{ id, status, total, created, updated, disabled, started_at, finished_at, message }] }`。
- 支持刷新与状态本地筛选，不提供写入操作。

## 4. API 客户端假设

- 列表查询参数使用方案定义：`page`、`pageSize`、`search`、`status`、`category`、
  `sortField`、`sortOrder`。
- 写请求体字段采用 Go 管理 API 常见的 snake_case：如 `standard_no`、`scope_kind`。
  读取响应同时兼容 camelCase 与 snake_case，避免后端序列化风格差异导致页面空白。
- 标准导出为二进制下载，前端按 `Blob` 处理并复用 JSON 接口的错误解析。
- 所有非 2xx 响应沿用现有 `ApiError` 语义，页面统一显示错误 toast。

## 5. 验收

- `pnpm typecheck`、`pnpm build` 通过。
- 管理台菜单对 admin 展示治理分组和同步日志；group_admin 不可见且直接访问被重定向。
- 五个页面能加载空列表、错误状态、创建/编辑/删除确认弹窗（同步日志除外）。
- 规范库选中状态在筛选后不会指向已不存在的库。
- 界面模式保存前校验所选范围非空。

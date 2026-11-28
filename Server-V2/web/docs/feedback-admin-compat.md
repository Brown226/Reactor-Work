# 管理台反馈工单兼容页 Spec v1

> 范围：`Server-V2/web` 的管理员反馈页 `/admin/settings/feedback`。后端契约固定为
> `/api/admin/v1/feedback/tickets`，本页不修改后端、迁移或 `cmd/server`。

## 1. 目标与边界

- 列表和详情统一读取旧版 9 态反馈兼容 API，不再调用旧版 5 态
  `/api/admin/v1/feedback` 列表接口。
- 页面只保留一条消息事实源：详情响应里的 `ticket.messages`。管理员发送消息后重新读取详情，
  不再并行请求 Batch 3 消息列表，避免同一消息渲染两次。
- 列表筛选、分页、弹窗编辑草稿属于页面局部状态；工单内容、状态、严重度、负责人和消息以服务端
  为唯一事实源。保存或回复成功后刷新列表。

## 2. 接口

| 操作 | 方法与路径 | 关键字段 |
| --- | --- | --- |
| 列表 | `GET /api/admin/v1/feedback/tickets` | `status/type/severity/q/unread/limit/offset` |
| 详情 | `GET /api/admin/v1/feedback/tickets/{id}` | `{ ticket }` |
| 更新 | `PATCH /api/admin/v1/feedback/tickets/{id}` | `{ status?, severity?, assignee_id?, assignee_display? }` |
| 回复 | `POST /api/admin/v1/feedback/tickets/{id}/messages` | `{ body }` |
| 下载 | `GET /api/admin/v1/feedback/tickets/{id}/attachments/{aid}/download` | 二进制附件 |

- 兼容 API 的 `offset` 入参是 1 基：第一页传 `1`，后续页传
  `(page - 1) * pageSize + 1`；列表响应里的 `offset` 是后端归一化后的 0 基值，页面不反向使用。
- 列表固定使用 `limit`/`offset`，URL 继续复用 `page`/`page_size`，以保留现有分页组件与书签行为。
- 状态下拉固定为：已提交、信息不足、已采纳、答复关闭、已归档、已拒绝、开发中、已解决、已上线。
- 严重度可设为 `P1-高`、`P2-中`、`P3-低` 或空；请求可传短值 `P1/P2/P3`，后端归一化。
- 负责人 ID 与展示名均可编辑；空字符串以 `null` 提交，用于清除负责人。

## 3. 展示与安全

- 列表展示状态、未读、标题、类型、严重度、模块、报告人/部门/设备、最近用户活动和操作。
- 详情展示标题、类型、严重度、模块、状态、未读、报告人、报告人账号/部门、设备、负责人、
  最近用户活动、提交/更新时间、描述、联系人、环境、语言、来源、消息、事件流和附件。
- 环境 JSON 递归格式化展示。键名命中授权、Cookie、密码、令牌、密钥、凭据、请求头等敏感语义时，
  值统一显示为 `[redacted]`；事件 payload 不渲染，避免把未知敏感字段带到 UI。
- 附件按 `kind` 展示。图片通过带当前登录 Cookie 的请求读取为 Blob 后预览，并可打开或下载；
  `log`、`other` 和所有其他附件均提供下载链接。
- 打开详情后服务端会清除未读，当前列表行同步熄灭红点；保存状态/严重度/负责人后刷新列表。

## 4. 国际化

- 页面控件、表头、状态、类型、严重度、空态、错误态和事件类型提供简体中文与英文。
- 其他 locale 缺少 `pages.feedback` 扩展键时由 i18next 回退到英文。

## 5. 验收

- `pnpm typecheck`、定向 ESLint、`pnpm build` 通过。
- 空数据、示例数据、详情弹窗、9 态筛选、类型/严重度/搜索/未读筛选与 offset 翻页可用。
- 状态、严重度、负责人保存后列表刷新；消息只出现一份；附件图片可预览，日志和其他附件可下载。
- 管理员真实登录后打开 `/admin/settings/feedback`，无数据与示例数据均不白屏，桌面与手机宽度无横向溢出。

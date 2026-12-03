# 未配置 LDAP 时的管理接口可用性

> 状态：已实施（2026-12-03）

## 问题

管理台「权限与审计 → 同步日志」请求 `GET /api/admin/v1/ldap/logs`。此前 Main 仅在
`cfg.LDAP.Enabled()` 为真时构造 `reactor/ldap.Service` 并注册管理路由；未配置 LDAP 时这些
路由完全不存在，页面收到 404，只能显示「请求失败」。数据库 `ldap_sync_logs` 表始终存在，
接口返回空日志即可，不需要伪造同步记录。

## 决策

- control 进程始终构造并注册 LDAP 管理服务，与是否配置 LDAP 无关。
- 只有启用 LDAP 时才注册外部认证器并启动周期同步。
- 未配置时：
  - `GET /api/admin/v1/ldap/config` 返回 `enabled=false` 和默认配置；
  - `GET /api/admin/v1/ldap/logs` 返回 `{"logs":[]}`；
  - `GET /api/admin/v1/ldap/status` 返回 `enabled=false`、`last_sync=null`；
  - `POST /api/admin/v1/ldap/sync` 仍明确拒绝，不伪装成同步成功。
- proxy 进程不注册这些管理接口，行为不变。

## 验收

1. 未配置 LDAP 的 control 进程启动后，上述三个 GET 接口均返回 200。
2. 日志接口读取真实 `ldap_sync_logs`；无记录时返回空数组。
3. 未配置时手动同步返回错误，且不会写入成功日志。
4. 已配置 LDAP 的认证、周期同步与管理接口行为不变。

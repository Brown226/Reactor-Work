package migrations

import _ "embed"

// BuiltinConnectorsSeed 是 000112 的内置工程连接器种子 SQL。
//
// 迁移由 golang-migrate 在启动前执行，全新部署此时库里还没有管理员，
// 000112 会整段跳过；后端在初始管理员创建后用它补跑一次，保证新环境
// 同样拿到 11 个连接器。SQL 内部按名称判重，重复执行不会产生重复行。
//
//go:embed 000112_reactor_seed_builtin_connectors.up.sql
var BuiltinConnectorsSeed string

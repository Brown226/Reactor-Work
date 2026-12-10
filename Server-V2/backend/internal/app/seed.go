package app

import (
	"context"
	"log/slog"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/migrations"
	"github.com/jackc/pgx/v5/pgxpool"
)

// seedBuiltinConnectors 给全新部署补种内置工程连接器。
//
// 000112 要求库里已有管理员（owner_user_id 非空），而 compose 先跑迁移、
// 后启动后端，新库此时还没有用户，整段种子被跳过。初始管理员创建后补跑一次；
// 已有任一 local 连接器时跳过，避免管理员删掉的条目被重启复活。
func seedBuiltinConnectors(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		logger.Warn("开启内置工程连接器补种事务失败", "module", "app", "error", err)
		return
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()

	// 多副本同时启动时只让一个进程补种，避免 11 条连接器被插入两遍。
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('reactor.builtin_connectors_seed'))`); err != nil {
		logger.Warn("获取内置工程连接器补种锁失败", "module", "app", "error", err)
		return
	}

	var exists bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM connectors
			WHERE transport = 'local' AND deleted_at IS NULL
		)`).Scan(&exists); err != nil {
		logger.Warn("检查内置工程连接器失败，跳过补种", "module", "app", "error", err)
		return
	}
	if exists {
		return
	}
	if _, err := tx.Exec(ctx, migrations.BuiltinConnectorsSeed); err != nil {
		logger.Warn("补种内置工程连接器失败", "module", "app", "error", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		logger.Warn("提交内置工程连接器补种失败", "module", "app", "error", err)
		return
	}
	logger.Info("已补种内置工程连接器", "module", "app")
}

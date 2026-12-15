package reactoranalytics

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// openTestPool 读取 ANALYTICS_TEST_DSN，创建（或复用）指定测试库，清空 public schema。
// 未设置 DSN 时跳过当前测试，保证普通 go test 不依赖数据库。
func openTestPool(t *testing.T, database string) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("ANALYTICS_TEST_DSN")
	if dsn == "" {
		t.Skip("未设置 ANALYTICS_TEST_DSN，跳过真实库集成测试")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminConfig, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatalf("解析 DSN 失败：%v", err)
	}
	adminConfig.MaxConns = 2
	adminPool, err := pgxpool.NewWithConfig(ctx, adminConfig)
	if err != nil {
		t.Fatalf("连接管理库失败：%v", err)
	}
	var exists bool
	if err := adminPool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)`, database).Scan(&exists); err != nil {
		adminPool.Close()
		t.Fatalf("检查测试库失败：%v", err)
	}
	if !exists {
		if _, err := adminPool.Exec(ctx, `CREATE DATABASE `+pgx.Identifier{database}.Sanitize()); err != nil {
			adminPool.Close()
			t.Fatalf("创建测试库失败：%v", err)
		}
	}
	adminPool.Close()

	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatalf("解析 DSN 失败：%v", err)
	}
	config.ConnConfig.Database = database
	config.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeSimpleProtocol
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatalf("连接测试库失败：%v", err)
	}
	if _, err := pool.Exec(ctx, `DROP SCHEMA public CASCADE`); err != nil {
		pool.Close()
		t.Fatalf("清空 schema 失败：%v", err)
	}
	if _, err := pool.Exec(ctx, `CREATE SCHEMA public`); err != nil {
		pool.Close()
		t.Fatalf("重建 schema 失败：%v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func applyTestMigrations(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	for _, name := range []string{
		"000127_analytics_data_query.up.sql",
		"000128_analytics_semantic_model.up.sql",
		"000129_analytics_governance.up.sql",
		"000130_analytics_feedback.up.sql",
		"000132_analytics_approval.up.sql",
		"000133_analytics_mysql_kind.up.sql",
		"000136_analytics_session_binding.up.sql",
	} {
		content, err := os.ReadFile(filepath.Join("..", "..", "migrations", name))
		if err != nil {
			t.Fatalf("读取迁移 %s 失败：%v", name, err)
		}
		if _, err := pool.Exec(ctx, string(content)); err != nil {
			t.Fatalf("执行迁移 %s 失败：%v", name, err)
		}
	}
}

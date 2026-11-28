package reactordesktoppolicy

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newPolicyTestPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行桌面策略数据库测试")
	}
	ctx := t.Context()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_desktop_policy_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		root.Close()
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		root.Close()
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		root.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("删除测试 schema: %v", err)
		}
		root.Close()
	})
	data, err := os.ReadFile("../../migrations/000069_reactor_desktop_policy.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(data)); err != nil {
		t.Fatal(err)
	}
	return pool
}

func TestDesktopPolicyPostgres(t *testing.T) {
	pool := newPolicyTestPool(t)
	service := NewWithPool(pool)
	ctx := t.Context()

	record, err := service.getPolicy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if record.UpdatedAt != nil {
		t.Fatal("空库不应有更新时间")
	}
	emptyVersion := derivePolicyVersion(record.UpdatedAt, record.Policy)
	if len(emptyVersion) != 32 {
		t.Fatalf("空库版本=%s", emptyVersion)
	}

	policy, err := normalizePolicy(policyInput{
		DefaultApprovalMode: stringPointer("edit"),
		CommandBlacklist:    []string{"rm -rf"},
		Quota: &quotaInput{
			MonthlyTokenLimit: int64Pointer(1000),
			AlertThresholds:   thresholdsPointer([]int{50, 100}),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	actor := "11111111-1111-1111-1111-111111111111"
	if err := service.putPolicy(ctx, policy, &actor); err != nil {
		t.Fatal(err)
	}
	saved, err := service.getPolicy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if saved.UpdatedAt == nil || saved.UpdatedBy == nil || *saved.UpdatedBy != actor {
		t.Fatalf("管理字段异常: %+v", saved)
	}
	if saved.Policy.DefaultApprovalMode != "edit" || !slicesEqual(saved.Policy.CommandBlacklist, []string{"rm -rf"}) {
		t.Fatalf("策略未保存: %+v", saved.Policy)
	}
	version := derivePolicyVersion(saved.UpdatedAt, saved.Policy)
	if version == emptyVersion {
		t.Fatal("有记录后版本应变化")
	}
	reloaded, err := service.getPolicy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if derivePolicyVersion(reloaded.UpdatedAt, reloaded.Policy) != version {
		t.Fatal("同一记录重复读取版本必须稳定")
	}
}

func slicesEqual(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

package reactorinterfacemode

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newInterfaceModeTestPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行界面模式数据库测试")
	}
	ctx := t.Context()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_interface_mode_" + strings.ReplaceAll(uuid.NewString(), "-", "")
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
	// 建表 + 后续加列迁移：测试库必须与真实迁移链一致。
	for _, migration := range []string{
		"000067_reactor_interface_mode.up.sql",
		"000107_reactor_interface_mode_computer_use.up.sql",
		"000108_reactor_interface_mode_web_access.up.sql",
	} {
		data, err := os.ReadFile("../../migrations/" + migration)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, string(data)); err != nil {
			t.Fatal(err)
		}
	}
	return pool
}

func TestInterfaceModePostgres(t *testing.T) {
	pool := newInterfaceModeTestPool(t)
	service := NewWithPool(pool)
	ctx := t.Context()

	policy, err := service.getPolicy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if policy.Kind != scopeOff {
		t.Fatalf("默认策略应为 off: %+v", policy)
	}

	rolePolicy := Policy{Kind: scopeRole, Roles: []string{RoleUser}, GroupIDs: []string{}, UIDs: []string{}}
	if err := service.putPolicy(ctx, rolePolicy, testUserID); err != nil {
		t.Fatal(err)
	}
	saved, err := service.getPolicy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if saved.Kind != scopeRole || len(saved.Roles) != 1 || saved.Roles[0] != RoleUser || saved.UpdatedBy == nil || *saved.UpdatedBy != testUserID {
		t.Fatalf("保存的策略异常: %+v", saved)
	}
	if !CodingAllowed(saved, Viewer{UserID: testUserID, Role: RoleUser}) {
		t.Fatal("role 策略应放行普通用户")
	}

	// Web 登录受众独立持久化：配置后只放行名单内账号，且不互相覆盖。
	webPolicy := Policy{
		Kind:      scopeOff,
		Roles:     []string{},
		GroupIDs:  []string{},
		UIDs:      []string{},
		WebAccess: WebAccessPolicy{Kind: scopeUser, Roles: []string{}, GroupIDs: []string{}, UIDs: []string{testUserID}},
	}
	if err := service.putPolicy(ctx, webPolicy, testUserID); err != nil {
		t.Fatal(err)
	}
	saved, err = service.getPolicy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if saved.WebAccess.Kind != scopeUser || len(saved.WebAccess.UIDs) != 1 {
		t.Fatalf("Web 受众未持久化: %+v", saved.WebAccess)
	}
	if !WebAccessAllowed(saved, Viewer{UserID: testUserID, Role: RoleUser}) {
		t.Fatal("名单内账号应可登录 Web")
	}
	if WebAccessAllowed(saved, Viewer{UserID: "33333333-3333-3333-3333-333333333333", Role: RoleUser}) {
		t.Fatal("名单外账号不应能登录 Web")
	}

	offPolicy := defaultPolicy()
	if err := service.putPolicy(ctx, offPolicy, ""); err != nil {
		t.Fatal(err)
	}
	saved, err = service.getPolicy(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if saved.Kind != scopeOff || saved.UpdatedBy != nil {
		t.Fatalf("off 策略异常: %+v", saved)
	}
	if CodingAllowed(saved, Viewer{UserID: testUserID, Role: RoleAdmin}) != true {
		t.Fatal("管理员在 off 下应恒可用")
	}
}

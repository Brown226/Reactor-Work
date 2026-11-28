package reactorrolepermissions

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func newRolePermissionTest(t *testing.T) (*Service, *pgxpool.Pool) {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行角色权限数据库测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_role_permissions_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("清理测试 schema: %v", err)
		}
		_ = root.Close(context.Background())
	})

	if _, err := pool.Exec(ctx, `
		CREATE TABLE users (
			id uuid PRIMARY KEY,
			name text NOT NULL DEFAULT '',
			email text NOT NULL DEFAULT '',
			role text NOT NULL DEFAULT 'user',
			deleted_at timestamptz
		);
		CREATE TABLE groups (
			id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
			parent_id uuid,
			name text NOT NULL DEFAULT '',
			deleted_at timestamptz
		);
		CREATE TABLE group_users (
			id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
			group_id uuid NOT NULL REFERENCES groups (id),
			user_id uuid NOT NULL REFERENCES users (id),
			is_supervisor boolean NOT NULL DEFAULT false,
			removed_at timestamptz
		)`); err != nil {
		t.Fatal(err)
	}
	up, err := os.ReadFile("../../migrations/000074_reactor_role_permissions.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(up)); err != nil {
		t.Fatal(err)
	}
	service := NewWithPool(pool).WithNow(func() time.Time {
		return time.Date(2026, 11, 28, 10, 0, 0, 0, time.UTC)
	})
	return service, pool
}

func TestRolePermissionAdminAPI(t *testing.T) {
	service, _ := newRolePermissionTest(t)
	router := chi.NewRouter()
	service.RegisterAdmin(router)

	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/role-permissions", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("GET status=%d %s", recorder.Code, recorder.Body.String())
	}
	var payload catalogPayload
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Roles) != 3 || len(payload.Permissions) != len(permissionCatalog) || payload.CatalogVersion == "" {
		t.Fatalf("GET 响应形状异常: roles=%d permissions=%d version=%q",
			len(payload.Roles), len(payload.Permissions), payload.CatalogVersion)
	}
	for _, role := range payload.Roles {
		if role.Permissions == nil {
			t.Fatalf("%s permissions 不能为 null", role.Key)
		}
	}

	recorder = httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPut, "/role-permissions/user",
		strings.NewReader(`{"permissions":["agent:me:read"],"expectedRevision":1}`))
	request.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("PUT status=%d %s", recorder.Code, recorder.Body.String())
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	userUpdated := false
	for _, role := range payload.Roles {
		if role.Key == RoleUser {
			userUpdated = role.Revision == 2 && slices.Equal(role.Permissions, []string{"agent:me:read"})
		}
	}
	if !userUpdated {
		t.Fatalf("PUT 后 user 角色异常: %+v", payload.Roles)
	}

	recorder = httptest.NewRecorder()
	request = httptest.NewRequest(http.MethodPut, "/role-permissions/user",
		strings.NewReader(`{"permissions":["agent:me:read"],"expectedRevision":1}`))
	request.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusConflict {
		t.Fatalf("过期 revision status=%d %s", recorder.Code, recorder.Body.String())
	}
}

func TestRolePermissionRevisionConflictConcurrent(t *testing.T) {
	service, _ := newRolePermissionTest(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	start := make(chan struct{})
	results := make(chan error, 2)
	sets := [][]string{
		{"agent:me:read"},
		{"agent:permissions:read"},
	}
	for index := range sets {
		go func(codes []string) {
			<-start
			_, err := service.updateRolePermissions(ctx, RoleUser, codes, 1, nil)
			results <- err
		}(sets[index])
	}
	close(start)
	success, conflicts := 0, 0
	for range sets {
		err := <-results
		if err == nil {
			success++
			continue
		}
		var resourceErr *resource.Error
		if errors.As(err, &resourceErr) && resourceErr.Status == 409 && resourceErr.Code == "revision_conflict" {
			conflicts++
			continue
		}
		t.Fatalf("并发更新出现非预期错误: %v", err)
	}
	if success != 1 || conflicts != 1 {
		t.Fatalf("并发更新结果异常: success=%d conflicts=%d", success, conflicts)
	}
}

func roleExec(t *testing.T, pool *pgxpool.Pool, query string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func TestRolePermissionPostgres(t *testing.T) {
	service, pool := newRolePermissionTest(t)
	ctx := t.Context()
	adminID := uuid.NewString()
	supervisorID := uuid.NewString()
	userID := uuid.NewString()
	groupID := uuid.NewString()
	roleExec(t, pool, `INSERT INTO users (id, name, email, role) VALUES ($1,'管理员','admin@test','admin')`, adminID)
	roleExec(t, pool, `INSERT INTO users (id, name, email, role) VALUES ($1,'主管','lead@test','user')`, supervisorID)
	roleExec(t, pool, `INSERT INTO users (id, name, email, role) VALUES ($1,'成员','user@test','user')`, userID)
	roleExec(t, pool, `INSERT INTO groups (id, name) VALUES ($1,'研发部')`, groupID)
	roleExec(t, pool, `INSERT INTO group_users (group_id, user_id, is_supervisor) VALUES ($1,$2,true)`, groupID, supervisorID)

	states, err := service.loadRoleStates(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	for _, role := range []string{RoleAdmin, RoleGroupAdmin, RoleUser} {
		want, _ := defaultPermissions(role)
		if got := states[role].PermissionSet; !slices.Equal(got, want) {
			t.Fatalf("%s 默认权限与迁移不一致:\n got=%v\nwant=%v", role, got, want)
		}
		if states[role].Revision != 1 || states[role].UpdatedAt == nil {
			t.Fatalf("%s 初始策略异常: %+v", role, states[role])
		}
	}

	for _, tc := range []struct {
		name string
		user identity.User
		want string
		src  string
	}{
		{"管理员", identity.User{ID: adminID, Role: "admin"}, RoleAdmin, "users.role"},
		{"主管", identity.User{ID: supervisorID, Role: "user"}, RoleGroupAdmin, "group_supervisor"},
		{"普通成员", identity.User{ID: userID, Role: "user"}, RoleUser, "users.role"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			role, source, _, err := service.effectiveRole(ctx, tc.user)
			if err != nil || role != tc.want || source != tc.src {
				t.Fatalf("role=%s source=%s err=%v", role, source, err)
			}
		})
	}

	allowed, err := service.Authorize(ctx, identity.User{ID: userID, Role: "user"}, "agent:me:read")
	if err != nil || !allowed {
		t.Fatalf("普通用户应拥有 agent:me:read: %v %v", allowed, err)
	}
	allowed, err = service.Authorize(ctx, identity.User{ID: userID, Role: "user"}, "admin:users:read")
	if err != nil || allowed {
		t.Fatalf("普通用户不应拥有 admin:users:read: %v %v", allowed, err)
	}
	allowed, err = service.Authorize(ctx, identity.User{ID: supervisorID, Role: "user"}, "admin:users:read")
	if err != nil || !allowed {
		t.Fatalf("主管应继承 group_admin 权限: %v %v", allowed, err)
	}

	updated, err := service.updateRolePermissions(ctx, RoleGroupAdmin,
		[]string{"agent:me:read", "admin:users:read"}, 1, &adminID)
	if err != nil {
		t.Fatal(err)
	}
	if got := updated[RoleGroupAdmin]; got.Revision != 2 ||
		!slices.Equal(got.PermissionSet, []string{"admin:users:read", "agent:me:read"}) ||
		got.UpdatedBy == nil || *got.UpdatedBy != adminID {
		t.Fatalf("更新结果异常: %+v", got)
	}
	if _, err := service.updateRolePermissions(ctx, RoleGroupAdmin,
		[]string{"agent:me:read"}, 1, &adminID); err == nil {
		t.Fatal("过期 revision 应失败")
	} else {
		var resourceErr *resource.Error
		if !errors.As(err, &resourceErr) || resourceErr.Status != 409 || resourceErr.Code != "revision_conflict" {
			t.Fatalf("revision 冲突错误异常: %#v", err)
		}
	}

	if _, err := service.updateRolePermissions(ctx, RoleAdmin,
		[]string{"admin:users:read"}, 1, &adminID); err == nil {
		t.Fatal("admin 移除角色管理权限应失败")
	} else {
		var resourceErr *resource.Error
		if !errors.As(err, &resourceErr) || resourceErr.Code != "admin_role_lockout" {
			t.Fatalf("admin 防锁死错误异常: %#v", err)
		}
	}
	updated, err = service.updateRolePermissions(ctx, RoleAdmin,
		[]string{"admin:roles:read", "admin:roles:update", "admin:users:read"}, 1, &adminID)
	if err != nil {
		t.Fatal(err)
	}
	if got := updated[RoleAdmin]; got.Revision != 2 || len(got.PermissionSet) != 3 {
		t.Fatalf("admin 更新异常: %+v", got)
	}

	roleExec(t, pool, `UPDATE group_users SET removed_at = now() WHERE group_id=$1 AND user_id=$2`, groupID, supervisorID)
	role, _, _, err := service.effectiveRole(ctx, identity.User{ID: supervisorID, Role: "user"})
	if err != nil || role != RoleUser {
		t.Fatalf("撤销主管后应退回 user: %s %v", role, err)
	}

	down, err := os.ReadFile("../../migrations/000074_reactor_role_permissions.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(down)); err != nil {
		t.Fatal(err)
	}
	var remaining *string
	if err := pool.QueryRow(ctx, `SELECT to_regclass('role_permission_grant')::text`).Scan(&remaining); err != nil {
		t.Fatal(err)
	}
	if remaining != nil {
		t.Fatalf("down 后表仍存在: %v", *remaining)
	}
}

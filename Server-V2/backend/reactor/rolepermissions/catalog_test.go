package reactorrolepermissions

import (
	"slices"
	"testing"
)

func TestCatalogIsWellFormed(t *testing.T) {
	seen := make(map[string]struct{}, len(permissionCatalog))
	groups := map[string]struct{}{}
	for _, permission := range permissionCatalog {
		if permission.Code == "" || permission.Label == "" || permission.Group == "" ||
			permission.Description == "" || permission.Method == "" || permission.Path == "" {
			t.Fatalf("权限点字段不完整: %+v", permission)
		}
		if _, exists := seen[permission.Code]; exists {
			t.Fatalf("权限码重复: %s", permission.Code)
		}
		seen[permission.Code] = struct{}{}
		groups[permission.Group] = struct{}{}
	}
	if len(groups) < 4 {
		t.Fatalf("权限分组过少: %v", groups)
	}
	roleKeys := map[string]struct{}{}
	for _, role := range roleCatalog {
		if _, exists := roleKeys[role.Key]; exists {
			t.Fatalf("角色重复: %s", role.Key)
		}
		roleKeys[role.Key] = struct{}{}
	}
	for _, key := range []string{RoleAdmin, RoleGroupAdmin, RoleUser} {
		if _, ok := roleKeys[key]; !ok {
			t.Fatalf("缺少固定角色 %s", key)
		}
	}
}

func TestDefaultPermissions(t *testing.T) {
	all := allPermissionCodes()
	admin, ok := defaultPermissions(RoleAdmin)
	if !ok || !slices.Equal(admin, all) {
		t.Fatalf("admin 默认权限应覆盖全部目录: ok=%v len=%d/%d", ok, len(admin), len(all))
	}
	for _, code := range []string{"admin:roles:read", "admin:roles:update"} {
		if !slices.Contains(admin, code) {
			t.Fatalf("admin 默认权限缺少防锁死权限 %s", code)
		}
	}

	groupAdmin, ok := defaultPermissions(RoleGroupAdmin)
	if !ok {
		t.Fatal("缺少 group_admin 默认权限")
	}
	if slices.Contains(groupAdmin, "admin:roles:update") || slices.Contains(groupAdmin, "admin:role-permissions:update") {
		t.Fatal("group_admin 不应默认拥有角色权限写入口")
	}
	for _, code := range []string{"admin:users:read", "admin:users:update", "admin:groups:read", "agent:permissions:read"} {
		if !slices.Contains(groupAdmin, code) {
			t.Fatalf("group_admin 默认权限缺少 %s", code)
		}
	}
	if slices.Contains(groupAdmin, "admin:users:delete") {
		t.Fatal("group_admin 不应默认拥有删除成员权限")
	}

	user, ok := defaultPermissions(RoleUser)
	if !ok {
		t.Fatal("缺少 user 默认权限")
	}
	for _, code := range []string{"agent:me:read", "agent:sessions:read", "agent:sessions:update", "agent:desktop-policy:read"} {
		if !slices.Contains(user, code) {
			t.Fatalf("user 默认权限缺少 %s", code)
		}
	}
	for _, code := range []string{"admin:users:read", "admin:models:read", "admin:roles:read"} {
		if slices.Contains(user, code) {
			t.Fatalf("user 不应默认拥有管理权限 %s", code)
		}
	}
}

func TestRoleMetadata(t *testing.T) {
	for key, legacy := range map[string]string{
		RoleAdmin:      "platform_admin",
		RoleGroupAdmin: "dept_head",
		RoleUser:       "user",
	} {
		role, ok := roleByKey(key)
		if !ok || role.LegacyKey != legacy {
			t.Fatalf("角色映射错误: %s -> %+v", key, role)
		}
	}
	if _, ok := roleByKey("platform_admin"); ok {
		t.Fatal("不应把旧角色名当成 V2 可写角色")
	}
}

func TestPermissionCodesAreUniqueAndSorted(t *testing.T) {
	codes := sortedCatalogCodes()
	if !slices.IsSorted(codes) {
		t.Fatal("权限目录未排序")
	}
	if len(codes) != len(permissionCatalog) {
		t.Fatalf("权限码数量不一致: %d/%d", len(codes), len(permissionCatalog))
	}
}

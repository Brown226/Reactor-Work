package reactorrolepermissions

import (
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"
)

var migrationPermissionPattern = regexp.MustCompile(`'((?:admin|agent):[A-Za-z0-9*:_-]+)'`)

func TestMigrationSeedsEveryCatalogPermission(t *testing.T) {
	entries, err := os.ReadDir("../../migrations")
	if err != nil {
		t.Fatal(err)
	}
	seeded := make(map[string]struct{})
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".up.sql") || len(name) < 6 || name[:6] < "000074" {
			continue
		}
		content, err := os.ReadFile("../../migrations/" + name)
		if err != nil {
			t.Fatal(err)
		}
		matches := migrationPermissionPattern.FindAllStringSubmatch(string(content), -1)
		for _, match := range matches {
			seeded[match[1]] = struct{}{}
		}
	}
	catalog := make(map[string]struct{}, len(permissionCatalog))
	for _, permission := range permissionCatalog {
		catalog[permission.Code] = struct{}{}
		if _, ok := seeded[permission.Code]; !ok {
			t.Fatalf("迁移 000074 缺少权限码默认授权: %s", permission.Code)
		}
	}
	stale := make([]string, 0)
	for code := range seeded {
		if _, ok := catalog[code]; !ok {
			stale = append(stale, code)
		}
	}
	sort.Strings(stale)
	if len(stale) > 0 {
		t.Fatalf("迁移 000074 含目录外权限码: %v", stale)
	}
}

func TestMigrationDownDropsOnlyRolePermissionTables(t *testing.T) {
	content, err := os.ReadFile("../../migrations/000074_reactor_role_permissions.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if regexp.MustCompile(`(?i)drop\s+table\s+if\s+exists\s+users`).Match(content) {
		t.Fatal("down 迁移不得删除 users")
	}
	for _, table := range []string{"role_permission_grant", "role_permission_policy"} {
		if !regexp.MustCompile(`(?i)drop\s+table\s+if\s+exists\s+` + table).Match(content) {
			t.Fatalf("down 迁移缺少删除 %s", table)
		}
	}
}

package reactorrolepermissions

import "testing"

func TestPermissionForRequest(t *testing.T) {
	for _, test := range []struct {
		method string
		path   string
		want   string
		mapped bool
	}{
		{"GET", "/api/admin/v1/users", "admin:users:read", true},
		{"PATCH", "/api/admin/v1/users/11111111-1111-1111-1111-111111111111", "admin:users:update", true},
		{"DELETE", "/api/admin/v1/groups/11111111-1111-1111-1111-111111111111", "admin:groups:delete", true},
		{"GET", "/api/admin/v1/statistics/usage", "admin:statistics:read", true},
		{"GET", "/api/admin/v1/standards", "admin:governance:read", true},
		{"PUT", "/api/admin/v1/models/11111111-1111-1111-1111-111111111111", "admin:models:update", true},
		{"GET", "/api/admin/v1/model-providers", "admin:model-providers:read", true},
		{"PUT", "/api/admin/v1/model-providers/11111111-1111-1111-1111-111111111111", "admin:model-providers:update", true},
		{"GET", "/api/admin/v1/kb/square/reviews", "admin:kb:read", true},
		{"POST", "/api/admin/v1/kb/applications/1/approve", "admin:kb:update", true},
		{"GET", "/api/admin/v1/resource-packs", "admin:resource-packs:read", true},
		{"GET", "/api/admin/v1/market/usage", "admin:market:read", true},
		{"DELETE", "/api/admin/v1/api-keys/11111111-1111-1111-1111-111111111111", "admin:api-keys:update", true},
		{"GET", "/api/admin/v1/plugin-policies", "admin:plugin-policy:read", true},
		{"DELETE", "/api/admin/v1/sessions/11111111-1111-1111-1111-111111111111", "admin:sessions:delete", true},
		{"GET", "/api/admin/v1/metrics/usage", "admin:platform-ops:read", true},
		{"POST", "/api/admin/v1/users/import", "admin:users:create", true},
		{"POST", "/api/admin/v1/settings/email/test", "admin:settings:update", true},
		{"POST", "/api/admin/v1/groups/move", "admin:groups:update", true},
		{"GET", "/api/admin/v1/unknown-extension", "", false},
	} {
		got, mapped := permissionForRequest(test.method, test.path)
		if got != test.want || mapped != test.mapped {
			t.Fatalf("%s %s => (%q,%v)，期望 (%q,%v)", test.method, test.path, got, mapped, test.want, test.mapped)
		}
	}
}

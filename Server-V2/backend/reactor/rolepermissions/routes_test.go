package reactorrolepermissions

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	service := New()
	service.RegisterAdmin(router)
	service.RegisterAgent(router)
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/role-permissions"},
		{http.MethodPut, "/role-permissions/admin"},
		{http.MethodGet, "/me/permissions"},
	} {
		if !router.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("路由未注册: %s %s", route.method, route.path)
		}
	}
}

func TestAgentPermissionsRequiresIdentity(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAgent(router)
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/me/permissions", nil))
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("status=%d %s", recorder.Code, recorder.Body.String())
	}
}

func TestAdminGetWithoutPool(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/role-permissions", nil))
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("status=%d %s", recorder.Code, recorder.Body.String())
	}
}

func TestAdminPutValidation(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	cases := []struct {
		name string
		path string
		body string
		want int
	}{
		{"未知角色", "/role-permissions/platform_admin", `{"permissions":[]}`, http.StatusBadRequest},
		{"非法 JSON", "/role-permissions/user", `{`, http.StatusBadRequest},
		{"缺少 permissions", "/role-permissions/user", `{}`, http.StatusBadRequest},
		{"null permissions", "/role-permissions/user", `{"permissions":null}`, http.StatusBadRequest},
		{"未知权限码", "/role-permissions/user", `{"permissions":["admin:unknown:read"]}`, http.StatusBadRequest},
		{"空权限码", "/role-permissions/user", `{"permissions":[""]}`, http.StatusBadRequest},
		{"非法 revision", "/role-permissions/user", `{"permissions":[],"expectedRevision":0}`, http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			request := httptest.NewRequest(http.MethodPut, tc.path, strings.NewReader(tc.body))
			request.Header.Set("Content-Type", "application/json")
			router.ServeHTTP(recorder, request)
			if recorder.Code != tc.want {
				t.Fatalf("status=%d want=%d %s", recorder.Code, tc.want, recorder.Body.String())
			}
		})
	}
}

func TestAnalyticsRoutePermissions(t *testing.T) {
	cases := []struct {
		method string
		path   string
		code   string
	}{
		{http.MethodGet, "/api/admin/v1/analytics/datasets", "admin:analytics:read"},
		{http.MethodGet, "/api/admin/v1/analytics/queries/abc/export.csv", "admin:analytics:read"},
		{http.MethodPost, "/api/admin/v1/analytics/ask", "admin:analytics:query"},
		{http.MethodPost, "/api/admin/v1/analytics/plan", "admin:analytics:query"},
		{http.MethodPost, "/api/admin/v1/analytics/query", "admin:analytics:sql"},
		{http.MethodPost, "/api/admin/v1/analytics/datasets", "admin:analytics:update"},
		{http.MethodPost, "/api/admin/v1/analytics/datasets/abc/submit", "admin:analytics:update"},
		{http.MethodPost, "/api/admin/v1/analytics/datasets/abc/approve", "admin:analytics:approve"},
		{http.MethodPost, "/api/admin/v1/analytics/datasets/abc/reject", "admin:analytics:approve"},
		{http.MethodPost, "/api/admin/v1/analytics/datasets/abc/unpublish", "admin:analytics:approve"},
		{http.MethodDelete, "/api/admin/v1/analytics/row-rules/abc", "admin:analytics:update"},
	}
	for _, tc := range cases {
		code, ok := permissionForRequest(tc.method, tc.path)
		if !ok || code != tc.code {
			t.Fatalf("%s %s => %q ok=%v, want %q", tc.method, tc.path, code, ok, tc.code)
		}
	}
}

func TestNormalizePermissionCodes(t *testing.T) {
	values, err := normalizePermissionCodes([]string{" agent:me:read ", "admin:users:read", "agent:me:read"})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"admin:users:read", "agent:me:read"}
	if len(values) != len(want) || values[0] != want[0] || values[1] != want[1] {
		t.Fatalf("去重/排序失败: %v", values)
	}
	if _, err := normalizePermissionCodes([]string{"admin:not-exists"}); err == nil {
		t.Fatal("未知权限码应报错")
	}
	if _, err := normalizePermissionCodes([]string{"  "}); err == nil {
		t.Fatal("空权限码应报错")
	}
}

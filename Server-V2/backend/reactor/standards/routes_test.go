package reactorstandards

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func standardsAdminRouter() http.Handler {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	return router
}

func standardsRequest(t *testing.T, handler http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func TestStandardsValidationRoutes(t *testing.T) {
	router := standardsAdminRouter()
	for _, tc := range []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"创建缺少编号", http.MethodPost, "/standards", `{}`},
		{"创建非法状态", http.MethodPost, "/standards", `{"standardNo":"GB 1","standardName":"名称","status":"bad"}`},
		{"创建非法日期", http.MethodPost, "/standards", `{"standardNo":"GB 1","standardName":"名称","publishDate":"2024-13-45"}`},
		{"更新非法 id", http.MethodPatch, "/standards/abc", `{}`},
		{"批量删除空 ids", http.MethodPost, "/standards/bulk-delete", `{"ids":[]}`},
		{"导入空 items", http.MethodPost, "/standards/import", `{"items":[]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := standardsRequest(t, router, tc.method, tc.path, tc.body)
			if recorder.Code != http.StatusBadRequest {
				t.Fatalf("status=%d, body=%s", recorder.Code, recorder.Body.String())
			}
		})
	}
}

func TestStandardsAgentWithoutDatabase(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAgent(router)
	recorder := standardsRequest(t, router, http.MethodGet, "/standards/index", "")
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("status=%d, body=%s", recorder.Code, recorder.Body.String())
	}
}

func TestStandardsRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	match := func(method, path string) bool {
		return router.Match(chi.NewRouteContext(), method, path)
	}
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/standards"},
		{http.MethodPost, "/standards"},
		{http.MethodDelete, "/standards"},
		{http.MethodGet, "/standards/categories"},
		{http.MethodGet, "/standards/export"},
		{http.MethodPost, "/standards/bulk-delete"},
		{http.MethodPost, "/standards/import"},
		{http.MethodGet, "/standards/1"},
		{http.MethodPatch, "/standards/1"},
		{http.MethodDelete, "/standards/1"},
	} {
		if !match(route.method, route.path) {
			t.Fatalf("路由未注册: %s %s", route.method, route.path)
		}
	}
	agent := chi.NewRouter()
	New().RegisterAgent(agent)
	if !agent.Match(chi.NewRouteContext(), http.MethodGet, "/standards/index") {
		t.Fatal("Agent 路由未注册: GET /standards/index")
	}
}
